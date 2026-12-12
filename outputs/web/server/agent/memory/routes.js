import { Router } from 'express'
import { noStore, scoped } from '../../auth/middleware.js'
import { HttpError } from '../../auth/validate.js'
import { todayIso } from '../../dates.js'
import { body, id } from '../../input.js'
import * as memory from './store.js'
import { makeZip } from './zip.js'

// The Memory page's API: read, edit, move, delete and download everything the assistant remembers.
// All storage goes through ./store.js (so the ledger, versions and undo stay right); every change here is the owner's ('owner').
// The assistant writes through its own tools; both end up in the same ledger, so an Undo works on either.
export const router = Router()
router.use('/agent/memory', noStore, scoped)

const BASE = '/agent/memory'
const ACTOR = 'owner'

// What a refusal from the store means for the caller: a bad request, something missing, or a clash with what is saved now.
const STATUS = { invalid: 400, too_deep: 400, too_big: 400, sensitive: 400, too_many: 400, not_found: 404 }
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (e) {
    if (e instanceof memory.MemoryError) throw new HttpError(STATUS[e.code] ?? 409, e.message, e.code)
    throw e
  }
}

// ---------- reading what was sent ----------

const bad = (msg) => new HttpError(400, msg)
const str = (v, field, max = 200) => {
  if (typeof v !== 'string' || !v.trim()) throw bad(`${field} is needed.`)
  if (v.length > max) throw bad(`${field} is too long.`)
  return v
}
const qstr = (req, key, max = 200) => str(req.query[key], `"${key}"`, max)
// optional text (not trimmed: page text keeps its own spacing); undefined stays undefined so the store leaves it alone
const optText = (v, field, max) => {
  if (v === undefined || v === null) return v
  if (typeof v !== 'string') throw bad(`${field} must be text.`)
  if (v.length > max) throw bad(`${field} is too long.`)
  return v
}
const flag = (v) => v === true || v === '1' || v === 'true'
// a box left empty means "none"
const orNull = (v) => (v === '' ? null : v)

function pageFields(b) {
  const f = {}
  const title = optText(b.title, 'The title', 400)
  const summary = optText(b.summary, 'The summary', 2000)
  const content = optText(b.content, 'The page', 100000)
  const promptText = optText(orNull(b.prompt_text), 'The short version', 100000)
  const folderDescription = optText(b.folder_description, 'The folder description', 2000)
  if (title !== undefined) f.title = title
  if (summary !== undefined) f.summary = summary
  if (content !== undefined) f.content = content
  if (promptText !== undefined) f.prompt_text = promptText
  if (b.prompt_slot !== undefined) {
    const slot = orNull(b.prompt_slot)
    if (slot !== null && slot !== 'farm' && slot !== 'rules') throw bad('"Always in view" must be farm, rules or off.')
    f.prompt_slot = slot
  }
  if (b.status !== undefined) {
    if (!['live', 'archived', 'done', 'dropped'].includes(b.status)) throw bad('The status must be live, archived, done or dropped.')
    f.status = b.status
  }
  if (b.check_on !== undefined) {
    const d = orNull(b.check_on)
    if (d !== null && typeof d !== 'string') throw bad('The check date must be a date.')
    f.check_on = d
  }
  if (folderDescription !== undefined) f.folder_description = folderDescription
  return f
}

// ---------- the overview ----------

// Every folder with its page count, folders inside folders. Counts include what is inside the folders below.
async function tree(db, path, description = '') {
  const { folders, pages } = await memory.listFolder(db, path)
  const kids = await Promise.all(folders.map((f) => tree(db, f.path, f.description)))
  return { path, description, pages: pages.length + kids.reduce((n, k) => n + k.pages, 0), own: pages.length, folders: kids }
}

router.get(BASE, wrap(async (req, res) => {
  const db = req.db
  const today = todayIso()
  const [parts, changes] = await Promise.all([memory.promptParts(db, today), memory.recentChanges(db, { limit: 20 })])
  const folders = await Promise.all(parts.index.map((f) => tree(db, f.path, f.description)))
  res.json({
    ok: true, today, pages: parts.index.reduce((n, f) => n + f.pages, 0),
    farm: parts.farm, rules: parts.rules, plans: parts.plans, reminders: parts.reminders, index: parts.index, folders, changes,
  })
}))

