// The assistant's memory: pages in folders, reminders, and a ledger of every change so any of them can be undone.
// Everything takes `db` first (userDb(userId) from server/db.js), so row-level security keeps each farm to its own pages.
// Dates come in as arguments ('today' is an ISO 'YYYY-MM-DD'): the app has a test day, so nothing here reads the clock.
// Tables: server/db/23_agent_memory.sql. Design: outputs/agent/PLAN.md, section 1.

export class MemoryError extends Error {
  constructor(message, code = 'invalid') {
    super(message)
    this.name = 'MemoryError'
    this.code = code
  }
}

const LIMITS = { content: 20000, summary: 200, title: 120, description: 200, promptText: 3000, reminder: 500, maxPages: 1000 }
const ACTORS = ['agent', 'owner', 'tidy']
const SLOTS = ['farm', 'rules']
const STATUSES = ['live', 'archived', 'done', 'dropped']
const MAX_DEPTH = 3
const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// ---------- small helpers ----------

const actorOf = (a) => {
  if (a === undefined || a === null) return 'agent'
  if (!ACTORS.includes(a)) throw new MemoryError(`Unknown actor "${a}".`)
  return a
}

function isoDate(s, what = 'date') {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ||
      new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) !== s) {
    throw new MemoryError(`The ${what} must be a real date written like 2026-12-31.`)
  }
  return s
}

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

const prettyDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

// Run in one transaction as the user; turn the database's own refusals into plain MemoryErrors.
async function run(db, fn) {
  try {
    return await db.tx(fn)
  } catch (e) {
    if (e?.code === '23505') throw new MemoryError('Something already exists at that place.', 'conflict')
    if (e?.code === '23514') throw new MemoryError(`That value is not allowed (${e.constraint ?? 'check'}).`, 'invalid')
    throw e
  }
}

const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&')

// ---------- paths ----------

/**
 * Canonical path. A folder ends in '/' ('/customers/shops/', at most 3 deep); a page does not ('/customers/example-cafe', in 1 to 3 folders).
 * `kind` is 'folder' or 'page' to say which is meant when the input has no (or an unexpected) trailing slash; without it the slash decides.
 * Lower case, a-z, 0-9 and hyphens only (spaces and underscores become hyphens).
 */
export function normalisePath(p, kind) {
  if (typeof p !== 'string' || !p.trim()) throw new MemoryError('A path is needed, like /customers/ or /customers/example-cafe.')
  let s = p.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/\/{2,}/g, '/')
  if (s.length > 200) throw new MemoryError('That path is too long.')
  const folder = kind ? kind === 'folder' : s.endsWith('/')
  if (!folder) s = s.replace(/\.md$/, '')
  const parts = s.split('/').filter((x) => x !== '')
  if (!parts.length) throw new MemoryError('A path is needed, like /customers/ or /customers/example-cafe.')
  for (const part of parts) {
    if (!SEGMENT.test(part)) throw new MemoryError(`"${part}" is not allowed in a path: use letters, numbers and single hyphens only.`)
  }
  const folders = folder ? parts.length : parts.length - 1
  if (folders > MAX_DEPTH) throw new MemoryError(`Folders can only go ${MAX_DEPTH} deep, so ${s} is too deep.`, 'too_deep')
  if (!folder && folders < 1) throw new MemoryError('A page has to live in a folder, like /customers/example-cafe.')
  return folder ? `/${parts.join('/')}/` : `/${parts.join('/')}`
}

const folderPath = (p) => normalisePath(p, 'folder')
const pagePath = (p) => normalisePath(p, 'page')
const pageFolder = (path) => path.slice(0, path.lastIndexOf('/') + 1)
const parentOf = (folder) => folder.slice(0, folder.slice(0, -1).lastIndexOf('/') + 1)
const depthOf = (folder) => folder.split('/').filter(Boolean).length
const nameOf = (folder) => folder.slice(0, -1).split('/').pop()
const titleFromSlug = (path) => {
  const w = path.split('/').pop().replace(/-/g, ' ')
  return w.charAt(0).toUpperCase() + w.slice(1)
}

// "shops" and "shop", "crops" and "crop": a folder name as a set of singular words
function nameWords(name) {
  return new Set(name.split('-').filter(Boolean).map((w) => {
    if (/ies$/.test(w) && w.length > 4) return `${w.slice(0, -3)}y`
    if (/(ses|xes|ches|shes)$/.test(w)) return w.slice(0, -2)
    if (/s$/.test(w) && !/(ss|us|is)$/.test(w) && w.length > 3) return w.slice(0, -1)
    return w
  }))
}

function similarNames(a, b) {
  const x = nameWords(a), y = nameWords(b)
  if (!x.size || !y.size) return false
  const [small, big] = x.size <= y.size ? [x, y] : [y, x]
  return [...small].every((w) => big.has(w))
}

// ---------- checks on what is saved ----------

function checkSensitive(what, text) {
  if (!text) return
  const password = /\b(password|passwd|passcode|pin( code)?|cvv|cvc|security code)[ \t]*[:=][ \t]*\S/i.test(text) || /\bpassword\s+(is|was)\s+\S/i.test(text)
  const card = /(?<!\d)\d{13,19}(?!\d)/.test(text) || /(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}(?!\d)/.test(text) || /(?<!\d)\d{4}[ -]\d{6}[ -]\d{5}(?!\d)/.test(text)
  if (password || card) {
    throw new MemoryError(`The ${what} looks like it has a password or a card number in it. Those are never saved.`, 'sensitive')
  }
}

function checkSize(what, text, max) {
  if (typeof text === 'string' && text.length > max) {
    throw new MemoryError(`The ${what} is too long (${text.length} characters; the most is ${max}). Shorten it or split it into two pages.`, 'too_big')
  }
}

const oneLine = (s) => String(s).replace(/\s*\n\s*/g, ' ').trim()

// ---------- pages: shapes ----------

const PAGE_COLS = `id, path, title, summary, content, prompt_slot, prompt_text, status, check_on::text as check_on,
  opened_count, last_opened_at, created_at, updated_at`
const SNAP_KEYS = ['id', 'path', 'title', 'summary', 'content', 'prompt_slot', 'prompt_text', 'status', 'check_on']

