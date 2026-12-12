import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, mkUser, pool, setup, teardown } from './helpers.js'
import { userDb } from '../db.js'
import * as m from '../agent/memory/store.js'

// The assistant's memory store, against the real test database with row-level security on (each call runs as the farm's own login).
const TODAY = '2026-12-11'
let n = 0
const farm = async (name = 'mem') => { const u = await mkUser(`${name}${n++}`); return { u, db: userDb(u.id) } }
const refused = (code, re) => (e) => { assert.ok(e instanceof m.MemoryError, `expected a MemoryError, got ${e}`); assert.equal(e.code, code); if (re) assert.match(e.message, re); return true }

before(setup)
after(teardown)

test('paths: canonical form, rules and depth limit', () => {
  assert.equal(m.normalisePath('/Customers/Example Cafe'), '/customers/example-cafe')
  assert.equal(m.normalisePath('customers/shops/'), '/customers/shops/')
  assert.equal(m.normalisePath('/customers/example_cafe.md'), '/customers/example-cafe')
  assert.equal(m.normalisePath('/customers', 'folder'), '/customers/')
  assert.equal(m.normalisePath('/a/b/c/page'), '/a/b/c/page')                       // three folders deep is fine
  assert.throws(() => m.normalisePath('/a/b/c/d/page'), refused('too_deep'))          // four is not
  assert.throws(() => m.normalisePath('/a/b/c/d/'), refused('too_deep'))
  assert.throws(() => m.normalisePath('/customers/../etc'), /not allowed/)
  assert.throws(() => m.normalisePath('/cust%omers/x'), /not allowed/)
  assert.throws(() => m.normalisePath('/a/-bad'), /not allowed/)
  assert.throws(() => m.normalisePath(''), m.MemoryError)
  assert.throws(() => m.normalisePath('/'), m.MemoryError)
  assert.throws(() => m.normalisePath('/lonely'), /folder/)                           // a page needs a folder
  assert.throws(() => m.normalisePath(null), m.MemoryError)
})

test('a second login can never read, search, list, undo or export the first one\'s memory', async () => {
  const { db: a } = await farm('priv-a'), { db: b } = await farm('priv-b')
  await m.makeFolder(a, { path: '/secrets/', description: 'only A' })
  const w = await m.writePage(a, { path: '/secrets/vault-plan', title: 'Vault plan', summary: 'zanzibar', content: 'the zanzibar plan', prompt_slot: 'rules', check_on: '2026-12-01' })
  await m.writePage(a, { path: '/plans/zanzibar', title: 'Zanzibar plan', content: 'zanzibar' })
  const rem = await m.addReminder(a, { text: 'zanzibar reminder', ends_on: '2026-12-20' }, TODAY)

  assert.equal(await m.readPage(b, '/secrets/vault-plan'), null)
  assert.deepEqual(await m.readPages(b, ['/secrets/vault-plan']), [])
  assert.deepEqual(await m.searchPages(b, 'zanzibar'), [])
  assert.deepEqual(await m.findNamed(b, 'tell me about Vault plan and Zanzibar plan'), [])
  assert.deepEqual(await m.listIndex(b), [])
  await assert.rejects(m.listFolder(b, '/secrets/'), refused('not_found'))
  assert.deepEqual(await m.liveReminders(b, TODAY), [])
  assert.deepEqual(await m.listReminders(b, { today: TODAY, includeEnded: true }), [])
  const parts = await m.promptParts(b, TODAY)
  assert.deepEqual([parts.farm, parts.rules, parts.plans, parts.reminders, parts.index], [[], [], [], [], []])
  assert.deepEqual(await m.exportAll(b), [])
  assert.deepEqual(await m.recentChanges(b, {}), [])
  assert.deepEqual(await m.listVersions(b, '/secrets/vault-plan'), [])
  assert.deepEqual(await m.usageStats(b, {}), [])

  await assert.rejects(m.undoChange(b, w.changeId), refused('not_found'))
  await assert.rejects(m.undoChange(b, rem.changeId), refused('not_found'))
  await assert.rejects(m.archivePage(b, { path: '/secrets/vault-plan' }), refused('not_found'))
  await assert.rejects(m.deletePage(b, { path: '/secrets/vault-plan' }), refused('not_found'))
  await assert.rejects(m.endReminder(b, { id: rem.reminder.id }), refused('not_found'))
  await assert.rejects(m.extendReminder(b, { id: rem.reminder.id, ends_on: '2027-01-01' }), refused('not_found'))
  await assert.rejects(m.removeFolder(b, { path: '/secrets/' }), refused('not_found'))
  await assert.rejects(m.moveFolder(b, { from: '/secrets/', to: '/mine/' }), refused('not_found'))
  assert.ok(await m.readPage(a, '/secrets/vault-plan', { count: false }))              // all still there for A

  // the same path in two farms is two different pages
  await m.writePage(b, { path: '/secrets/vault-plan', title: 'B vault', content: 'b' })
  assert.equal((await m.readPage(a, '/secrets/vault-plan', { count: false })).title, 'Vault plan')
  assert.equal((await m.readPage(b, '/secrets/vault-plan', { count: false })).title, 'B vault')
  // and the database refuses it too, with no help from the store
  const u = (await farm('priv-c')).u
  assert.equal((await as(u).q('select * from agent_files')).length, 0)
  await assert.rejects(as(u).q("insert into agent_files (user_id, path, title) values ($1, '/x/y', 'planted')", [a.userId]), /row-level security/)
})