// ---------- folders ----------

router.get(`${BASE}/folder`, wrap(async (req, res) => {
  const folder = await memory.listFolder(req.db, qstr(req, 'path'), { all: flag(req.query.all) })
  res.json({ ok: true, ...folder })
}))

// The last part of a folder path, to put a folder somewhere else under its own name
const lastName = (folder) => folder.slice(0, -1).split('/').pop()
const parentOf = (folder) => folder.slice(0, folder.slice(0, -1).lastIndexOf('/') + 1)

router.post(`${BASE}/folder`, wrap(async (req, res) => {
  const b = body(req)
  const db = req.db
  const force = flag(b.force)
  const folderOf = (v, field) => memory.normalisePath(str(v, field), 'folder')
  let out
  switch (b.action) {
    case 'make':
      out = await memory.makeFolder(db, { path: str(b.path, 'The folder'), description: optText(b.description, 'The description', 2000) ?? '', actor: ACTOR, force })
      break
    case 'describe':
      out = await memory.describeFolder(db, { path: str(b.path, 'The folder'), description: optText(b.description, 'The description', 2000) ?? '', actor: ACTOR })
      break
    case 'rename': {                                   // { path, name } or { from, to }: the same place, a new name
      const from = folderOf(b.from ?? b.path, 'The folder')
      if (!b.to && String(b.name).includes('/')) throw bad('A folder name cannot have a slash in it. To put it in another folder, use Move.')
      const to = b.to ? folderOf(b.to, 'The new place') : memory.normalisePath(`${parentOf(from)}${str(b.name, 'The new name', 80)}`, 'folder')
      out = await memory.moveFolder(db, { from, to, actor: ACTOR, force })
      break
    }
    case 'move': {                                     // { path, into } or { from, to }: keep the name, change the folder it sits in
      const from = folderOf(b.from ?? b.path, 'The folder')
      const to = b.to ? folderOf(b.to, 'The new place') : memory.normalisePath(`${b.into === '/' || b.into === '' ? '/' : folderOf(b.into, 'The folder to move it into')}${lastName(from)}`, 'folder')
      out = await memory.moveFolder(db, { from, to, actor: ACTOR, force })
      break
    }
    case 'join':
      out = await memory.joinFolders(db, { from: str(b.from ?? b.path, 'The folder to join'), into: str(b.into, 'The folder to join it into'), actor: ACTOR })
      break
    case 'remove':
      out = await memory.removeFolder(db, { path: str(b.path, 'The folder'), actor: ACTOR })
      break
    default:
      throw bad('Choose what to do with the folder: make, describe, rename, move, join or remove.')
  }
  res.json({ ok: true, ...out })
}))

// ---------- pages ----------

router.get(`${BASE}/page`, wrap(async (req, res) => {
  // looking at a page here is not the assistant opening it, so it does not count towards what moves into the prompt
  const page = await memory.readPage(req.db, qstr(req, 'path'), { count: false })
  if (!page) throw new HttpError(404, `There is no page ${memory.normalisePath(req.query.path, 'page')}.`, 'not_found')
  // each [[link]] in it, with the page it leads to (or null when nothing has that name yet)
  const targets = memory.linksIn(page.content)
  const paths = await Promise.all(targets.map((t) => memory.resolveLink(req.db, t)))
  const found = await memory.readPages(req.db, paths.filter(Boolean), { count: false })
  const links = targets.map((target, i) => ({ target, path: paths[i], title: found.find((p) => p.path === paths[i])?.title ?? null }))
  res.json({ ok: true, page, links })
}))

router.put(`${BASE}/page`, wrap(async (req, res) => {
  const b = body(req)
  const out = await memory.writePage(req.db, { ...pageFields(b), path: str(b.path, 'The page'), actor: ACTOR, force: flag(b.force) })
  res.json({ ok: true, ...out })
}))

router.post(`${BASE}/page/move`, wrap(async (req, res) => {
  const b = body(req)
  const out = await memory.movePage(req.db, { from: str(b.from ?? b.path, 'The page'), to: str(b.to, 'The new place'), actor: ACTOR, force: flag(b.force) })
  res.json({ ok: true, ...out })
}))