/** What a ledger row remembers about a page (nothing that changes just by reading it). */
const snap = (r) => r && Object.fromEntries(SNAP_KEYS.map((k) => [k, r[k] ?? null]))
const sameSnap = (a, b) => SNAP_KEYS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null))

async function pageRow(c, uid, path, lock = false) {
  const { rows } = await c.query(`select ${PAGE_COLS} from agent_files where user_id = $1 and path = $2 ${lock ? 'for update' : ''}`, [uid, path])
  return rows[0] ?? null
}

async function pageById(c, uid, id, lock = false) {
  const { rows } = await c.query(`select ${PAGE_COLS} from agent_files where user_id = $1 and id = $2 ${lock ? 'for update' : ''}`, [uid, id])
  return rows[0] ?? null
}

async function saveVersion(c, uid, r, by) {
  await c.query(
    `insert into agent_file_versions (user_id, file_id, path, title, summary, content, prompt_slot, prompt_text, status, saved_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [uid, r.id, r.path, r.title, r.summary, r.content, r.prompt_slot, r.prompt_text, r.status, by])
}

async function record(c, uid, { actor, kind, summary, before = null, after = null }) {
  const { rows: [r] } = await c.query(
    'insert into agent_memory_changes (user_id, actor, kind, summary, before, after) values ($1,$2,$3,$4,$5,$6) returning id',
    [uid, actor, kind, summary, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)])
  return r.id
}

// ---------- folders: internals ----------

async function getFolder(c, uid, path) {
  const { rows } = await c.query('select id, path, description, created_at from agent_folders where user_id = $1 and path = $2', [uid, path])
  return rows[0] ?? null
}

async function checkSimilar(c, uid, folder) {
  const parent = parentOf(folder)
  const { rows } = await c.query('select path from agent_folders where user_id = $1 and starts_with(path, $2) and path <> $3', [uid, parent, folder])
  for (const { path } of rows) {
    if (depthOf(path) !== depthOf(folder)) continue
    if (similarNames(nameOf(path), nameOf(folder))) {
      const e = new MemoryError(`There is already a folder ${path}, which sounds like the same thing as ${folder}. Use ${path}, or make ${folder} on purpose with force.`, 'similar_exists')
      e.existing = path
      throw e
    }
  }
}

// Make a folder and any parents it needs; returns the rows that were really made.
async function ensureFolders(c, uid, folder, { description = '', force = false } = {}) {
  const parts = folder.split('/').filter(Boolean)
  const made = []
  let cur = '/'
  for (let i = 0; i < parts.length; i++) {
    cur += `${parts[i]}/`
    if (await getFolder(c, uid, cur)) continue
    if (!force) await checkSimilar(c, uid, cur)
    const { rows: [r] } = await c.query(
      'insert into agent_folders (user_id, path, description) values ($1,$2,$3) returning path, description',
      [uid, cur, i === parts.length - 1 ? description : ''])
    made.push(r)
  }
  return made
}

const checkDescription = (d) => {
  const s = oneLine(d ?? '')
  checkSize('folder description', s, LIMITS.description)
  checkSensitive('folder description', s)
  return s
}

async function foldersUnder(c, uid, path) {
  const { rows } = await c.query('select path, description from agent_folders where user_id = $1 and starts_with(path, $2) order by path', [uid, path])
  return rows
}

async function pagesUnder(c, uid, path, lock = false) {
  const { rows } = await c.query(`select ${PAGE_COLS} from agent_files where user_id = $1 and starts_with(path, $2) order by path ${lock ? 'for update' : ''}`, [uid, path])
  return rows
}

async function saveVersions(c, uid, pages, by) {
  for (const p of pages) await saveVersion(c, uid, p, by)
}

const relocate = (path, from, to) => to + path.slice(from.length)

// ---------- folders: public ----------

/** Top-level folders only, for the index in the prompt: [{path, description, pages}] (pages = live pages inside, at any depth). */
export async function listIndex(db) {
  const { rows } = await db.query(
    `select f.path, f.description,
            (select count(*)::int from agent_files a where a.user_id = f.user_id and a.status = 'live' and starts_with(a.path, f.path)) as pages
       from agent_folders f where f.user_id = $1 and f.path ~ '^/[^/]+/$' order by f.path`, [db.userId])
  return rows
}

/** One folder: its direct sub-folders and pages. Live pages only, unless { all: true }. */
export async function listFolder(db, path, { all = false } = {}) {
  const p = folderPath(path)
  const uid = db.userId
  const { rows: fs } = await db.query('select path, description from agent_folders where user_id = $1 and starts_with(path, $2) order by path', [uid, p])
  const self = fs.find((f) => f.path === p)
  const { rows: pages } = await db.query(
    `select path, title, summary, status, updated_at from agent_files
      where user_id = $1 and starts_with(path, $2) and position('/' in substr(path, $3)) = 0 ${all ? '' : "and status = 'live'"}
      order by title`, [uid, p, p.length + 1])
  if (!self) {
    const { rows: [any] } = await db.query('select 1 as x from agent_files where user_id = $1 and starts_with(path, $2) limit 1', [uid, p])
    if (!any) throw new MemoryError(`There is no folder ${p}.`, 'not_found')
  }
  const folders = fs.filter((f) => f.path !== p && depthOf(f.path) === depthOf(p) + 1).map(({ path: fp, description }) => ({ path: fp, description }))
  return { path: p, description: self?.description ?? '', folders, pages }
}

export async function makeFolder(db, { path, description = '', actor, force = false }) {
  const p = folderPath(path)
  const by = actorOf(actor)
  const desc = checkDescription(description)
  return run(db, async (c) => {
    const have = await getFolder(c, db.userId, p)
    if (have) return { folder: have, created: false, changeId: null, summary: `${p} is already there.` }
    const made = await ensureFolders(c, db.userId, p, { description: desc, force })
    const summary = `Made the folder ${p}${desc ? ` (${desc})` : ''}.`
    const changeId = await record(c, db.userId, { actor: by, kind: 'folder_make', summary, before: { folders: [], pages: [] }, after: { folders: made, pages: [] } })
    return { folder: await getFolder(c, db.userId, p), created: true, changeId, summary }
  })
}

export async function describeFolder(db, { path, description, actor }) {
  const p = folderPath(path)
  const by = actorOf(actor)
  const desc = checkDescription(description)
  return run(db, async (c) => {
    const old = await getFolder(c, db.userId, p)
    if (!old) throw new MemoryError(`There is no folder ${p}.`, 'not_found')
    if (old.description === desc) return { folder: old, changeId: null, summary: `${p} already says that.` }
    await c.query('update agent_folders set description = $3 where user_id = $1 and path = $2', [db.userId, p, desc])
    const summary = `Changed what ${p} is for.`
    const changeId = await record(c, db.userId, {
      actor: by, kind: 'folder_describe', summary,
      before: { folders: [{ path: p, description: old.description }] }, after: { folders: [{ path: p, description: desc }] } })
    return { folder: await getFolder(c, db.userId, p), changeId, summary }
  })
}

/** Rename or move a folder, with every page and sub-folder inside it. */
export async function moveFolder(db, { from, to, actor, force = false }) {
  const a = folderPath(from), b = folderPath(to)
  const by = actorOf(actor)
  if (a === b) throw new MemoryError('That is where the folder already is.')
  if (b.startsWith(a)) throw new MemoryError(`A folder cannot be moved inside itself (${a} into ${b}).`)
  return run(db, async (c) => {
    const uid = db.userId
    const subs = await foldersUnder(c, uid, a)
    if (!subs.some((f) => f.path === a)) throw new MemoryError(`There is no folder ${a}.`, 'not_found')
    if (await getFolder(c, uid, b)) throw new MemoryError(`There is already a folder ${b}.`, 'exists')
    const deepest = Math.max(...subs.map((f) => depthOf(f.path)))
    if (deepest - depthOf(a) + depthOf(b) > MAX_DEPTH) throw new MemoryError(`That would put folders more than ${MAX_DEPTH} deep.`, 'too_deep')
    if (!force) await checkSimilar(c, uid, b)
    if (parentOf(b) !== '/') await ensureFolders(c, uid, parentOf(b), { force })
    const pages = await pagesUnder(c, uid, a, true)
    await saveVersions(c, uid, pages, by)
    await c.query('update agent_folders set path = $3 || substr(path, $4) where user_id = $1 and starts_with(path, $2)', [uid, a, b, a.length + 1])
    await c.query('update agent_files set path = $3 || substr(path, $4) where user_id = $1 and starts_with(path, $2)', [uid, a, b, a.length + 1])
    const verb = parentOf(a) === parentOf(b) ? 'Renamed' : 'Moved'
    const summary = `${verb} the folder ${a} to ${b}${pages.length ? ` with its ${pages.length} page${pages.length === 1 ? '' : 's'}` : ''}.`
    const changeId = await record(c, uid, {
      actor: by, kind: 'folder_move', summary,
      before: { folders: subs, pages: pages.map((p) => ({ id: p.id, path: p.path })) },
      after: { folders: subs.map((f) => ({ path: relocate(f.path, a, b), description: f.description })), pages: pages.map((p) => ({ id: p.id, path: relocate(p.path, a, b) })) } })
    return { from: a, to: b, moved: pages.length, changeId, summary }
  })
}

/** Move all pages (and sub-folders) of `from` into `into`, then remove `from`. */
export async function joinFolders(db, { from, into, actor }) {
  const a = folderPath(from), b = folderPath(into)
  const by = actorOf(actor)
  if (a === b) throw new MemoryError('Those are the same folder.')
  if (b.startsWith(a)) throw new MemoryError(`${b} is inside ${a}, so they cannot be joined that way round.`)
  return run(db, async (c) => {
    const uid = db.userId
    const subs = await foldersUnder(c, uid, a)
    if (!subs.some((f) => f.path === a)) throw new MemoryError(`There is no folder ${a}.`, 'not_found')
    const deepest = Math.max(...subs.map((f) => depthOf(f.path)))
    if (deepest - depthOf(a) + depthOf(b) > MAX_DEPTH) throw new MemoryError(`That would put folders more than ${MAX_DEPTH} deep.`, 'too_deep')
    const pages = await pagesUnder(c, uid, a, true)
    // a page may not land on one that is already there
    const targets = pages.map((p) => relocate(p.path, a, b))
    const { rows: clash } = await c.query('select path from agent_files where user_id = $1 and path = any($2) and not (id = any($3))', [uid, targets, pages.map((p) => p.id)])
    if (clash.length) throw new MemoryError(`${clash[0].path} already exists, so the folders cannot be joined until one of the two pages is renamed or merged.`, 'exists')
    const intoMade = await ensureFolders(c, uid, b, { force: true })
    await saveVersions(c, uid, pages, by)
    if (pages.length) {
      await c.query(
        `update agent_files f set path = v.np from unnest($2::bigint[], $3::text[]) as v(id, np) where f.user_id = $1 and f.id = v.id`,
        [uid, pages.map((p) => p.id), targets])
    }
    await c.query('delete from agent_folders where user_id = $1 and starts_with(path, $2)', [uid, a])
    const added = [...intoMade]
    for (const f of subs) {
      if (f.path === a) continue
      const { rows } = await c.query(
        'insert into agent_folders (user_id, path, description) values ($1,$2,$3) on conflict (user_id, path) do nothing returning path, description',
        [uid, relocate(f.path, a, b), f.description])
      added.push(...rows)
    }
    const summary = `Joined ${a} into ${b} (${pages.length} page${pages.length === 1 ? '' : 's'} moved).`
    const changeId = await record(c, uid, {
      actor: by, kind: 'folder_join', summary,
      before: { folders: subs, pages: pages.map((p) => ({ id: p.id, path: p.path })) },
      after: { folders: added, pages: pages.map((p, i) => ({ id: p.id, path: targets[i] })) } })
    return { from: a, into: b, moved: pages.length, changeId, summary }
  })
}

/** Remove a folder, only when nothing is in it. */
export async function removeFolder(db, { path, actor }) {
  const p = folderPath(path)
  const by = actorOf(actor)
  return run(db, async (c) => {
    const uid = db.userId
    const have = await getFolder(c, uid, p)
    if (!have) throw new MemoryError(`There is no folder ${p}.`, 'not_found')
    const { rows: [n] } = await c.query(
      `select (select count(*)::int from agent_files where user_id = $1 and starts_with(path, $2)) as pages,
              (select count(*)::int from agent_folders where user_id = $1 and starts_with(path, $2) and path <> $2) as folders`, [uid, p])
    if (n.pages || n.folders) {
      throw new MemoryError(`${p} still has ${n.pages} page${n.pages === 1 ? '' : 's'}${n.folders ? ` and ${n.folders} folder${n.folders === 1 ? '' : 's'}` : ''} in it. Move them out first, or join the folder into another.`, 'not_empty')
    }
    await c.query('delete from agent_folders where user_id = $1 and path = $2', [uid, p])
    const summary = `Removed the empty folder ${p}.`
    const changeId = await record(c, uid, {
      actor: by, kind: 'folder_remove', summary,
      before: { folders: [{ path: p, description: have.description }], pages: [] }, after: { folders: [], pages: [] } })
    return { path: p, changeId, summary }
  })
}

// ---------- pages ----------

/** A page, or null. Reading counts as an opening (opened_count, last_opened_at) unless { count: false }. */
export async function readPage(db, path, { count = true } = {}) {
  const p = pagePath(path)
  const sql = count
    ? `update agent_files set opened_count = opened_count + 1, last_opened_at = now() where user_id = $1 and path = $2 returning ${PAGE_COLS}`
    : `select ${PAGE_COLS} from agent_files where user_id = $1 and path = $2`
  const { rows } = await db.query(sql, [db.userId, p])
  return rows[0] ?? null
}

/** Several pages, in the order asked; ones that do not exist are left out. */
export async function readPages(db, paths, { count = true } = {}) {
  const ps = [...new Set((paths ?? []).map(pagePath))]
  if (!ps.length) return []
  const sql = count
    ? `update agent_files set opened_count = opened_count + 1, last_opened_at = now() where user_id = $1 and path = any($2) returning ${PAGE_COLS}`
    : `select ${PAGE_COLS} from agent_files where user_id = $1 and path = any($2)`
  const { rows } = await db.query(sql, [db.userId, ps])
  return ps.map((p) => rows.find((r) => r.path === p)).filter(Boolean)
}

/** Links like [[coriander]] (or [[coriander|the herb]]) in a page: the targets, once each. */
export function linksIn(content) {
  const out = []
  for (const m of String(content ?? '').matchAll(/\[\[([^[\]\n]{1,120})\]\]/g)) {
    const t = m[1].split('|')[0].trim()
    if (t && !out.includes(t)) out.push(t)
  }
  return out
}

/** The path of the page a link points at (by path, slug or title), or null. Live pages win over archived ones. */
export async function resolveLink(db, target) {
  const t = String(target ?? '').trim()
  if (!t) return null
  if (t.includes('/')) {
    try {
      const { rows: [r] } = await db.query('select path from agent_files where user_id = $1 and path = $2', [db.userId, pagePath(t)])
      if (r) return r.path
    } catch (e) { if (!(e instanceof MemoryError)) throw e }
  }
  const slug = t.toLowerCase().replace(/[\s_]+/g, '-')
  const { rows } = await db.query(
    `select path from agent_files where user_id = $1 and (lower(title) = lower($2) or regexp_replace(path, '^.*/', '') = $3)
      order by (status = 'live') desc, length(path), path limit 1`, [db.userId, t, slug])
  return rows[0]?.path ?? null
}

function cleanFields(a) {
  const f = {}
  const has = (k) => a[k] !== undefined
  if (has('title')) {
    const s = oneLine(a.title)
    if (!s) throw new MemoryError('A page needs a title.')
    checkSize('title', s, LIMITS.title); f.title = s
  }
  if (has('summary')) { f.summary = oneLine(a.summary ?? ''); checkSize('summary', f.summary, LIMITS.summary) }
  if (has('content')) { f.content = String(a.content ?? ''); checkSize('page', f.content, LIMITS.content) }
  if (has('prompt_slot')) {
    if (a.prompt_slot !== null && !SLOTS.includes(a.prompt_slot)) throw new MemoryError('prompt_slot must be "farm", "rules" or empty.')
    f.prompt_slot = a.prompt_slot
  }
  if (has('prompt_text')) {
    f.prompt_text = a.prompt_text === null ? null : String(a.prompt_text)
    if (f.prompt_text !== null) checkSize('short version for the prompt', f.prompt_text, LIMITS.promptText)
  }
  if (has('status')) {
    if (!STATUSES.includes(a.status)) throw new MemoryError(`status must be one of ${STATUSES.join(', ')}.`)
    f.status = a.status
  }
  if (has('check_on')) f.check_on = a.check_on === null ? null : isoDate(a.check_on, 'check date')
  for (const [k, label] of [['title', 'title'], ['summary', 'summary'], ['content', 'page'], ['prompt_text', 'short version for the prompt']]) checkSensitive(label, f[k])
  return f
}

/**
 * Create a page or change one. Only the fields given change (null clears prompt_slot, prompt_text and check_on).
 * The old state is kept in agent_file_versions. A new folder is made for the page if needed ({ force: true } skips the look-alike check).
 * Returns { page, created, changeId, summary }; changeId is null when nothing needed changing.
 */
export async function writePage(db, args) {
  const p = pagePath(args.path)
  const by = actorOf(args.actor)
  const f = cleanFields(args)
  const folderDescription = args.folder_description === undefined ? '' : checkDescription(args.folder_description)
  return run(db, async (c) => {
    const uid = db.userId
    const old = await pageRow(c, uid, p, true)
    const folder = pageFolder(p)
    if (!old) {
      const { rows: [n] } = await c.query('select count(*)::int as n from agent_files where user_id = $1', [uid])
      if (n.n >= LIMITS.maxPages) throw new MemoryError(`There are already ${n.n} pages. Join or archive some before adding more.`, 'too_many')
      const made = await ensureFolders(c, uid, folder, { description: folderDescription, force: args.force })
      const row = { title: titleFromSlug(p), summary: '', content: '', prompt_slot: null, prompt_text: null, status: 'live', check_on: null, ...f }
      const { rows: [page] } = await c.query(
        `insert into agent_files (user_id, path, title, summary, content, prompt_slot, prompt_text, status, check_on)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning ${PAGE_COLS}`,
        [uid, p, row.title, row.summary, row.content, row.prompt_slot, row.prompt_text, row.status, row.check_on])
      const summary = `Saved ${page.title} in ${folder}.`
      const changeId = await record(c, uid, { actor: by, kind: 'page_write', summary, before: null, after: { page: snap(page), folders_made: made.map((m) => m.path), reason: args.reason ?? null } })
      return { page, created: true, changeId, summary }
    }
    const changed = Object.keys(f).filter((k) => (f[k] ?? null) !== (old[k] ?? null))
    if (!changed.length) return { page: old, created: false, changeId: null, summary: `${old.title} already says that.` }
    await saveVersion(c, uid, old, by)
    const sets = changed.map((k, i) => `${k} = $${i + 3}`).join(', ')
    const { rows: [page] } = await c.query(`update agent_files set ${sets} where user_id = $1 and id = $2 returning ${PAGE_COLS}`, [uid, old.id, ...changed.map((k) => f[k])])
    const summary = `Updated ${page.title} in ${folder}.`
    const changeId = await record(c, uid, { actor: by, kind: 'page_write', summary, before: { page: snap(old) }, after: { page: snap(page), reason: args.reason ?? null } })
    return { page, created: false, changeId, summary }
  })
}

export async function movePage(db, { from, to, actor, force = false }) {
  const a = pagePath(from), b = pagePath(to)
  const by = actorOf(actor)
  if (a === b) throw new MemoryError('That is where the page already is.')
  return run(db, async (c) => {
    const uid = db.userId
    const old = await pageRow(c, uid, a, true)
    if (!old) throw new MemoryError(`There is no page ${a}.`, 'not_found')
    if (await pageRow(c, uid, b)) throw new MemoryError(`There is already a page ${b}.`, 'exists')
    const made = await ensureFolders(c, uid, pageFolder(b), { force })
    await saveVersion(c, uid, old, by)
    const { rows: [page] } = await c.query(`update agent_files set path = $3 where user_id = $1 and id = $2 returning ${PAGE_COLS}`, [uid, old.id, b])
    const summary = `Moved ${page.title} to ${pageFolder(b)}${nameOf(`${b}/`) === nameOf(`${a}/`) ? '' : ` as ${nameOf(`${b}/`)}`}.`
    const changeId = await record(c, uid, { actor: by, kind: 'page_move', summary, before: { page: snap(old) }, after: { page: snap(page), folders_made: made.map((m) => m.path) } })
    return { page, changeId, summary }
  })
}

/** Archive: the page leaves the normal search but is never deleted. */
export async function archivePage(db, { path, actor }) {
  const p = pagePath(path)
  const by = actorOf(actor)
  return run(db, async (c) => {
    const uid = db.userId
    const old = await pageRow(c, uid, p, true)
    if (!old) throw new MemoryError(`There is no page ${p}.`, 'not_found')
    if (old.status === 'archived') return { page: old, changeId: null, summary: `${old.title} is already archived.` }
    await saveVersion(c, uid, old, by)
    const { rows: [page] } = await c.query(`update agent_files set status = 'archived' where user_id = $1 and id = $2 returning ${PAGE_COLS}`, [uid, old.id])
    const summary = `Archived ${page.title}.`
    const changeId = await record(c, uid, { actor: by, kind: 'page_archive', summary, before: { page: snap(old) }, after: { page: snap(page) } })
    return { page, changeId, summary }
  })
}

/** Delete a page for good (owner use). A version is kept first, so it can still be restored or undone. */
export async function deletePage(db, { path, actor }) {
  const p = pagePath(path)
  const by = actorOf(actor)
  return run(db, async (c) => {
    const uid = db.userId
    const old = await pageRow(c, uid, p, true)
    if (!old) throw new MemoryError(`There is no page ${p}.`, 'not_found')
    await saveVersion(c, uid, old, by)
    await c.query('delete from agent_files where user_id = $1 and id = $2', [uid, old.id])
    const summary = `Deleted ${old.title}.`
    const changeId = await record(c, uid, { actor: by, kind: 'page_delete', summary, before: { page: snap(old) }, after: null })
    return { path: p, changeId, summary }
  })
}

// ---------- finding pages ----------

let trigramKnown
async function hasTrigram(db) {
  if (trigramKnown === undefined) {
    const { rows } = await db.query("select 1 from pg_extension where extname = 'pg_trgm'")
    trigramKnown = rows.length > 0
  }
  return trigramKnown
}

/**
 * Normal search: live pages only. { archive: true }: archived, finished and dropped pages only.
 * Full-text search on title, summary and content, plus trigram similarity on the title so a misspelt name still finds its page.
 * A question with no page matching every word is tried again matching any word. At most 5 results.
 */
export async function searchPages(db, query, { archive = false, limit = 5 } = {}) {
  const q = oneLine(query ?? '')
  if (!q) return []
  const n = Math.min(5, Math.max(1, Math.floor(Number(limit) || 5)))
  const trgm = await hasTrigram(db)
  const like = `%${escapeLike(q)}%`
  const statusSql = archive ? "status <> 'live'" : "status = 'live'"
  const fuzzy = trgm ? 'similarity(title, $2)' : '0'
  const run1 = async (tsq, params) => {
    const { rows } = await db.query(
      `select path, title, summary, status, (ts_rank_cd(tsv, tq) + greatest(${fuzzy}, ${trgm ? 'word_similarity(title, $2) * 0.8' : '0'})) as rank
         from agent_files, ${tsq} tq
        where user_id = $1 and ${statusSql}
          and (tsv @@ tq or title ilike $3 ${trgm ? 'or similarity(title, $2) > 0.3 or word_similarity(title, $2) > 0.55' : ''})
        order by rank desc, updated_at desc limit $4`, params)
    return rows.map((r) => ({ ...r, rank: Number(r.rank) }))
  }
  let rows = await run1("websearch_to_tsquery('english', $2)", [db.userId, q, like, n])
  if (!rows.length) {
    const words = [...new Set(q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((w) => w.length > 1).slice(0, 12)
    if (words.length > 1) rows = await run1("to_tsquery('english', $2)", [db.userId, words.join(' | '), like, n])
  }
  return rows
}

/**
 * Up to 3 live pages whose title (or slug) appears in `text` as a whole word or phrase, for opening automatically when a message names them.
 * Customers, crops and plans come first. Pages already always in the prompt are left out.
 */
export async function findNamed(db, text) {
  const t = String(text ?? '').trim()
  if (t.length < 2) return []
  const { rows } = await db.query(
    String.raw`select path, title, summary, status from agent_files
      where user_id = $1 and status = 'live' and prompt_slot is null and char_length(title) >= 2
        and ($2 ~* ('(?<![[:alnum:]_])' || regexp_replace(replace(title, '-', ' '), '([^[:alnum:] ])', '\\\1', 'g') || '(?![[:alnum:]_])')
          or $2 ~* ('(?<![[:alnum:]_])' || regexp_replace(replace(regexp_replace(path, '^.*/', ''), '-', ' '), '([^[:alnum:] ])', '\\\1', 'g') || '(?![[:alnum:]_])'))
      order by (starts_with(path, '/customers/') or starts_with(path, '/crops/') or starts_with(path, '/plans/')) desc, char_length(title) desc, path
      limit 3`, [db.userId, t.replace(/-/g, ' ')])
  return rows
}

// ---------- the prompt ----------

/** What goes in the prompt every time: the pages marked farm and rules, live plans, reminders in their dates, and the index. */
export async function promptParts(db, today) {
  isoDate(today, 'day')
  const uid = db.userId
  const slot = async (s) => (await db.query(
    "select path, title, coalesce(prompt_text, content) as text from agent_files where user_id = $1 and prompt_slot = $2 and status = 'live' order by path", [uid, s])).rows
  const [farm, rules, plans, reminders, index] = await Promise.all([
    slot('farm'), slot('rules'),
    db.query(
      `select path, title, summary, check_on::text as check_on, (check_on is not null and check_on <= $2::date) as due
         from agent_files where user_id = $1 and status = 'live' and starts_with(path, '/plans/') order by check_on nulls last, path`, [uid, today]),
    liveReminders(db, today),
    listIndex(db),
  ])
  return { farm, rules, plans: plans.rows, reminders, index }
}

// ---------- reminders ----------

const REMINDER_COLS = 'id, text, starts_on::text as starts_on, ends_on::text as ends_on, ended_early, created_at'
const remSnap = (r) => r && { id: r.id, text: r.text, starts_on: r.starts_on, ends_on: r.ends_on, ended_early: r.ended_early }
const sameRem = (a, b) => ['id', 'text', 'starts_on', 'ends_on', 'ended_early'].every((k) => a?.[k] === b?.[k])

/** Add a reminder. With no ends_on it lasts 7 days from today and says so (defaulted: true). */
export async function addReminder(db, { text, starts_on, ends_on, actor }, today) {
  isoDate(today, 'day')
  const by = actorOf(actor)
  const t = oneLine(text ?? '')
  if (!t) throw new MemoryError('A reminder needs some words.')
  checkSize('reminder', t, LIMITS.reminder)
  checkSensitive('reminder', t)
  const start = starts_on ? isoDate(starts_on, 'start date') : today
  const defaulted = !ends_on
  const end = defaulted ? addDays(today, 7) : isoDate(ends_on, 'end date')
  if (end < start) throw new MemoryError('A reminder cannot end before it starts.')
  return run(db, async (c) => {
    const { rows: [r] } = await c.query(
      `insert into agent_reminders (user_id, text, starts_on, ends_on) values ($1,$2,$3,$4) returning ${REMINDER_COLS}`, [db.userId, t, start, end])
    const summary = defaulted
      ? `Reminder set until ${prettyDate(end)} (7 days, as no end date was given).`
      : `Reminder set until ${prettyDate(end)}.`
    const changeId = await record(c, db.userId, { actor: by, kind: 'reminder_add', summary, before: null, after: { reminder: remSnap(r) } })
    return { reminder: r, defaulted, changeId, summary }
  })
}

/** Change when a reminder ends (also brings back one that was ended early). */
export async function extendReminder(db, { id, ends_on, actor }) {
  const by = actorOf(actor)
  const end = isoDate(ends_on, 'end date')
  return run(db, async (c) => {
    const { rows: [old] } = await c.query(`select ${REMINDER_COLS} from agent_reminders where user_id = $1 and id = $2 for update`, [db.userId, id])
    if (!old) throw new MemoryError('There is no such reminder.', 'not_found')
    if (end < old.starts_on) throw new MemoryError('A reminder cannot end before it starts.')
    const { rows: [r] } = await c.query(
      `update agent_reminders set ends_on = $3, ended_early = false where user_id = $1 and id = $2 returning ${REMINDER_COLS}`, [db.userId, id, end])
    const summary = `Reminder now runs until ${prettyDate(end)}.`
    const changeId = await record(c, db.userId, { actor: by, kind: 'reminder_extend', summary, before: { reminder: remSnap(old) }, after: { reminder: remSnap(r) } })
    return { reminder: r, changeId, summary }
  })
}

export async function endReminder(db, { id, actor }) {
  const by = actorOf(actor)
  return run(db, async (c) => {
    const { rows: [old] } = await c.query(`select ${REMINDER_COLS} from agent_reminders where user_id = $1 and id = $2 for update`, [db.userId, id])
    if (!old) throw new MemoryError('There is no such reminder.', 'not_found')
    if (old.ended_early) return { reminder: old, changeId: null, summary: 'That reminder has already ended.' }
    const { rows: [r] } = await c.query(`update agent_reminders set ended_early = true where user_id = $1 and id = $2 returning ${REMINDER_COLS}`, [db.userId, id])
    const summary = 'Ended the reminder early.'
    const changeId = await record(c, db.userId, { actor: by, kind: 'reminder_end', summary, before: { reminder: remSnap(old) }, after: { reminder: remSnap(r) } })
    return { reminder: r, changeId, summary }
  })
}

/** Reminders that apply on `today`: started, not past their end date, not ended early. */
export async function liveReminders(db, today) {
  isoDate(today, 'day')
  const { rows } = await db.query(
    `select id, text, starts_on::text as starts_on, ends_on::text as ends_on from agent_reminders
      where user_id = $1 and starts_on <= $2::date and $2::date <= ends_on and not ended_early order by ends_on, id`, [db.userId, today])
  return rows
}

/** Reminders still to come or running (and ended ones too with { includeEnded: true }); each says whether it is 'live', 'upcoming' or 'ended'. */
export async function listReminders(db, { today, includeEnded = false } = {}) {
  isoDate(today, 'day')
  const { rows } = await db.query(
    `select ${REMINDER_COLS},
            case when ended_early or ends_on < $2::date then 'ended' when starts_on > $2::date then 'upcoming' else 'live' end as state
       from agent_reminders where user_id = $1 ${includeEnded ? '' : 'and not ended_early and ends_on >= $2::date'}
      order by ends_on desc, id desc limit 200`, [db.userId, today])
  return rows
}

// ---------- versions ----------

export async function listVersions(db, path) {
  const p = pagePath(path)
  const { rows } = await db.query(
    `select id, path, title, summary, content, prompt_slot, prompt_text, status, saved_at, saved_by from agent_file_versions
      where user_id = $1 and (path = $2 or file_id = (select id from agent_files where user_id = $1 and path = $2))
      order by saved_at desc, id desc limit 50`, [db.userId, p])
  return rows
}

/** Put a page back as it was in an old version (its path stays where it is now; a deleted page is made again at `path`). */
export async function restoreVersion(db, { path, versionId, actor }) {
  const p = pagePath(path)
  const by = actorOf(actor)
  return run(db, async (c) => {
    const uid = db.userId
    const { rows: [v] } = await c.query('select * from agent_file_versions where user_id = $1 and id = $2', [uid, versionId])
    if (!v) throw new MemoryError('There is no such old version.', 'not_found')
    const old = await pageRow(c, uid, p, true)
    if (old && v.file_id !== null && v.file_id !== old.id && v.path !== p) throw new MemoryError('That old version belongs to a different page.', 'invalid')
    if (!old && v.path !== p) throw new MemoryError('That old version belongs to a different page.', 'invalid')
    let page
    if (old) {
      await saveVersion(c, uid, old, by)
      page = (await c.query(
        `update agent_files set title = $3, summary = $4, content = $5, prompt_slot = $6, prompt_text = $7, status = $8 where user_id = $1 and id = $2 returning ${PAGE_COLS}`,
        [uid, old.id, v.title, v.summary, v.content, v.prompt_slot, v.prompt_text, v.status])).rows[0]
    } else {
      await ensureFolders(c, uid, pageFolder(p), { force: true })
      page = (await c.query(
        `insert into agent_files (user_id, path, title, summary, content, prompt_slot, prompt_text, status) values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${PAGE_COLS}`,
        [uid, p, v.title, v.summary, v.content, v.prompt_slot, v.prompt_text, v.status])).rows[0]
    }
    const summary = `Put ${page.title} back to how it was on ${prettyDate(new Date(v.saved_at).toISOString().slice(0, 10))}.`
    const changeId = await record(c, uid, { actor: by, kind: 'page_restore', summary, before: old ? { page: snap(old) } : null, after: { page: snap(page) } })
    return { page, changeId, summary }
  })
}

// ---------- undo ----------

const changedSince = (what) => new MemoryError(`${what} has been changed since, so this cannot be undone safely. Look at it and change it by hand if you want it different.`, 'changed_since')

async function undoPage(c, uid, ch) {
  const before = ch.before?.page ?? null, after = ch.after?.page ?? null
  if (before && after) {
    const cur = await pageById(c, uid, after.id, true)
    if (!cur || !sameSnap(snap(cur), after)) throw changedSince(cur ? cur.title : 'That page')
    if (before.path !== cur.path) {
      if (await pageRow(c, uid, before.path)) throw changedSince(before.path)
      await ensureFolders(c, uid, pageFolder(before.path), { force: true })
    }
    await saveVersion(c, uid, cur, 'undo')
    const { rows: [page] } = await c.query(
      `update agent_files set path = $3, title = $4, summary = $5, content = $6, prompt_slot = $7, prompt_text = $8, status = $9, check_on = $10
        where user_id = $1 and id = $2 returning ${PAGE_COLS}`,
      [uid, cur.id, before.path, before.title, before.summary, before.content, before.prompt_slot, before.prompt_text, before.status, before.check_on])
    return { page }
  }
  if (!before && after) {                                  // it was made: take it away again
    const cur = await pageById(c, uid, after.id, true)
    if (!cur || !sameSnap(snap(cur), after)) throw changedSince(cur ? cur.title : 'That page')
    await saveVersion(c, uid, cur, 'undo')
    await c.query('delete from agent_files where user_id = $1 and id = $2', [uid, cur.id])
    for (const f of [...(ch.after.folders_made ?? [])].reverse()) {
      const { rows: [n] } = await c.query(
        `select (select count(*) from agent_files where user_id = $1 and starts_with(path, $2)) + (select count(*) from agent_folders where user_id = $1 and starts_with(path, $2) and path <> $2) as n`, [uid, f])
      if (Number(n.n) === 0) await c.query('delete from agent_folders where user_id = $1 and path = $2', [uid, f])
    }
    return { page: null }
  }
  if (before && !after) {                                  // it was deleted: bring it back
    if (await pageRow(c, uid, before.path)) throw changedSince(before.path)
    await ensureFolders(c, uid, pageFolder(before.path), { force: true })
    const { rows: [page] } = await c.query(
      `insert into agent_files (id, user_id, path, title, summary, content, prompt_slot, prompt_text, status, check_on)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning ${PAGE_COLS}`,
      [before.id, uid, before.path, before.title, before.summary, before.content, before.prompt_slot, before.prompt_text, before.status, before.check_on])
    await saveVersion(c, uid, page, 'undo')
    return { page }
  }
  throw new MemoryError('Nothing to undo there.')
}

// folders made, moved, joined or removed: put the folder rows and the pages back as they were
async function undoLayout(c, uid, ch) {
  const before = ch.before ?? { folders: [], pages: [] }, after = ch.after ?? { folders: [], pages: [] }
  const moved = []
  for (const p of after.pages ?? []) {
    const cur = await pageById(c, uid, p.id, true)
    if (!cur || cur.path !== p.path) throw changedSince(cur?.title ?? 'A page in that folder')
    moved.push(cur)
  }
  for (const f of after.folders ?? []) {
    if (!(await getFolder(c, uid, f.path))) throw changedSince(f.path)
  }
  await saveVersions(c, uid, moved, 'undo')
  for (const p of before.pages ?? []) await c.query('update agent_files set path = $3 where user_id = $1 and id = $2', [uid, p.id, p.path])
  for (const f of [...(after.folders ?? [])].sort((x, y) => y.path.length - x.path.length)) {
    const { rows: [n] } = await c.query(
      `select (select count(*) from agent_files where user_id = $1 and starts_with(path, $2)) + (select count(*) from agent_folders where user_id = $1 and starts_with(path, $2) and path <> $2) as n`, [uid, f.path])
    if (Number(n.n) > 0) throw changedSince(f.path)
    await c.query('delete from agent_folders where user_id = $1 and path = $2', [uid, f.path])
  }
  for (const f of before.folders ?? []) {
    await c.query('insert into agent_folders (user_id, path, description) values ($1,$2,$3) on conflict (user_id, path) do nothing', [uid, f.path, f.description])
  }
  return {}
}

async function undoDescribe(c, uid, ch) {
  const [was] = ch.before.folders, [now] = ch.after.folders
  const cur = await getFolder(c, uid, now.path)
  if (!cur || cur.description !== now.description) throw changedSince(now.path)
  await c.query('update agent_folders set description = $3 where user_id = $1 and path = $2', [uid, now.path, was.description])
  return {}
}

async function undoReminder(c, uid, ch) {
  const before = ch.before?.reminder ?? null, after = ch.after.reminder
  const { rows: [cur] } = await c.query(`select ${REMINDER_COLS} from agent_reminders where user_id = $1 and id = $2 for update`, [uid, after.id])
  if (!cur || !sameRem(remSnap(cur), after)) throw changedSince('That reminder')
  if (!before) await c.query('delete from agent_reminders where user_id = $1 and id = $2', [uid, cur.id])
  else await c.query('update agent_reminders set text = $3, starts_on = $4, ends_on = $5, ended_early = $6 where user_id = $1 and id = $2', [uid, cur.id, before.text, before.starts_on, before.ends_on, before.ended_early])
  return {}
}

/**
 * Reverse one change from the ledger. Refused (MemoryError) when it is already undone, or when the thing it changed has been
 * changed again since (code 'changed_since'), so nothing newer is ever overwritten.
 */
export async function undoChange(db, changeId, { actor } = {}) {
  actorOf(actor ?? 'owner')
  return run(db, async (c) => {
    const uid = db.userId
    const { rows: [ch] } = await c.query('select * from agent_memory_changes where user_id = $1 and id = $2 for update', [uid, changeId])
    if (!ch) throw new MemoryError('There is no such change.', 'not_found')
    if (ch.undone_at) throw new MemoryError('That change has already been undone.', 'already_undone')
    let out
    if (ch.kind.startsWith('page_')) out = await undoPage(c, uid, ch)
    else if (ch.kind === 'folder_describe') out = await undoDescribe(c, uid, ch)
    else if (ch.kind.startsWith('folder_')) out = await undoLayout(c, uid, ch)
    else if (ch.kind.startsWith('reminder_')) out = await undoReminder(c, uid, ch)
    else throw new MemoryError(`Changes of kind ${ch.kind} cannot be undone.`)
    await c.query('update agent_memory_changes set undone_at = clock_timestamp() where id = $1', [ch.id])
    return { changeId: ch.id, summary: `Undid: ${ch.summary}`, ...out }
  })
}

/** The change ledger, newest first (add { full: true } to include what each change was before and after). */
export async function recentChanges(db, { limit = 20, full = false } = {}) {
  const n = Math.min(200, Math.max(1, Math.floor(Number(limit) || 20)))
  const { rows } = await db.query(
    `select id, at, actor, kind, summary, undone_at ${full ? ', before, after' : ''} from agent_memory_changes where user_id = $1 order by at desc, id desc limit $2`, [db.userId, n])
  return rows
}

// ---------- for the weekly tidy and the Memory page ----------

/**
 * Pages (not archived) by how often they are opened, most first, for deciding what moves into or out of the prompt.
 * idle_days counts back from `today` (or the database's date) to the last opening, or to when the page was made if it was never opened;
 * opened_recently is true when that is within sinceDays.
 */
export async function usageStats(db, { sinceDays = 30, today } = {}) {
  const day = today ? isoDate(today, 'day') : null
  const { rows } = await db.query(
    `select path, title, status, prompt_slot, (prompt_slot is not null) as in_prompt, opened_count, last_opened_at,
            char_length(content) as chars, char_length(coalesce(prompt_text, content)) as prompt_chars,
            (coalesce($2::date, current_date) - coalesce(last_opened_at, created_at)::date) as idle_days
       from agent_files where user_id = $1 and status = 'live' order by opened_count desc, path`, [db.userId, day])
  return rows.map((r) => ({ ...r, opened_recently: r.last_opened_at !== null && r.idle_days <= sinceDays }))
}

const yamlText = (s) => JSON.stringify(String(s ?? ''))

/** Every page as a markdown file with a frontmatter block, for downloading: [{ path: 'customers/example-cafe.md', markdown }]. */
export async function exportAll(db) {
  const { rows } = await db.query(`select ${PAGE_COLS} from agent_files where user_id = $1 order by path`, [db.userId])
  return rows.map((r) => {
    const head = [`title: ${yamlText(r.title)}`, `summary: ${yamlText(r.summary)}`, `status: ${r.status}`]
    if (r.prompt_slot) head.push(`prompt_slot: ${r.prompt_slot}`)
    if (r.check_on) head.push(`check_on: ${r.check_on}`)
    head.push(`updated: ${new Date(r.updated_at).toISOString().slice(0, 10)}`)
    return { path: `${r.path.slice(1)}.md`, markdown: `---\n${head.join('\n')}\n---\n${r.content}${r.content.endsWith('\n') || !r.content ? '' : '\n'}` }
  })
}