test('write: creates folder and page, keeps the old state, partial updates, no-op changes nothing', async () => {
  const { db } = await farm()
  const first = await m.writePage(db, {
    path: '/customers/example-cafe', title: 'Example Cafe', summary: 'Fussy about freshness', content: 'Cut last. See [[coriander]].', actor: 'agent', reason: 'chat' })
  assert.equal(first.created, true)
  assert.equal(first.summary, 'Saved Example Cafe in /customers/.')
  assert.ok(first.changeId)
  assert.equal(first.page.opened_count, 0)
  assert.deepEqual((await m.listIndex(db)).map((f) => [f.path, f.pages]), [['/customers/', 1]])
  assert.equal((await m.listVersions(db, '/customers/example-cafe')).length, 0)         // nothing old to keep yet

  const upd = await m.writePage(db, { path: '/customers/example-cafe', content: 'Cut last. Back door locked until 9.', actor: 'owner' })
  assert.equal(upd.created, false)
  assert.equal(upd.summary, 'Updated Example Cafe in /customers/.')
  assert.equal(upd.page.title, 'Example Cafe')                                           // untouched
  assert.equal(upd.page.summary, 'Fussy about freshness')
  assert.match(upd.page.content, /locked until 9/)
  const versions = await m.listVersions(db, '/customers/example-cafe')
  assert.equal(versions.length, 1)
  assert.match(versions[0].content, /See \[\[coriander\]\]/)
  assert.equal(versions[0].saved_by, 'owner')

  const same = await m.writePage(db, { path: '/customers/example-cafe', title: 'Example Cafe' })
  assert.equal(same.changeId, null)
  assert.equal((await m.listVersions(db, '/customers/example-cafe')).length, 1)

  // null clears optional fields; plans carry a check date
  const plan = await m.writePage(db, { path: '/plans/cut-packaging', title: 'Cut packaging', check_on: '2027-01-15', prompt_slot: 'farm', prompt_text: 'short' })
  assert.equal(plan.page.check_on, '2027-01-15')
  const cleared = await m.writePage(db, { path: '/plans/cut-packaging', check_on: null, prompt_slot: null, prompt_text: null })
  assert.equal(cleared.page.check_on, null)
  assert.equal(cleared.page.prompt_slot, null)
  await assert.rejects(m.writePage(db, { path: '/plans/x', prompt_slot: 'nope' }), refused('invalid'))
  await assert.rejects(m.writePage(db, { path: '/plans/x', status: 'weird' }), refused('invalid'))
  await assert.rejects(m.writePage(db, { path: '/plans/x', check_on: '2027-02-30' }), refused('invalid'))
  await assert.rejects(m.writePage(db, { path: '/plans/x', actor: 'stranger' }), refused('invalid'))
  // a page named only by its path gets a readable title
  assert.equal((await m.writePage(db, { path: '/lessons/leggy-coriander' })).page.title, 'Leggy coriander')
})

test('reading counts openings (and does not look like an edit); count:false does not', async () => {
  const { db } = await farm()
  const w = await m.writePage(db, { path: '/crops/coriander', title: 'Coriander', content: 'Slow to germinate.' })
  const quiet = await m.readPage(db, '/crops/coriander', { count: false })
  assert.equal(quiet.opened_count, 0)
  const one = await m.readPage(db, '/crops/coriander')
  assert.equal(one.opened_count, 1)
  assert.ok(one.last_opened_at)
  assert.equal(new Date(one.updated_at).getTime(), new Date(w.page.updated_at).getTime())
  await m.readPages(db, ['/crops/coriander', '/crops/nothing'])
  assert.equal((await m.readPage(db, '/crops/coriander', { count: false })).opened_count, 2)
  assert.equal(await m.readPage(db, '/crops/nothing'), null)
  assert.deepEqual((await m.readPages(db, ['/crops/nothing', '/crops/coriander'], { count: false })).map((p) => p.path), ['/crops/coriander'])
})

test('undo restores the old page, marks the change, and refuses twice', async () => {
  const { db } = await farm()
  const made = await m.writePage(db, { path: '/lessons/damp-off', title: 'Damp off', content: 'v1' })
  const edit = await m.writePage(db, { path: '/lessons/damp-off', content: 'v2', summary: 'two' })
  const undone = await m.undoChange(db, edit.changeId, { actor: 'owner' })
  assert.match(undone.summary, /^Undid: Updated Damp off/)
  const page = await m.readPage(db, '/lessons/damp-off', { count: false })
  assert.equal(page.content, 'v1')
  assert.equal(page.summary, '')
  assert.ok((await m.listVersions(db, '/lessons/damp-off')).some((v) => v.saved_by === 'undo' && v.content === 'v2'))
  await assert.rejects(m.undoChange(db, edit.changeId), refused('already_undone'))
  const [row] = (await m.recentChanges(db, {})).filter((c) => c.id === edit.changeId)
  assert.ok(row.undone_at)

  // undoing a creation takes the page (and the folder it made) away, keeping a version
  const first = await m.writePage(db, { path: '/markets/stroud', title: 'Stroud market' })
  await m.undoChange(db, first.changeId)
  assert.equal(await m.readPage(db, '/markets/stroud', { count: false }), null)
  assert.equal((await m.listIndex(db)).some((f) => f.path === '/markets/'), false)
  assert.ok((await m.listVersions(db, '/markets/stroud')).some((v) => v.saved_by === 'undo'))
  void made
})