router.post(`${BASE}/page/archive`, wrap(async (req, res) => {
  res.json({ ok: true, ...(await memory.archivePage(req.db, { path: str(body(req).path, 'The page'), actor: ACTOR })) })
}))

router.delete(`${BASE}/page`, wrap(async (req, res) => {
  res.json({ ok: true, ...(await memory.deletePage(req.db, { path: qstr(req, 'path'), actor: ACTOR })) })
}))

// ---------- reminders ----------

router.get(`${BASE}/reminders`, wrap(async (req, res) => {
  res.json({ ok: true, today: todayIso(), reminders: await memory.listReminders(req.db, { today: todayIso(), includeEnded: flag(req.query.ended) }) })
}))

router.post(`${BASE}/reminders`, wrap(async (req, res) => {
  const b = body(req)
  const db = req.db
  const date = (v, field) => (v === undefined || v === null || v === '' ? undefined : str(v, field, 40))
  let out
  switch (b.action) {
    case 'add':
      out = await memory.addReminder(db, { text: str(b.text, 'The reminder', 2000), starts_on: date(b.starts_on, 'The start date'), ends_on: date(b.ends_on, 'The end date'), actor: ACTOR }, todayIso())
      break
    case 'extend':
      out = await memory.extendReminder(db, { id: id(b.id, 'reminder'), ends_on: str(b.ends_on, 'The new end date', 40), actor: ACTOR })
      break
    case 'end':
      out = await memory.endReminder(db, { id: id(b.id, 'reminder'), actor: ACTOR })
      break
    default:
      throw bad('Choose what to do with the reminder: add, extend or end.')
  }
  res.json({ ok: true, ...out })
}))

// ---------- the ledger, undo and old versions ----------

router.get(`${BASE}/changes`, wrap(async (req, res) => {
  const n = req.query.limit === undefined ? 50 : id(req.query.limit, 'limit')
  res.json({ ok: true, changes: await memory.recentChanges(req.db, { limit: Math.min(200, n) }) })
}))

router.post(`${BASE}/undo`, wrap(async (req, res) => {
  res.json({ ok: true, ...(await memory.undoChange(req.db, id(body(req).change_id, 'change'), { actor: ACTOR })) })
}))

const SHOWN = 4000          // an old version's text is cut here in the list; the whole of it is put back by Restore
router.get(`${BASE}/versions`, wrap(async (req, res) => {
  const rows = await memory.listVersions(req.db, qstr(req, 'path'))
  res.json({
    ok: true,
    versions: rows.map((v) => ({ ...v, chars: v.content.length, truncated: v.content.length > SHOWN, content: v.content.slice(0, SHOWN) })),
  })
}))

router.post(`${BASE}/restore`, wrap(async (req, res) => {
  const b = body(req)
  const out = await memory.restoreVersion(req.db, { path: str(b.path, 'The page'), versionId: id(b.version_id, 'version'), actor: ACTOR })
  res.json({ ok: true, ...out })
}))

// ---------- finding things ----------

router.get(`${BASE}/search`, wrap(async (req, res) => {
  const q = qstr(req, 'q', 200)
  res.json({ ok: true, results: await memory.searchPages(req.db, q, { archive: flag(req.query.archive) }) })
}))

// ---------- download ----------

router.get(`${BASE}/export`, wrap(async (req, res) => {
  const today = todayIso()
  const [pages, reminders] = await Promise.all([memory.exportAll(req.db), memory.listReminders(req.db, { today, includeEnded: true })])
  const lines = reminders.map((r) => {
    const state = r.state === 'ended' ? (r.ended_early ? 'ended early' : 'ended') : r.state
    return `- ${r.text} (${r.starts_on} to ${r.ends_on}, ${state})`
  })
  const files = pages.map((p) => ({ name: p.path, data: p.markdown }))
  files.push({ name: 'reminders.md', data: `---\ntitle: "Reminders"\nupdated: ${today}\n---\n${lines.length ? `${lines.join('\n')}\n` : 'No reminders.\n'}` })
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="farm-memory-${today}.zip"` })
  res.end(makeZip(files))
}))
