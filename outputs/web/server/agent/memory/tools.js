// The assistant's memory tools: what the model calls to look at, write and tidy its own notes. Same shape as ../tools.js.
// Everything goes through store.js, always as actor 'agent', so every change is in the ledger and can be undone.
// A tool never throws: the answer is JSON with `ok: true`, or `{ error }` in plain words the model can pass on.
import * as store from './store.js'

const MAX_READ = 12_000                    // characters of one page given back
const MAX_LINKS = 20
const T = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } })
const str = (description) => ({ type: 'string', description })
const day = (what) => str(`${what}, YYYY-MM-DD.`)

export const MEMORY_TOOLS = [
  T('memory_search',
    'Search the farm\'s saved pages by words (titles, summaries and contents; spelling mistakes in names are forgiven). Gives at most 5 results, each with its path and one-line summary, not the pages themselves: open one with memory_read. Use it only as a last resort, after the index and the folders. Set archive to true only when the user asks about the past (finished plans, old pages).',
    { query: str('Words to look for.'), archive: { type: 'boolean', description: 'Search finished, dropped and archived pages instead of the live ones. Only when asked about the past.' } }, ['query']),
  T('memory_read',
    'Open a folder or a page. A path ending in "/" (like /customers/) gives the folders and pages in it, each with its summary. A path with no slash at the end (like /customers/example-cafe) gives the whole page, and the pages its [[links]] point to.',
    { path: str('A folder path ending in "/", or a page path.') }, ['path']),
  T('memory_save',
    'Write or change one page (one page per call). To change a page, give its path and only what changes: the other fields stay. For a new page give path, title, summary (one line) and content. Use it for plans too (a page under /plans/ with check_on, the day to look at it again; status "done" or "dropped" when it ends). Look first and update the page that exists rather than adding a second. A missing folder is made for you. Never put passwords or card or bank details in a page. Returns a change_id: tell the user in one line what was saved, and that they can say "undo that".',
    {
      path: str('Page path like /customers/example-cafe: lower case, letters, numbers and hyphens, one to three folders.'),
      title: str('Short title, as people would say it (a customer or crop name for those pages).'),
      summary: str('One line, up to 200 characters, shown in folder lists and search.'),
      content: str('The whole page as plain text or markdown. Replaces the old content, so include what is still true. Link other pages like [[coriander]].'),
      prompt_slot: str('"farm" or "rules" to keep a short version in front of you in every chat; "none" to take it out. Only for what is needed in most chats.'),
      prompt_text: str('The short version that goes in the prompt (up to 3,000 characters). Without it the whole page is used.'),
      status: { type: 'string', enum: ['live', 'archived', 'done', 'dropped'], description: 'Leave out for a live page. "done" or "dropped" for a finished plan.' },
      check_on: str('For a plan: the day to bring it up again, YYYY-MM-DD, or "none" for no date.'),
      folder_description: str('If this makes a new folder: one line saying what the folder is for.'),
      reason: str('Why, in a few words, for the record.'),
    }, ['path']),
  T('set_reminder',
    'Add, extend or end a reminder: something that only matters for a while. "add" needs text, and ends_on (the last day it shows). Without ends_on it lasts 7 days and the result says so. "extend" needs id and ends_on. "end" needs id (ends it today). Ids are shown beside the reminders in your notes.',
    { action: { type: 'string', enum: ['add', 'extend', 'end'] }, text: str('For add: what to remember.'), ends_on: day('The last day it applies'), id: { type: 'integer', description: 'For extend and end: the reminder\'s number.' } }, ['action']),
  T('memory_folder',
    'Make, describe, rename, move, join or remove a folder. Look at the index first: never make a second folder for a subject that has one. make: path and description. describe: path and description. rename or move: path and to (a new path; for rename a bare new name is enough). join: path (the folder that goes) and to (the folder it joins), moving all its pages across and then removing it. remove: path, only if it is empty. Folders go at most three deep. Returns a change_id.',
    {
      action: { type: 'string', enum: ['make', 'rename', 'move', 'describe', 'join', 'remove'] },
      path: str('The folder, like /customers/ or /customers/shops/.'),
      description: str('One line about what the folder is for (make, describe).'),
      to: str('rename and move: the new path. join: the folder to join into.'),
    }, ['action', 'path']),
  T('memory_tidy',
    'Tidy one page. move_page: path and to (a new page path). archive_page: path (it leaves the normal search; nothing is deleted). set_in_prompt: path, prompt_slot ("farm" or "rules" to put a short version in every chat, "none" to take it out) and prompt_text. Never take a page out of "rules" unless the user has said so. Returns a change_id.',
    {
      action: { type: 'string', enum: ['move_page', 'archive_page', 'set_in_prompt'] },
      path: str('The page.'), to: str('move_page: the new page path.'),
      prompt_slot: str('set_in_prompt: "farm", "rules" or "none".'), prompt_text: str('set_in_prompt: the short version for the prompt.'),
    }, ['action', 'path']),
  T('memory_undo',
    'Reverse something saved, moved or changed in the notes. Give the change_id the tool returned. With no change_id, the most recent thing you changed that has not been undone is reversed. Use it when the user says "undo that".',
    { change_id: { type: 'integer', description: 'The change_id to reverse. Leave out for the latest one you made.' } }),
]