test('undo is refused when the page changed since, and delete/archive/move undo cleanly', async () => {
  const { db } = await farm()
  const a = await m.writePage(db, { path: '/lessons/mould', title: 'Mould', content: 'one' })
  const b = await m.writePage(db, { path: '/lessons/mould', content: 'two' })
  await m.writePage(db, { path: '/lessons/mould', content: 'three' })
  await assert.rejects(m.undoChange(db, b.changeId), refused('changed_since'))
  await assert.rejects(m.undoChange(db, a.changeId), refused('changed_since'))
  assert.equal((await m.readPage(db, '/lessons/mould', { count: false })).content, 'three')    // nothing was lost
  assert.equal((await m.recentChanges(db, {})).filter((c) => c.undone_at).length, 0)

  const arch = await m.archivePage(db, { path: '/lessons/mould', actor: 'tidy' })
  assert.equal(arch.page.status, 'archived')
  await m.undoChange(db, arch.changeId)
  assert.equal((await m.readPage(db, '/lessons/mould', { count: false })).status, 'live')

  const mv = await m.movePage(db, { from: '/lessons/mould', to: '/farm/notes/mould' })
  assert.equal(mv.page.path, '/farm/notes/mould')
  assert.equal(await m.readPage(db, '/lessons/mould', { count: false }), null)
  await m.undoChange(db, mv.changeId)
  assert.equal((await m.readPage(db, '/lessons/mould', { count: false })).content, 'three')
  assert.equal(await m.readPage(db, '/farm/notes/mould', { count: false }), null)

  const del = await m.deletePage(db, { path: '/lessons/mould', actor: 'owner' })
  assert.equal(await m.readPage(db, '/lessons/mould', { count: false }), null)
  assert.equal((await m.listVersions(db, '/lessons/mould')).length > 0, true)                // history outlives the page
  await m.undoChange(db, del.changeId)
  assert.equal((await m.readPage(db, '/lessons/mould', { count: false })).content, 'three')
  // a page put in its place meanwhile blocks undoing the delete
  const del2 = await m.deletePage(db, { path: '/lessons/mould' })
  await m.writePage(db, { path: '/lessons/mould', title: 'New mould' })
  await assert.rejects(m.undoChange(db, del2.changeId), refused('changed_since'))
})

test('restoreVersion puts an old state back and can itself be undone', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/crops/basil', title: 'Basil', content: 'first' })
  await m.writePage(db, { path: '/crops/basil', content: 'second' })
  await m.writePage(db, { path: '/crops/basil', content: 'third' })
  const versions = await m.listVersions(db, '/crops/basil')
  assert.equal(versions.length, 2)
  const first = versions.find((v) => v.content === 'first')
  const r = await m.restoreVersion(db, { path: '/crops/basil', versionId: first.id, actor: 'owner' })
  assert.equal(r.page.content, 'first')
  assert.equal((await m.listVersions(db, '/crops/basil')).length, 3)                          // 'third' kept too
  await m.undoChange(db, r.changeId)
  assert.equal((await m.readPage(db, '/crops/basil', { count: false })).content, 'third')
  await assert.rejects(m.restoreVersion(db, { path: '/crops/basil', versionId: 999999999 }), refused('not_found'))
  await m.writePage(db, { path: '/crops/dill', title: 'Dill', content: 'x' })
  await m.writePage(db, { path: '/crops/dill', content: 'y' })
  const dillV = (await m.listVersions(db, '/crops/dill'))[0]
  await assert.rejects(m.restoreVersion(db, { path: '/crops/basil', versionId: dillV.id }), refused('invalid'))
})

test('folders: similar names are refused unless forced; non-empty folders are not removed', async () => {
  const { db } = await farm()
  await m.makeFolder(db, { path: '/shops/', description: 'Shops we sell to' })
  await m.makeFolder(db, { path: '/crops/', description: 'One page per crop' })
  for (const [p, existing] of [['/farm-shops/', '/shops/'], ['/shop/', '/shops/'], ['/crop/', '/crops/'], ['/Shops/Pop-Up/', null]]) {
    if (!existing) continue
    await assert.rejects(m.makeFolder(db, { path: p }), (e) => { refused('similar_exists')(e); assert.equal(e.existing, existing); assert.match(e.message, new RegExp(existing)); return true })
  }
  // a page written into a look-alike folder is refused the same way
  await assert.rejects(m.writePage(db, { path: '/crop/lettuce', title: 'Lettuce' }), refused('similar_exists'))
  assert.equal(await m.readPage(db, '/crop/lettuce', { count: false }), null)
  const forced = await m.makeFolder(db, { path: '/farm-shops/', description: 'on purpose', force: true })
  assert.equal(forced.created, true)
  // unlike names, and the same name inside another folder, are fine
  await m.makeFolder(db, { path: '/markets/' })
  await m.makeFolder(db, { path: '/shops/markets/' })
  // making one that is already there changes nothing
  const again = await m.makeFolder(db, { path: '/markets/' })
  assert.equal(again.created, false)
  assert.equal(again.changeId, null)

  await m.writePage(db, { path: '/shops/shop-one', title: 'Shop one' })
  await assert.rejects(m.removeFolder(db, { path: '/shops/' }), refused('not_empty'))
  await assert.rejects(m.removeFolder(db, { path: '/markets/' }).then(() => m.removeFolder(db, { path: '/markets/' })), refused('not_found'))
  const rm = await m.removeFolder(db, { path: '/farm-shops/' })
  assert.match(rm.summary, /Removed the empty folder \/farm-shops\//)
  await m.undoChange(db, rm.changeId)
  assert.equal((await m.listFolder(db, '/farm-shops/')).description, 'on purpose')
})

test('listIndex shows top-level folders only; listFolder shows direct pages and folders with summaries', async () => {
  const { db } = await farm()
  await m.makeFolder(db, { path: '/customers/', description: 'One page per customer' })
  await m.makeFolder(db, { path: '/customers/shops/', description: 'Shops' })
  await m.writePage(db, { path: '/customers/example-cafe', title: 'Example Cafe', summary: 'Cafe' })
  await m.writePage(db, { path: '/customers/shops/corner-shop', title: 'Corner Shop', summary: 'Shop' })
  const old = await m.writePage(db, { path: '/customers/old-one', title: 'Old one' })
  await m.archivePage(db, { path: old.page.path })
  const index = await m.listIndex(db)
  assert.deepEqual(index, [{ path: '/customers/', description: 'One page per customer', pages: 2 }])      // nested counted, archived not
  const top = await m.listFolder(db, '/customers')
  assert.equal(top.path, '/customers/')
  assert.equal(top.description, 'One page per customer')
  assert.deepEqual(top.folders, [{ path: '/customers/shops/', description: 'Shops' }])
  assert.deepEqual(top.pages.map((p) => [p.path, p.title, p.summary, p.status]), [['/customers/example-cafe', 'Example Cafe', 'Cafe', 'live']])
  assert.equal((await m.listFolder(db, '/customers/', { all: true })).pages.length, 2)
  assert.deepEqual((await m.listFolder(db, '/customers/shops/')).pages.map((p) => p.path), ['/customers/shops/corner-shop'])
  await assert.rejects(m.listFolder(db, '/nothing/'), refused('not_found'))
  const d = await m.describeFolder(db, { path: '/customers/', description: 'Every customer, one page each', actor: 'owner' })
  assert.equal((await m.listFolder(db, '/customers/')).description, 'Every customer, one page each')
  await m.undoChange(db, d.changeId)
  assert.equal((await m.listFolder(db, '/customers/')).description, 'One page per customer')
})

test('moving a folder carries its pages and sub-folders; joining folders moves the pages in', async () => {
  const { db } = await farm()
  await m.makeFolder(db, { path: '/customers/', description: 'c' })
  await m.makeFolder(db, { path: '/customers/shops/', description: 'shops' })
  await m.writePage(db, { path: '/customers/example-cafe', title: 'Example Cafe' })
  await m.writePage(db, { path: '/customers/shops/corner-shop', title: 'Corner Shop' })

  const mv = await m.moveFolder(db, { from: '/customers/', to: '/clients/' })
  assert.equal(mv.moved, 2)
  assert.match(mv.summary, /Renamed the folder \/customers\/ to \/clients\//)
  assert.ok(await m.readPage(db, '/clients/example-cafe', { count: false }))
  assert.ok(await m.readPage(db, '/clients/shops/corner-shop', { count: false }))
  assert.equal(await m.readPage(db, '/customers/example-cafe', { count: false }), null)
  assert.equal((await m.listFolder(db, '/clients/')).folders[0].description, 'shops')
  assert.ok((await m.listVersions(db, '/clients/example-cafe')).some((v) => v.path === '/customers/example-cafe'))     // the old place is remembered

  await m.undoChange(db, mv.changeId)
  assert.ok(await m.readPage(db, '/customers/shops/corner-shop', { count: false }))
  assert.deepEqual((await m.listIndex(db)).map((f) => f.path), ['/customers/'])

  await assert.rejects(m.moveFolder(db, { from: '/customers/', to: '/customers/inside/' }), /inside itself/)
  await assert.rejects(m.moveFolder(db, { from: '/customers/', to: '/customers/' }), m.MemoryError)
  await m.makeFolder(db, { path: '/a/' }); await m.makeFolder(db, { path: '/a/b/' }); await m.makeFolder(db, { path: '/a/b/c/' })
  await assert.rejects(m.moveFolder(db, { from: '/a/', to: '/x/y/' }), refused('too_deep'))
  await assert.rejects(m.moveFolder(db, { from: '/a/', to: '/customers/' }), refused('exists'))

  // join
  await m.makeFolder(db, { path: '/people/' })
  await m.writePage(db, { path: '/people/sam', title: 'Sam' })
  await m.writePage(db, { path: '/staff/ana', title: 'Ana', force: true })
  await m.writePage(db, { path: '/staff/rota/week-one', title: 'Week one' })
  await assert.rejects(m.joinFolders(db, { from: '/people/', into: '/people/x/' }), m.MemoryError)
  const join = await m.joinFolders(db, { from: '/staff/', into: '/people/' })
  assert.equal(join.moved, 2)
  assert.deepEqual((await m.listFolder(db, '/people/')).pages.map((p) => p.path), ['/people/ana', '/people/sam'])
  assert.ok(await m.readPage(db, '/people/rota/week-one', { count: false }))
  await assert.rejects(m.listFolder(db, '/staff/'), refused('not_found'))
  await m.undoChange(db, join.changeId)
  assert.ok(await m.readPage(db, '/staff/rota/week-one', { count: false }))
  assert.equal(await m.readPage(db, '/people/ana', { count: false }), null)
  assert.equal(await m.readPage(db, '/people/rota/week-one', { count: false }), null)
  assert.ok(await m.listFolder(db, '/staff/'))

  // a page that would land on one already there stops the join, and nothing moves
  await m.writePage(db, { path: '/people/ana', title: 'Other Ana' })
  await assert.rejects(m.joinFolders(db, { from: '/staff/', into: '/people/' }), refused('exists', /\/people\/ana/))
  assert.ok(await m.readPage(db, '/staff/ana', { count: false }))
})

test('movePage and undo of a folder move after something changed', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/crops/kale', title: 'Kale' })
  const mv = await m.moveFolder(db, { from: '/crops/', to: '/plants/' })
  await m.writePage(db, { path: '/plants/new-page', title: 'New' })
  await m.movePage(db, { from: '/plants/kale', to: '/plants/curly-kale', actor: 'owner' })
  await assert.rejects(m.undoChange(db, mv.changeId), refused('changed_since'))
  assert.ok(await m.readPage(db, '/plants/curly-kale', { count: false }))
  await assert.rejects(m.movePage(db, { from: '/plants/nothing', to: '/plants/x' }), refused('not_found'))
  await assert.rejects(m.movePage(db, { from: '/plants/curly-kale', to: '/plants/new-page' }), refused('exists'))
})

test('search: ranks, tolerates a misspelling, excludes archived, never more than 5', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/customers/example-cafe', title: 'Example Cafe', summary: 'Fussy about freshness', content: 'The cafe wants coriander cut the same morning.' })
  await m.writePage(db, { path: '/crops/coriander', title: 'Coriander', summary: 'Slow, leggy in summer', content: 'Coriander germinates slowly. Soak the seed.' })
  await m.writePage(db, { path: '/lessons/leggy-trays', title: 'Leggy trays', summary: 'Too warm', content: 'Leggy trays happen when it is warm. Coriander is the worst.' })
  await m.writePage(db, { path: '/lessons/old-coriander-idea', title: 'Old coriander idea', content: 'coriander coriander' })
  await m.archivePage(db, { path: '/lessons/old-coriander-idea' })

  const hits = await m.searchPages(db, 'coriander')
  assert.equal(hits[0].path, '/crops/coriander')                         // title beats a mention in the body
  assert.ok(hits.some((h) => h.path === '/customers/example-cafe'))
  assert.ok(!hits.some((h) => h.status !== 'live' || h.path === '/lessons/old-coriander-idea'))
  assert.deepEqual(Object.keys(hits[0]).sort(), ['path', 'rank', 'status', 'summary', 'title'])
  assert.equal(typeof hits[0].rank, 'number')
  assert.ok(hits.every((h, i) => i === 0 || hits[i - 1].rank >= h.rank))

  assert.equal((await m.searchPages(db, 'Exmaple Cafe'))[0]?.path, '/customers/example-cafe')       // misspelt name
  assert.equal((await m.searchPages(db, 'corriander'))[0]?.path, '/crops/coriander')
  assert.equal((await m.searchPages(db, 'lets talk about Exmaple Cafe please'))[0]?.path, '/customers/example-cafe')
  assert.equal((await m.searchPages(db, 'what did we say about leggy coriander?'))[0].path.startsWith('/'), true)   // a question still finds something
  assert.deepEqual(await m.searchPages(db, 'xylophone'), [])
  assert.deepEqual(await m.searchPages(db, '   '), [])

  assert.deepEqual((await m.searchPages(db, 'coriander', { archive: true })).map((h) => h.path), ['/lessons/old-coriander-idea'])
  assert.equal((await m.searchPages(db, 'coriander', { limit: 1 })).length, 1)

  for (let i = 0; i < 8; i++) await m.writePage(db, { path: `/lessons/basil-${i}`, title: `Basil lesson ${i}`, content: 'basil' })
  assert.equal((await m.searchPages(db, 'basil', { limit: 50 })).length, 5)
  assert.equal((await m.searchPages(db, 'basil')).length, 5)
  // search does not count as opening
  assert.equal((await m.readPage(db, '/crops/coriander', { count: false })).opened_count, 0)
  // characters that mean something to a database query are only text here
  assert.deepEqual(await m.searchPages(db, "100% & (' | !"), [])
})