export const MEMORY_TOOL_NAMES = new Set(MEMORY_TOOLS.map((t) => t.function.name))

// ---- small helpers ----------------------------------------------------------------------------------------------------
class Bad extends Error {}                                        // a mistake in the arguments, in words for the model
const bad = (m) => { throw new Bad(m) }

/** A text argument: undefined when left out (or null), a trimmed-nothing string otherwise. Wrong types are refused. */
function text(a, key, { required = false, max = 30_000 } = {}) {
  const v = a[key]
  if (v === undefined || v === null) {
    if (required) bad(`${key} is needed.`)
    return undefined
  }
  if (typeof v !== 'string') bad(`${key} must be text.`)
  if (required && !v.trim()) bad(`${key} is needed.`)
  if (v.length > max) bad(`${key} is too long (${v.length} characters; the most is ${max}).`)
  return v
}

const done = (r, extra = {}) => ({ ok: true, summary: r.summary, change_id: r.changeId ?? null, ...extra })
const cut = (s, n) => (s.length > n ? s.slice(0, n) : s)

/** "none" (or an empty text) clears; otherwise the value as given; undefined when not mentioned. */
const clearable = (v) => (v === undefined ? undefined : (v === 'none' || v === '' ? null : v))

// ---- the tools ------------------------------------------------------------------------------------------------------------
const tools = {
  async memory_search(a, { db }) {
    const query = text(a, 'query', { required: true, max: 300 })
    if (a.archive !== undefined && a.archive !== null && typeof a.archive !== 'boolean') bad('archive must be true or false.')
    const archive = a.archive === true
    const rows = await store.searchPages(db, query, { archive, limit: 5 })
    const results = rows.slice(0, 5).map(({ path, title, summary, status }) => ({ path, title, summary, ...(archive ? { status } : {}) }))
    return {
      archive, results,
      ...(results.length ? { note: 'Open one with memory_read.' } : { note: archive ? 'Nothing found in the archive.' : 'Nothing found. If they are asking about the past, search again with archive set to true.' }),
    }
  },

  async memory_read(a, { db }) {
    const path = text(a, 'path', { required: true, max: 200 })
    // a trailing slash, or only one name (a page has to live in a folder), means a folder
    if (path.trim().endsWith('/') || path.split('/').filter(Boolean).length < 2) {
      const f = await store.listFolder(db, path)
      return { folder: f.path, description: f.description, folders: f.folders, pages: f.pages.map(({ path: p, title, summary }) => ({ path: p, title, summary })) }
    }
    const page = await store.readPage(db, path)
    if (!page) {
      // help the model find what it meant: a folder named without its slash, or a page with a nearby name
      const out = { error: `There is no page ${store.normalisePath(path, 'page')}.` }
      try {
        const asFolder = await store.listFolder(db, path)
        return { ...out, note: `${asFolder.path} is a folder. Paths ending in "/" open folders.`, folder: asFolder.path, pages: asFolder.pages.map(({ path: p, title, summary }) => ({ path: p, title, summary })) }
      } catch { /* not a folder either */ }
      const near = await store.searchPages(db, store.normalisePath(path, 'page').split('/').pop().replace(/-/g, ' '), { limit: 3 })
      return near.length ? { ...out, maybe_you_meant: near.map(({ path: p, title, summary }) => ({ path: p, title, summary })) } : out
    }
    const links = []
    for (const target of store.linksIn(page.content).slice(0, MAX_LINKS)) links.push({ link: target, path: await store.resolveLink(db, target) })
    const long = page.content.length > MAX_READ
    return {
      path: page.path, title: page.title, summary: page.summary, status: page.status,
      ...(page.check_on ? { check_on: page.check_on } : {}), ...(page.prompt_slot ? { in_prompt: page.prompt_slot } : {}),
      updated: new Date(page.updated_at).toISOString().slice(0, 10),
      content: long ? cut(page.content, MAX_READ) : page.content,
      ...(long ? { note: `Only the first ${MAX_READ} of ${page.content.length} characters are shown. The page is long: consider splitting it into two pages.` } : {}),
      links,
    }
  },

  async memory_save(a, { db }) {
    const path = text(a, 'path', { required: true, max: 200 })
    if (path.trim().endsWith('/')) bad('That is a folder path. A page has no slash at the end, like /customers/example-cafe.')
    const f = { path }
    for (const k of ['title', 'summary', 'content']) { const v = text(a, k); if (v !== undefined) f[k] = v }
    if (a.status !== undefined && a.status !== null) f.status = text(a, 'status')
    const slot = clearable(text(a, 'prompt_slot'))
    if (slot !== undefined) { f.prompt_slot = slot; if (slot === null) f.prompt_text = null }
    const ptext = clearable(text(a, 'prompt_text'))
    if (ptext !== undefined && slot !== null) f.prompt_text = ptext
    const check = clearable(text(a, 'check_on'))
    if (check !== undefined) f.check_on = check
    const fd = text(a, 'folder_description', { max: 500 })
    if (fd !== undefined) f.folder_description = fd
    const reason = text(a, 'reason', { max: 300 })

    const p = store.normalisePath(path, 'page')
    const old = await store.readPage(db, p, { count: false })
    if (!old) {
      if (!f.content?.trim()) bad('A new page needs content. Give the page\'s text in content.')
    }
    const r = await store.writePage(db, { ...f, path: p, actor: 'agent', reason })
    const out = done(r, { path: r.page.path, created: r.created })
    if (!r.changeId) out.note = 'Nothing needed changing: the page already says that.'
    if (r.created) {
      // a nudge, not a block: pages with a similar title may be the same subject
      const near = (await store.searchPages(db, r.page.title, { limit: 4 })).filter((x) => x.path !== r.page.path).slice(0, 3)
      if (near.length) out.similar_pages = near.map(({ path: sp, title, summary }) => ({ path: sp, title, summary }))
      if (near.length) out.note = 'If one of these pages covers the same subject, put the new text into it with memory_save and take this one out with memory_undo.'
    }
    return out
  },

  async set_reminder(a, { db, today }) {
    const action = text(a, 'action', { required: true, max: 20 })
    const id = () => {
      const n = typeof a.id === 'string' && /^\d+$/.test(a.id.trim()) ? Number(a.id) : a.id
      if (!Number.isInteger(n) || n < 1) bad('id must be the reminder\'s number, as shown beside it in your notes.')
      return n
    }
    const endsOn = text(a, 'ends_on', { max: 10 })
    if (action === 'add') {
      const r = await store.addReminder(db, { text: text(a, 'text', { required: true, max: 600 }), ends_on: endsOn, actor: 'agent' }, today)
      return done(r, { reminder: { id: r.reminder.id, text: r.reminder.text, ends_on: r.reminder.ends_on }, ...(r.defaulted ? { note: 'No end date was given, so it lasts 7 days. Say so, and ask if they want a different day.' } : {}) })
    }
    if (action === 'extend') {
      if (!endsOn) bad('ends_on is needed: the new last day.')
      const r = await store.extendReminder(db, { id: id(), ends_on: endsOn, actor: 'agent' })
      return done(r, { reminder: { id: r.reminder.id, text: r.reminder.text, ends_on: r.reminder.ends_on } })
    }
    if (action === 'end') return done(await store.endReminder(db, { id: id(), actor: 'agent' }))
    return bad('action must be add, extend or end.')
  },

  async memory_folder(a, { db }) {
    const action = text(a, 'action', { required: true, max: 20 })
    const path = text(a, 'path', { required: true, max: 200 })
    const description = text(a, 'description', { max: 500 })
    const to = text(a, 'to', { max: 200 })
    if (action === 'make') {
      const r = await store.makeFolder(db, { path, description: description ?? '', actor: 'agent' })
      return done(r, { path: r.folder.path })
    }
    if (action === 'describe') {
      if (description === undefined) bad('description is needed.')
      const r = await store.describeFolder(db, { path, description, actor: 'agent' })
      return done(r, { path: r.folder.path })
    }
    if (action === 'rename' || action === 'move') {
      if (!to) bad('to is needed: the new path.')
      // a bare name means the same place with a new name
      const dest = action === 'rename' && !to.includes('/') ? `${store.normalisePath(path, 'folder').replace(/[^/]+\/$/, '')}${to.trim()}/` : to
      const r = await store.moveFolder(db, { from: path, to: dest, actor: 'agent' })
      return done(r, { path: r.to, pages_moved: r.moved })
    }
    if (action === 'join') {
      if (!to) bad('to is needed: the folder to join into.')
      const r = await store.joinFolders(db, { from: path, into: to, actor: 'agent' })
      return done(r, { path: r.into, pages_moved: r.moved })
    }
    if (action === 'remove') return done(await store.removeFolder(db, { path, actor: 'agent' }))
    return bad('action must be make, rename, move, describe, join or remove.')
  },

  async memory_tidy(a, { db }) {
    const action = text(a, 'action', { required: true, max: 20 })
    const path = text(a, 'path', { required: true, max: 200 })
    if (path.trim().endsWith('/')) bad('That is a folder path. Use memory_folder for folders.')
    if (action === 'move_page') {
      const to = text(a, 'to', { required: true, max: 200 })
      const r = await store.movePage(db, { from: path, to, actor: 'agent' })
      return done(r, { path: r.page.path })
    }
    if (action === 'archive_page') {
      const r = await store.archivePage(db, { path, actor: 'agent' })
      return done(r, { path: r.page.path })
    }
    if (action === 'set_in_prompt') {
      const slot = clearable(text(a, 'prompt_slot', { required: true, max: 10 }))
      if (slot !== null && slot !== 'farm' && slot !== 'rules') bad('prompt_slot must be "farm", "rules" or "none".')
      const ptext = text(a, 'prompt_text', { max: 3500 })
      const p = store.normalisePath(path, 'page')
      if (!(await store.readPage(db, p, { count: false }))) bad(`There is no page ${p}. Save the page first.`)     // writePage would make it
      const r = await store.writePage(db, { path: p, prompt_slot: slot, ...(slot === null ? { prompt_text: null } : ptext !== undefined ? { prompt_text: ptext } : {}), actor: 'agent', reason: 'moved in or out of the prompt' })
      return done(r, { path: r.page.path, in_prompt: r.page.prompt_slot })
    }
    return bad('action must be move_page, archive_page or set_in_prompt.')
  },

  async memory_undo(a, { db }) {
    let id = a.change_id
    if (typeof id === 'string' && /^\d+$/.test(id.trim())) id = Number(id)
    if (id !== undefined && id !== null && (!Number.isInteger(id) || id < 1)) bad('change_id must be the number a memory tool gave back.')
    if (id === undefined || id === null) {
      const latest = (await store.recentChanges(db, { limit: 200 })).find((c) => c.actor === 'agent' && !c.undone_at)
      if (!latest) return { error: 'There is nothing of mine to undo.' }
      id = latest.id
    }
    const r = await store.undoChange(db, id, { actor: 'agent' })
    return { ok: true, summary: r.summary, undone_change_id: r.changeId }
  },
}

/** Runs one memory tool. Always resolves to a string for the model: the answer as JSON, or the reason it could not be done. */
export async function runMemoryTool(name, args, ctx) {
  const fn = tools[name]
  if (!fn) return JSON.stringify({ error: `There is no tool called ${name}.` })
  try {
    if (!ctx?.db) return JSON.stringify({ error: 'Memory is not available just now.' })
    const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    return JSON.stringify(await fn(a, ctx))
  } catch (e) {
    if (e instanceof Bad) return JSON.stringify({ error: e.message })
    if (e instanceof store.MemoryError) return JSON.stringify({ error: e.message, ...(e.code === 'similar_exists' && e.existing ? { existing: e.existing } : {}) })
    console.error(`agent memory: ${name} failed:`, e.message)
    return JSON.stringify({ error: 'Memory could not do that just now. Nothing was changed.' })
  }
}