test('findNamed: whole-word titles in a message, customers/crops/plans first, at most 3, cheap', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/customers/example-cafe', title: 'Example Cafe' })
  await m.writePage(db, { path: '/crops/coriander', title: 'Coriander' })
  await m.writePage(db, { path: '/plans/cut-packaging', title: 'Cut packaging' })
  await m.writePage(db, { path: '/lessons/rain', title: 'Rain' })
  await m.writePage(db, { path: '/farm/cafe-notes', title: 'Cafe notes' })
  await m.writePage(db, { path: '/people/sam', title: 'Sam' })
  await m.writePage(db, { path: '/crops/pak-choi', title: 'Pak (choi)' })
  await m.writePage(db, { path: '/farm/rules-page', title: 'House rules', prompt_slot: 'rules' })

  const paths = async (t) => (await m.findNamed(db, t)).map((p) => p.path)
  assert.deepEqual(await paths('Does example cafe want more CORIANDER?'), ['/customers/example-cafe', '/crops/coriander'])
  assert.deepEqual(await paths('how is the cut packaging plan going'), ['/plans/cut-packaging'])
  assert.deepEqual(await paths('Corianders and Examples'), [])                       // whole words only
  assert.deepEqual(await paths('my example-cafe order'), ['/customers/example-cafe'])  // by slug, hyphen or space
  assert.deepEqual(await paths('anything about the house rules?'), [])               // always in the prompt already: not opened again
  assert.deepEqual(await paths('Pak (choi) is ready'), ['/crops/pak-choi'])           // punctuation in a title is only text
  assert.deepEqual(await paths(''), [])
  const many = await paths('example cafe, coriander, cut packaging, rain, sam')
  assert.equal(many.length, 3)
  assert.deepEqual(many.slice(0, 3).every((p) => /^\/(customers|crops|plans)\//.test(p)), true)
  await m.archivePage(db, { path: '/crops/coriander' })
  assert.deepEqual(await paths('coriander'), [])
  const found = (await m.findNamed(db, 'example cafe'))[0]
  assert.deepEqual(Object.keys(found).sort(), ['path', 'status', 'summary', 'title'])
})

test('links: linksIn and resolveLink', async () => {
  const { db } = await farm()
  assert.deepEqual(m.linksIn('See [[coriander]] and [[Example Cafe|the cafe]], again [[coriander]] and [[ ]] [x]'), ['coriander', 'Example Cafe'])
  assert.deepEqual(m.linksIn(''), [])
  assert.deepEqual(m.linksIn(null), [])
  await m.writePage(db, { path: '/crops/coriander', title: 'Coriander' })
  await m.writePage(db, { path: '/customers/example-cafe', title: 'The Example Cafe' })
  assert.equal(await m.resolveLink(db, 'coriander'), '/crops/coriander')
  assert.equal(await m.resolveLink(db, 'Coriander'), '/crops/coriander')
  assert.equal(await m.resolveLink(db, 'example-cafe'), '/customers/example-cafe')
  assert.equal(await m.resolveLink(db, 'the example cafe'), '/customers/example-cafe')
  assert.equal(await m.resolveLink(db, '/crops/coriander'), '/crops/coriander')
  assert.equal(await m.resolveLink(db, 'nothing-here'), null)
  assert.equal(await m.resolveLink(db, ''), null)
})

test('reminders: only inside their dates, 7-day default, extend, end early, undo', async () => {
  const { db } = await farm()
  const def = await m.addReminder(db, { text: 'Ring the council about the stall', actor: 'agent' }, TODAY)
  assert.equal(def.defaulted, true)
  assert.equal(def.reminder.starts_on, TODAY)
  assert.equal(def.reminder.ends_on, '2026-12-18')
  assert.match(def.summary, /7 days/)
  const until = await m.addReminder(db, { text: 'Close early Friday', ends_on: '2026-12-13', actor: 'agent' }, TODAY)
  assert.equal(until.defaulted, false)
  const later = await m.addReminder(db, { text: 'Order seed in January', starts_on: '2027-01-02', ends_on: '2027-01-09', actor: 'owner' }, TODAY)

  const texts = async (day) => (await m.liveReminders(db, day)).map((r) => r.text)
  assert.deepEqual(await texts(TODAY), ['Close early Friday', 'Ring the council about the stall'])
  assert.deepEqual(await texts('2026-12-13'), ['Close early Friday', 'Ring the council about the stall'])      // last day counts
  assert.deepEqual(await texts('2026-12-14'), ['Ring the council about the stall'])
  assert.deepEqual(await texts('2026-12-19'), [])
  assert.deepEqual(await texts('2027-01-02'), ['Order seed in January'])
  assert.deepEqual(await texts('2026-12-10'), [])                                                             // before it started
  assert.deepEqual(Object.keys((await m.liveReminders(db, TODAY))[0]).sort(), ['ends_on', 'id', 'starts_on', 'text'])

  assert.deepEqual((await m.promptParts(db, '2026-12-14')).reminders.map((r) => r.text), ['Ring the council about the stall'])

  const ext = await m.extendReminder(db, { id: until.reminder.id, ends_on: '2026-12-20', actor: 'agent' })
  assert.equal(ext.reminder.ends_on, '2026-12-20')
  assert.ok((await texts('2026-12-15')).includes('Close early Friday'))
  await assert.rejects(m.extendReminder(db, { id: until.reminder.id, ends_on: '2026-12-01' }), m.MemoryError)       // before it started

  const end = await m.endReminder(db, { id: def.reminder.id, actor: 'owner' })
  assert.equal(end.reminder.ended_early, true)
  assert.ok(!(await texts(TODAY)).includes('Ring the council about the stall'))
  assert.equal((await m.endReminder(db, { id: def.reminder.id })).changeId, null)
  await m.undoChange(db, end.changeId)
  assert.ok((await texts(TODAY)).includes('Ring the council about the stall'))
  await m.undoChange(db, ext.changeId)
  assert.ok(!(await texts('2026-12-15')).includes('Close early Friday'))
  await m.undoChange(db, later.changeId)
  assert.equal((await m.listReminders(db, { today: TODAY })).some((r) => r.text === 'Order seed in January'), false)

  await m.endReminder(db, { id: until.reminder.id })
  const open = await m.listReminders(db, { today: TODAY })
  assert.deepEqual(open.map((r) => [r.text, r.state]), [['Ring the council about the stall', 'live']])
  const everything = await m.listReminders(db, { today: '2026-12-30', includeEnded: true })
  assert.deepEqual(everything.map((r) => r.state), ['ended', 'ended'])
  await assert.rejects(m.addReminder(db, { text: '' }, TODAY), m.MemoryError)
  await assert.rejects(m.addReminder(db, { text: 'x', ends_on: '2026-12-01' }, TODAY), /before it starts/)
  await assert.rejects(m.addReminder(db, { text: 'x' }, 'today'), m.MemoryError)
  await assert.rejects(m.addReminder(db, { text: 'password: hunter2' }, TODAY), refused('sensitive'))
})

test('promptParts: shape, order and what is left out', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/farm/the-farm', title: 'The farm', content: 'A long story of the farm.', prompt_slot: 'farm', prompt_text: 'Small farm.' })
  await m.writePage(db, { path: '/farm/rules', title: 'Rules', content: 'Never promise coriander.', prompt_slot: 'rules' })
  await m.writePage(db, { path: '/farm/archived-rule', title: 'Old rule', content: 'x', prompt_slot: 'rules', status: 'archived' })
  await m.writePage(db, { path: '/plans/packaging', title: 'Cut packaging', summary: 'Under 25p a box', check_on: '2026-12-10' })
  await m.writePage(db, { path: '/plans/new-shop', title: 'New shop', summary: 'Find one', check_on: '2027-02-01' })
  await m.writePage(db, { path: '/plans/no-date', title: 'Someday', summary: 'Maybe' })
  await m.writePage(db, { path: '/plans/finished', title: 'Done plan', status: 'done' })
  await m.writePage(db, { path: '/customers/example-cafe', title: 'Example Cafe' })
  await m.addReminder(db, { text: 'Water the trays', ends_on: '2026-12-12' }, TODAY)

  const p = await m.promptParts(db, TODAY)
  assert.deepEqual(Object.keys(p).sort(), ['farm', 'index', 'plans', 'reminders', 'rules'])
  assert.deepEqual(p.farm, [{ path: '/farm/the-farm', title: 'The farm', text: 'Small farm.' }])           // the short version
  assert.deepEqual(p.rules, [{ path: '/farm/rules', title: 'Rules', text: 'Never promise coriander.' }])    // falls back to content
  assert.deepEqual(p.plans.map((x) => [x.path, x.due]), [['/plans/packaging', true], ['/plans/new-shop', false], ['/plans/no-date', false]])
  assert.deepEqual(Object.keys(p.plans[0]).sort(), ['check_on', 'due', 'path', 'summary', 'title'])
  assert.equal(p.plans[0].check_on, '2026-12-10')
  assert.deepEqual(p.reminders.map((r) => r.text), ['Water the trays'])
  assert.deepEqual(p.index.map((f) => f.path), ['/customers/', '/farm/', '/plans/'])
  assert.equal(p.index.find((f) => f.path === '/plans/').pages, 3)
  await assert.rejects(m.promptParts(db), m.MemoryError)
  assert.deepEqual((await m.promptParts(db, '2026-12-13')).reminders, [])
})

test('refuses passwords, card numbers and pages that are too big', async () => {
  const { db } = await farm()
  for (const bad of ['Wifi password: hunter2', 'the PIN = 4821', '- Passcode: abc', 'Card 4242 4242 4242 4242', 'card 4242424242424242', 'amex 3782 822463 10005', 'password is swordfish']) {
    await assert.rejects(m.writePage(db, { path: '/farm/notes', title: 'Notes', content: `fine\n${bad}\nfine` }), refused('sensitive'), bad)
  }
  await assert.rejects(m.writePage(db, { path: '/farm/notes', title: 'Notes', summary: 'password: x' }), refused('sensitive'))
  await assert.rejects(m.writePage(db, { path: '/farm/notes', title: 'Notes', prompt_text: '4242424242424242' }), refused('sensitive'))
  await assert.rejects(m.makeFolder(db, { path: '/pw/', description: 'password: x' }), refused('sensitive'))
  // ordinary numbers, phone numbers, dates and the word password in a sentence are fine
  await m.writePage(db, { path: '/farm/notes', title: 'Notes', content: 'Ring 07700 900123 on 2026-12-11 2026-12-18. Invoice 20261211. Reset the password page with the supplier.' })

  await assert.rejects(m.writePage(db, { path: '/farm/big', title: 'Big', content: 'x'.repeat(20001) }), refused('too_big'))
  await assert.rejects(m.writePage(db, { path: '/farm/big', title: 'Big', summary: 'x'.repeat(201) }), refused('too_big'))
  await assert.rejects(m.writePage(db, { path: '/farm/big', title: 'x'.repeat(121) }), refused('too_big'))
  await assert.rejects(m.writePage(db, { path: '/farm/big', title: 'Big', prompt_slot: 'farm', prompt_text: 'x'.repeat(3001) }), refused('too_big'))
  await assert.rejects(m.makeFolder(db, { path: '/big/', description: 'x'.repeat(201) }), refused('too_big'))
  await assert.rejects(m.addReminder(db, { text: 'x'.repeat(501) }, TODAY), refused('too_big'))
  const edge = await m.writePage(db, { path: '/farm/edge', title: 'x'.repeat(120), summary: 'y'.repeat(200), content: 'z'.repeat(20000) })
  assert.equal(edge.page.content.length, 20000)
  assert.equal(await m.readPage(db, '/farm/big', { count: false }), null)
})

test('exportAll: one markdown file per page with a frontmatter block', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/customers/example-cafe', title: 'Example "Cafe"', summary: 'Fussy: yes', content: 'Body text.\nSecond line.', check_on: '2027-01-15', prompt_slot: 'farm' })
  await m.writePage(db, { path: '/crops/coriander', title: 'Coriander' })
  await m.archivePage(db, { path: '/crops/coriander' })
  const files = await m.exportAll(db)
  assert.deepEqual(files.map((f) => f.path), ['crops/coriander.md', 'customers/example-cafe.md'])         // archived pages are exported too
  assert.deepEqual(Object.keys(files[0]).sort(), ['markdown', 'path'])
  const md = files[1].markdown
  assert.match(md, /^---\ntitle: "Example \\"Cafe\\""\nsummary: "Fussy: yes"\nstatus: live\nprompt_slot: farm\ncheck_on: 2027-01-15\nupdated: \d{4}-\d{2}-\d{2}\n---\nBody text\.\nSecond line\.\n$/)
  assert.match(files[0].markdown, /status: archived/)
})

test('usageStats and recentChanges', async () => {
  const { db } = await farm()
  await m.writePage(db, { path: '/crops/kale', title: 'Kale', content: 'k' })
  await m.writePage(db, { path: '/farm/rules', title: 'Rules', content: 'r', prompt_slot: 'rules' })
  await m.writePage(db, { path: '/crops/dill', title: 'Dill', content: 'd' })
  for (let i = 0; i < 3; i++) await m.readPage(db, '/crops/kale')
  await m.readPage(db, '/farm/rules')
  const stats = await m.usageStats(db, { sinceDays: 30 })
  assert.deepEqual(stats.map((s) => [s.path, s.opened_count, s.in_prompt]), [['/crops/kale', 3, false], ['/farm/rules', 1, true], ['/crops/dill', 0, false]])
  assert.equal(stats[0].opened_recently, true)
  assert.equal(stats[2].opened_recently, false)
  assert.equal(stats[1].prompt_slot, 'rules')
  const far = await m.usageStats(db, { sinceDays: 30, today: '2030-01-01' })
  assert.equal(far[0].opened_recently, false)
  assert.ok(far[0].idle_days > 30)

  const log = await m.recentChanges(db, { limit: 2 })
  assert.equal(log.length, 2)
  assert.equal(log[0].summary, 'Saved Dill in /crops/.')
  assert.deepEqual(Object.keys(log[0]).sort(), ['actor', 'at', 'id', 'kind', 'summary', 'undone_at'])
  const full = await m.recentChanges(db, { limit: 1, full: true })
  assert.equal(full[0].after.page.path, '/crops/dill')
  assert.equal((await m.recentChanges(db, { limit: 1000 })).length <= 200, true)
})

test('the ledger covers folders and reminders too, and every database refusal is a plain message', async () => {
  const { db, u } = await farm()
  await m.makeFolder(db, { path: '/markets/', description: 'Where we sell' })
  await m.addReminder(db, { text: 'Hello' }, TODAY)
  const kinds = (await m.recentChanges(db, {})).map((c) => c.kind)
  assert.deepEqual(kinds, ['reminder_add', 'folder_make'])
  const made = (await m.recentChanges(db, {}))[1]
  await m.writePage(db, { path: '/markets/stroud', title: 'Stroud' })
  await assert.rejects(m.undoChange(db, made.id), refused('changed_since'))                  // folder no longer empty
  await assert.rejects(m.undoChange(db, 123456789), refused('not_found'))
  await assert.rejects(m.undoChange(db, 'abc'), (e) => e?.code === '22P02' || e instanceof m.MemoryError)
  // the table check rejects a path with the wrong shape even if the store were bypassed
  await assert.rejects(pool.query("insert into agent_files (user_id, path, title) values ($1, '/Bad Path/x', 't')", [u.id]), /agent_files_path_check/)
  await assert.rejects(pool.query("insert into agent_folders (user_id, path) values ($1, '/a/b/c/d/')", [u.id]), /agent_folders_path_check/)
  // search by trigram needs only the title index
  const { rows } = await pool.query("select indexname from pg_indexes where tablename = 'agent_files'")
  assert.ok(rows.some((r) => r.indexname === 'agent_files_tsv_idx'))
  assert.ok(rows.some((r) => r.indexname === 'agent_files_title_trgm_idx'))
})

test('deleting the user erases their memory', async () => {
  const { db, u } = await farm()
  await m.writePage(db, { path: '/farm/x', title: 'X' })
  await m.writePage(db, { path: '/farm/x', content: 'two' })
  await m.addReminder(db, { text: 'r' }, TODAY)
  await pool.query('delete from users where id = $1', [u.id])
  for (const t of ['agent_folders', 'agent_files', 'agent_file_versions', 'agent_reminders', 'agent_memory_changes']) {
    assert.equal((await pool.query(`select count(*)::int n from ${t} where user_id = $1`, [u.id])).rows[0].n, 0, t)
  }
})
