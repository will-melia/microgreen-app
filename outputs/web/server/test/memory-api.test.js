import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import express from 'express'
import { mkUser, setup, teardown } from './helpers.js'
import { errorHandler } from '../auth/middleware.js'
import { todayIso } from '../dates.js'
import { router } from '../agent/memory/routes.js'
import { crc32, makeZip, zipName } from '../agent/memory/zip.js'

// The Memory page's API. The router is mounted here on a small app of its own, the way createApp mounts it
// (app.use('/api', router), with the same 20kb-or-larger JSON parser and error handler), so this works before and after app.js registers it.
let server, base
before(async () => {
  await setup()
  const app = express()
  app.use(express.json({ limit: '200kb' }))
  app.use('/api', router)
  app.use(errorHandler)
  server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => { server?.close(); await teardown() })

const call = (u, method, path, body) => fetch(`${base}/api/agent/memory${path}`, {
  method, headers: { 'content-type': 'application/json', ...(u ? { authorization: `Bearer ${u.token}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, ...(await r.json()) }))
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
const refused = (r, status, re) => { assert.equal(r.status, status, JSON.stringify(r)); assert.equal(r.ok, false); if (re) assert.match(r.error, re); return r }
const save = (u, path, rest = {}) => call(u, 'PUT', '/page', { path, ...rest })
const enc = encodeURIComponent
let n = 0
const farm = (name = 'mem') => mkUser(`${name}${n++}`)

// ---- a small zip reader, so the download is checked as a real zip: every file's name, size and checksum
function readZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(end >= 0, 'no end-of-zip record')
  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  const files = {}
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50)
    const crc = buf.readUInt32LE(at + 16), size = buf.readUInt32LE(at + 24), nameLen = buf.readUInt16LE(at + 28)
    const extraLen = buf.readUInt16LE(at + 30), noteLen = buf.readUInt16LE(at + 32), local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8')
    assert.equal(buf.readUInt32LE(local), 0x04034b50)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    assert.equal(crc32(data), crc, `checksum of ${name}`)
    files[name] = data.toString('utf8')
    at += 46 + nameLen + extraLen + noteLen
  }
  return files
}

// ---------------------------------------------------------------------------------------------------------------------

test('zip writer: starts with PK, keeps names and text exactly, checksums are right, bad names are tidied', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)                       // the standard check value for CRC-32
  assert.equal(zipName('../../etc/passwd'), 'etc/passwd')
  assert.equal(zipName('/a//b\\c.md'), 'a/b/c.md')
  const buf = makeZip([
    { name: 'customers/example-cafe.md', data: 'Café: ünïcode ✓\n' },
    { name: 'empty.md', data: '' },
    { name: 'bytes.bin', data: Buffer.from([0, 1, 2, 255]) },
  ])
  assert.equal(buf.subarray(0, 2).toString(), 'PK')
  const files = readZip(buf)
  assert.deepEqual(Object.keys(files), ['customers/example-cafe.md', 'empty.md', 'bytes.bin'])
  assert.equal(files['customers/example-cafe.md'], 'Café: ünïcode ✓\n')
  assert.equal(files['empty.md'], '')
  assert.throws(() => makeZip([{ name: 'a.md', data: 'x' }, { name: '/a.md', data: 'y' }]), /both called/)
  assert.equal(readZip(makeZip([])).constructor, Object)                          // an empty zip is still a zip
})

test('zip writer: big file sets and an unzip tool agree (checked when `unzip` is installed)', async () => {
  const { spawnSync } = await import('node:child_process')
  const { mkdtempSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const files = Array.from({ length: 300 }, (_, i) => ({ name: `f${i % 3}/page-${i}.md`, data: `page ${i}\n`.repeat(i + 1) }))
  const buf = makeZip(files)
  assert.equal(Object.keys(readZip(buf)).length, 300)
  if (spawnSync('unzip', ['-v']).error) return
  const dir = mkdtempSync(join(tmpdir(), 'memzip-'))
  writeFileSync(join(dir, 'a.zip'), buf)
  const r = spawnSync('unzip', ['-tq', join(dir, 'a.zip')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})

test('it needs a signed-in, paid login: nobody gets 401, a free plan gets 402 on every route', async () => {
  const free = await mkUser('free-mem', { plan: 'free' })
  for (const [method, path, b] of [
    ['GET', '', undefined], ['GET', '/folder?path=/x/', undefined], ['GET', '/page?path=/x/y', undefined], ['PUT', '/page', { path: '/x/y', title: 'Y' }],
    ['POST', '/page/move', { from: '/x/y', to: '/x/z' }], ['POST', '/page/archive', { path: '/x/y' }], ['DELETE', '/page?path=/x/y', undefined],
    ['POST', '/folder', { action: 'make', path: '/x/' }], ['GET', '/reminders', undefined], ['POST', '/reminders', { action: 'add', text: 'x' }],
    ['GET', '/changes', undefined], ['POST', '/undo', { change_id: 1 }], ['GET', '/versions?path=/x/y', undefined],
    ['POST', '/restore', { path: '/x/y', version_id: 1 }], ['GET', '/search?q=x', undefined],
  ]) {
    refused(await call(free, method, path, b), 402)
    refused(await call(null, method, path, b), 401)
  }
  const zip = await fetch(`${base}/api/agent/memory/export`, { headers: { authorization: `Bearer ${free.token}` } })
  assert.equal(zip.status, 402)
  assert.equal((await fetch(`${base}/api/agent/memory/export`)).status, 401)
})

test('an empty farm: the overview is empty and friendly, nothing breaks', async () => {
  const u = await farm('empty')
  const o = ok(await call(u, 'GET', ''))
  assert.equal(o.today, todayIso())
  assert.equal(o.pages, 0)
  assert.deepEqual([o.farm, o.rules, o.plans, o.reminders, o.index, o.folders, o.changes], [[], [], [], [], [], [], []])
  assert.deepEqual(ok(await call(u, 'GET', '/reminders')).reminders, [])
  assert.deepEqual(ok(await call(u, 'GET', '/changes')).changes, [])
  assert.deepEqual(ok(await call(u, 'GET', '/search?q=anything')).results, [])
  const zip = readZip(Buffer.from(await (await fetch(`${base}/api/agent/memory/export`, { headers: { authorization: `Bearer ${u.token}` } })).arrayBuffer()))
  assert.deepEqual(Object.keys(zip), ['reminders.md'])
  refused(await call(u, 'GET', '/folder?path=/nothing/'), 404, /no folder/)
  refused(await call(u, 'GET', '/page?path=/nothing/here'), 404, /no page/)
})

test('pages: create, read (without counting as an opening), edit, links, move, archive, delete', async () => {
  const u = await farm('pages')
  const made = ok(await save(u, '/customers/example-cafe', { title: 'Example Cafe', summary: 'Fussy about freshness', content: 'Cut last. See [[coriander]] and [[Nothing here]].', folder_description: 'One page per customer' }))
  assert.equal(made.created, true)
  assert.ok(made.changeId)
  await save(u, '/crops/coriander', { title: 'Coriander', summary: 'Leggy', content: 'Leggy in winter.' })

  const read = ok(await call(u, 'GET', '/page?path=/customers/example-cafe'))
  assert.equal(read.page.title, 'Example Cafe')
  assert.equal(read.page.opened_count, 0, 'the owner looking is not the assistant opening it')
  assert.deepEqual(read.links, [{ target: 'coriander', path: '/crops/coriander', title: 'Coriander' }, { target: 'Nothing here', path: null, title: null }])
  ok(await call(u, 'GET', '/page?path=/customers/example-cafe'))
  assert.equal(ok(await call(u, 'GET', '/page?path=customers/example-cafe.md')).page.opened_count, 0)   // any spelling of the path

  const edit = ok(await save(u, '/customers/example-cafe', { content: 'Cut last, ring before 9.' }))
  assert.equal(edit.created, false)
  assert.equal(edit.page.title, 'Example Cafe', 'fields not sent stay as they were')
  assert.equal(edit.page.content, 'Cut last, ring before 9.')
  assert.equal(ok(await save(u, '/customers/example-cafe', { content: 'Cut last, ring before 9.' })).changeId, null, 'saving the same thing changes nothing')

  const folder = ok(await call(u, 'GET', '/folder?path=/customers/'))
  assert.equal(folder.description, 'One page per customer')
  assert.deepEqual(folder.pages.map((p) => p.path), ['/customers/example-cafe'])

  const moved = ok(await call(u, 'POST', '/page/move', { from: '/customers/example-cafe', to: '/customers/shops/example-cafe' }))
  assert.equal(moved.page.path, '/customers/shops/example-cafe')
  assert.equal(ok(await call(u, 'GET', '/folder?path=/customers/')).folders[0].path, '/customers/shops/')
  refused(await call(u, 'POST', '/page/move', { from: '/customers/shops/example-cafe', to: '/crops/coriander' }), 409, /already a page/)

  ok(await call(u, 'POST', '/page/archive', { path: '/customers/shops/example-cafe' }))
  assert.equal(ok(await call(u, 'GET', '/folder?path=/customers/shops/')).pages.length, 0)
  assert.equal(ok(await call(u, 'GET', '/folder?path=/customers/shops/&all=1')).pages[0].status, 'archived')
  assert.equal(ok(await call(u, 'GET', '/search?q=freshness')).results.length, 0)
  assert.equal(ok(await call(u, 'GET', '/search?q=freshness&archive=1')).results.length, 1)

  ok(await call(u, 'DELETE', '/page?path=/customers/shops/example-cafe'))
  refused(await call(u, 'GET', '/page?path=/customers/shops/example-cafe'), 404)
  refused(await call(u, 'DELETE', '/page?path=/customers/shops/example-cafe'), 404, /no page/)
})

test('the always-in-view parts, plans and the overview', async () => {
  const u = await farm('overview')
  ok(await save(u, '/farm/about', { title: 'The farm', content: 'A small microgreen farm in Somerset.', prompt_slot: 'farm', prompt_text: 'Small microgreen farm, Somerset.' }))
  ok(await save(u, '/farm/rules', { title: 'Rules', content: 'Never promise coriander.', prompt_slot: 'rules' }))
  ok(await save(u, '/plans/packaging', { title: 'Cut packaging costs', summary: 'Under 25p a box by March', content: 'Waiting on a quote.', check_on: '2026-12-01' }))
  ok(await call(u, 'POST', '/reminders', { action: 'add', text: 'Ring the council', ends_on: '2099-01-01' }))
  const o = ok(await call(u, 'GET', ''))
  assert.deepEqual(o.farm.map((p) => [p.path, p.text]), [['/farm/about', 'Small microgreen farm, Somerset.']])
  assert.deepEqual(o.rules.map((p) => [p.path, p.text]), [['/farm/rules', 'Never promise coriander.']])
  assert.deepEqual(o.plans.map((p) => [p.title, p.check_on, p.due]), [['Cut packaging costs', '2026-12-01', true]])
  assert.equal(o.reminders.length, 1)
  assert.equal(o.pages, 3)
  assert.deepEqual(o.index.map((f) => [f.path, f.pages]), [['/farm/', 2], ['/plans/', 1]])
  assert.deepEqual(o.folders.map((f) => [f.path, f.pages, f.own, f.folders.length]), [['/farm/', 2, 2, 0], ['/plans/', 1, 1, 0]])
  assert.ok(o.changes.length >= 4 && o.changes.length <= 20)

  ok(await save(u, '/farm/about', { prompt_slot: null }))                          // taken out of the prompt
  assert.deepEqual(ok(await call(u, 'GET', '')).farm, [])
})

test('folders: make, describe, rename, move, join, remove, and the plain refusals', async () => {
  const u = await farm('folders')
  const made = ok(await call(u, 'POST', '/folder', { action: 'make', path: '/markets/', description: 'Farmers markets' }))
  assert.equal(made.created, true)
  refused(await call(u, 'POST', '/folder', { action: 'make', path: '/market/' }), 409, /sounds like the same thing/)
  assert.equal(ok(await call(u, 'POST', '/folder', { action: 'make', path: '/market/', force: true })).created, true)
  ok(await call(u, 'POST', '/folder', { action: 'describe', path: '/market/', description: 'Stalls' }))
  assert.equal(ok(await call(u, 'GET', '/folder?path=/market/')).description, 'Stalls')

  ok(await save(u, '/markets/frome', { title: 'Frome market', content: 'Saturdays' }))
  ok(await save(u, '/market/wells', { title: 'Wells market', content: 'Wednesdays' }))
  const renamed = ok(await call(u, 'POST', '/folder', { action: 'rename', path: '/markets/', name: 'stalls' }))
  assert.equal(renamed.to, '/stalls/')
  assert.equal(renamed.moved, 1)
  assert.equal(ok(await call(u, 'GET', '/page?path=/stalls/frome')).page.title, 'Frome market')
  refused(await call(u, 'POST', '/folder', { action: 'rename', path: '/stalls/', name: 'a/b' }), 400, /slash/)

  ok(await save(u, '/plans/growth', { title: 'Growth', content: 'x' }))
  const moved = ok(await call(u, 'POST', '/folder', { action: 'move', path: '/stalls/', into: '/plans/' }))
  assert.equal(moved.to, '/plans/stalls/')
  assert.equal(ok(await call(u, 'GET', '/page?path=/plans/stalls/frome')).page.title, 'Frome market')
  refused(await call(u, 'POST', '/folder', { action: 'move', path: '/plans/', into: '/plans/stalls/' }), 400, /inside itself/)

  const joined = ok(await call(u, 'POST', '/folder', { action: 'join', from: '/market/', into: '/plans/stalls/' }))
  assert.equal(joined.moved, 1)
  assert.equal(ok(await call(u, 'GET', '/folder?path=/plans/stalls/')).pages.length, 2)
  refused(await call(u, 'GET', '/folder?path=/market/'), 404)
  refused(await call(u, 'POST', '/folder', { action: 'remove', path: '/plans/' }), 409, /still has/)
  ok(await call(u, 'POST', '/folder', { action: 'make', path: '/empty/' }))
  ok(await call(u, 'POST', '/folder', { action: 'remove', path: '/empty/' }))
  const tree = ok(await call(u, 'GET', '')).folders
  assert.deepEqual(tree.map((f) => [f.path, f.pages, f.folders.map((k) => [k.path, k.pages])]), [['/plans/', 3, [['/plans/stalls/', 2]]]])

  refused(await call(u, 'POST', '/folder', { action: 'explode', path: '/plans/' }), 400, /make, describe/)
  refused(await call(u, 'POST', '/folder', { path: '/plans/' }), 400)
  refused(await call(u, 'POST', '/folder', { action: 'make', path: '/a/b/c/d/' }), 400, /deep/)
})

test('reminders: add (with and without an end date), extend, end, and what they say back', async () => {
  const u = await farm('reminders')
  const today = todayIso()
  const plain = ok(await call(u, 'POST', '/reminders', { action: 'add', text: 'Order more compost' }))
  assert.equal(plain.defaulted, true)
  assert.match(plain.summary, /7 days/)
  const dated = ok(await call(u, 'POST', '/reminders', { action: 'add', text: 'Ring the bank', ends_on: '2099-06-01' }))
  assert.equal(dated.defaulted, false)
  assert.equal(dated.reminder.ends_on, '2099-06-01')
  const list = ok(await call(u, 'GET', '/reminders')).reminders
  assert.equal(list.length, 2)
  assert.ok(list.every((r) => r.state === 'live'))

  const ext = ok(await call(u, 'POST', '/reminders', { action: 'extend', id: plain.reminder.id, ends_on: '2099-07-01' }))
  assert.equal(ext.reminder.ends_on, '2099-07-01')
  ok(await call(u, 'POST', '/reminders', { action: 'end', id: dated.reminder.id }))
  assert.equal(ok(await call(u, 'GET', '/reminders')).reminders.length, 1)
  const all = ok(await call(u, 'GET', '/reminders?ended=1')).reminders
  assert.equal(all.length, 2)
  assert.equal(all.find((r) => r.id === dated.reminder.id).state, 'ended')
  assert.equal(ok(await call(u, 'GET', '')).reminders.length, 1)
  assert.ok(today)

  refused(await call(u, 'POST', '/reminders', { action: 'add', text: '   ' }), 400)
  refused(await call(u, 'POST', '/reminders', { action: 'add', text: 'x', ends_on: 'next friday' }), 400, /real date/)
  refused(await call(u, 'POST', '/reminders', { action: 'add', text: 'x', ends_on: '2020-01-01' }), 400, /before it starts/)
  refused(await call(u, 'POST', '/reminders', { action: 'add', text: 'x'.repeat(3000) }), 400, /too long/)
  refused(await call(u, 'POST', '/reminders', { action: 'add', text: 'x', ends_on: 20260101 }), 400)
  refused(await call(u, 'POST', '/reminders', { action: 'extend', id: 'abc', ends_on: '2099-01-01' }), 400, /Invalid reminder/)
  refused(await call(u, 'POST', '/reminders', { action: 'end', id: 999999999 }), 404, /no such reminder/)
  refused(await call(u, 'POST', '/reminders', { action: 'nope' }), 400, /add, extend or end/)
})

test('bad input gets plain, specific errors', async () => {
  const u = await farm('bad')
  refused(await save(u, '/lonely'), 400, /folder/)                                 // a page has to live in a folder
  refused(await save(u, '/a/b/c/d/e'), 400, /deep/)
  refused(await save(u, '/Bad Path!/x'), 400, /not allowed/)
  refused(await call(u, 'PUT', '/page', {}), 400, /page is needed/)
  refused(await call(u, 'PUT', '/page', { path: 5 }), 400, /page is needed/)
  refused(await save(u, '/notes/x', { title: 7 }), 400, /title must be text/)
  refused(await save(u, '/notes/x', { title: '   ' }), 400, /needs a title/)
  refused(await save(u, '/notes/x', { content: { a: 1 } }), 400, /must be text/)
  refused(await save(u, '/notes/x', { content: 'y'.repeat(20001) }), 400, /too long \(20001 characters; the most is 20000/)
  refused(await save(u, '/notes/x', { summary: 'y'.repeat(201) }), 400, /summary is too long/)
  refused(await save(u, '/notes/x', { prompt_slot: 'everything' }), 400, /farm, rules or off/)
  refused(await save(u, '/notes/x', { status: 'sleeping' }), 400, /status must be/)
  refused(await save(u, '/notes/x', { check_on: '31/12/2026' }), 400, /real date/)
  refused(await save(u, '/notes/x', { content: 'the password is hunter2' }), 400, /password or a card number/)
  refused(await save(u, '/notes/x', { content: 'card 4111 1111 1111 1111' }), 400, /password or a card number/)
  refused(await call(u, 'GET', '/page'), 400, /"path" is needed/)
  refused(await call(u, 'GET', '/page?path[]=a&path[]=b'), 400, /"path" is needed/)
  refused(await call(u, 'GET', `/search?q=${enc('x'.repeat(300))}`), 400, /too long/)
  refused(await call(u, 'GET', '/search'), 400, /"q" is needed/)
  refused(await call(u, 'POST', '/undo', { change_id: 'abc' }), 400, /Invalid change/)
  refused(await call(u, 'POST', '/undo', {}), 400)
  refused(await call(u, 'POST', '/undo', { change_id: 999999999 }), 404, /no such change/)
  refused(await call(u, 'POST', '/restore', { path: '/notes/x', version_id: 999999999 }), 404, /no such old version/)
  refused(await call(u, 'POST', '/page/move', { from: '/notes/x', to: '/notes/y' }), 404, /no page/)
  refused(await call(u, 'POST', '/page/archive', {}), 400, /page is needed/)
  assert.equal(ok(await call(u, 'GET', '')).pages, 0, 'nothing bad was saved')
  // not even a body: still a plain answer
  const raw = await fetch(`${base}/api/agent/memory/page`, { method: 'PUT', headers: { authorization: `Bearer ${u.token}`, 'content-type': 'application/json' }, body: '{oops' })
  assert.equal(raw.status, 400)
  assert.equal((await raw.json()).ok, false)
})

test('undo: a page, a folder and a reminder come back; undoing twice or after a later change is refused plainly', async () => {
  const u = await farm('undo')
  const first = ok(await save(u, '/lessons/mould', { title: 'Mould', content: 'Water less.' }))
  const second = ok(await save(u, '/lessons/mould', { content: 'Water less, and more air.' }))
  refused(await call(u, 'POST', '/undo', { change_id: first.changeId }), 409, /changed since/)
  const back = ok(await call(u, 'POST', '/undo', { change_id: second.changeId }))
  assert.match(back.summary, /^Undid:/)
  assert.equal(ok(await call(u, 'GET', '/page?path=/lessons/mould')).page.content, 'Water less.')
  refused(await call(u, 'POST', '/undo', { change_id: second.changeId }), 409, /already been undone/)
  ok(await call(u, 'POST', '/undo', { change_id: first.changeId }))
  refused(await call(u, 'GET', '/page?path=/lessons/mould'), 404)

  const del = ok(await save(u, '/lessons/damping', { title: 'Damping off', content: 'Seed thinner.' }))
  const gone = ok(await call(u, 'DELETE', '/page?path=/lessons/damping'))
  ok(await call(u, 'POST', '/undo', { change_id: gone.changeId }))
  assert.equal(ok(await call(u, 'GET', '/page?path=/lessons/damping')).page.content, 'Seed thinner.')
  assert.ok(del.changeId)

  const f = ok(await call(u, 'POST', '/folder', { action: 'make', path: '/grants/', description: 'Money' }))
  ok(await call(u, 'POST', '/undo', { change_id: f.changeId }))
  refused(await call(u, 'GET', '/folder?path=/grants/'), 404)

  const r = ok(await call(u, 'POST', '/reminders', { action: 'add', text: 'Ring Sam', ends_on: '2099-01-01' }))
  ok(await call(u, 'POST', '/undo', { change_id: r.changeId }))
  assert.equal(ok(await call(u, 'GET', '/reminders')).reminders.length, 0)

  // the changes list shows what was done, newest first, with the undone ones marked
  const changes = ok(await call(u, 'GET', '/changes')).changes
  assert.equal(changes.length, 6, 'an undo marks the change it undid; it is not a new line')
  assert.ok(changes[0].undone_at, 'the last thing done was the undo of the reminder')
  assert.ok(changes.every((c) => c.summary && c.actor === 'owner'))
})

test('versions and restore', async () => {
  const u = await farm('versions')
  ok(await save(u, '/lessons/watering', { title: 'Watering', content: 'Twice a day.' }))
  ok(await save(u, '/lessons/watering', { content: 'Once a day.' }))
  ok(await save(u, '/lessons/watering', { content: 'Once a day, ' + 'x'.repeat(5000) }))
  const { versions } = ok(await call(u, 'GET', '/versions?path=/lessons/watering'))
  assert.equal(versions.length, 2)
  assert.equal(versions[0].content, 'Once a day.')
  assert.equal(versions[1].content, 'Twice a day.')
  assert.equal(versions[0].saved_by, 'owner')
  const restored = ok(await call(u, 'POST', '/restore', { path: '/lessons/watering', version_id: versions[1].id }))
  assert.equal(restored.page.content, 'Twice a day.')
  assert.equal(ok(await call(u, 'GET', '/versions?path=/lessons/watering')).versions.length, 3)
  ok(await call(u, 'POST', '/undo', { change_id: restored.changeId }))
  assert.match(ok(await call(u, 'GET', '/page?path=/lessons/watering')).page.content, /^Once a day, x+$/)
  // a long old version is cut in the list but restored whole
  const long = ok(await call(u, 'GET', '/versions?path=/lessons/watering')).versions
  ok(await save(u, '/lessons/watering', { content: 'short' }))
  const lv = ok(await call(u, 'GET', '/versions?path=/lessons/watering')).versions.find((v) => v.chars > 5000)
  assert.equal(lv.truncated, true)
  assert.equal(lv.content.length, 4000)
  assert.equal(ok(await call(u, 'POST', '/restore', { path: '/lessons/watering', version_id: lv.id })).page.content.length > 5000, true)
  assert.ok(long.length)
  refused(await call(u, 'POST', '/restore', { path: '/lessons/other', version_id: lv.id }), 400, /different page/)
})

test('search finds live pages, tolerates a misspelt title, and returns at most 5', async () => {
  const u = await farm('search')
  for (let i = 0; i < 7; i++) ok(await save(u, `/crops/radish-${i}`, { title: `Radish ${i}`, summary: 'Quick crop', content: 'Radish grows fast.' }))
  ok(await save(u, '/customers/phelips-arms', { title: 'Phelips Arms', summary: 'A pub', content: 'Orders on Fridays.' }))
  assert.equal(ok(await call(u, 'GET', '/search?q=radish')).results.length, 5)
  const r = ok(await call(u, 'GET', `/search?q=${enc('Phelps Arms')}`)).results
  assert.equal(r[0]?.path, '/customers/phelips-arms')
  assert.ok(r[0].summary)
})

test('downloads: a real zip of every page in its folder, plus reminders.md', async () => {
  const u = await farm('export')
  ok(await save(u, '/customers/example-cafe', { title: 'Example Cafe', summary: 'Fussy', content: 'Cut last. Café ✓' }))
  ok(await save(u, '/customers/shops/corner-shop', { title: 'Corner "Shop"', summary: 'Small', content: 'Sale or return.', status: 'archived' }))
  ok(await save(u, '/farm/rules', { title: 'Rules', content: 'Never promise coriander.', prompt_slot: 'rules' }))
  ok(await call(u, 'POST', '/reminders', { action: 'add', text: 'Ring Sam', ends_on: '2099-01-01' }))
  const ended = ok(await call(u, 'POST', '/reminders', { action: 'add', text: 'Old thing', ends_on: '2099-01-02' }))
  ok(await call(u, 'POST', '/reminders', { action: 'end', id: ended.reminder.id }))

  const r = await fetch(`${base}/api/agent/memory/export`, { headers: { authorization: `Bearer ${u.token}` } })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/zip')
  assert.match(r.headers.get('content-disposition'), new RegExp(`^attachment; filename="farm-memory-${todayIso()}\\.zip"$`))
  assert.equal(r.headers.get('cache-control'), 'no-store')
  const buf = Buffer.from(await r.arrayBuffer())
  assert.equal(buf.subarray(0, 2).toString(), 'PK')
  const files = readZip(buf)
  assert.deepEqual(Object.keys(files).sort(), ['customers/example-cafe.md', 'customers/shops/corner-shop.md', 'farm/rules.md', 'reminders.md'])
  assert.match(files['customers/example-cafe.md'], /^---\ntitle: "Example Cafe"\nsummary: "Fussy"\nstatus: live\n/)
  assert.match(files['customers/example-cafe.md'], /\n---\nCut last\. Café ✓\n$/)
  assert.match(files['customers/shops/corner-shop.md'], /status: archived/)
  assert.match(files['farm/rules.md'], /prompt_slot: rules/)
  assert.match(files['reminders.md'], /- Ring Sam \(\d{4}-\d{2}-\d{2} to 2099-01-01, live\)/)
  assert.match(files['reminders.md'], /- Old thing \(.* ended early\)/)
})

test('a second login cannot see, edit, undo, restore or download the first one\'s memory', async () => {
  const a = await farm('priv-a'), b = await farm('priv-b')
  const w = ok(await save(a, '/secrets/vault', { title: 'Vault', summary: 'zanzibar', content: 'the zanzibar plan', prompt_slot: 'rules' }))
  ok(await save(a, '/secrets/vault', { content: 'the zanzibar plan, version two' }))
  const rem = ok(await call(a, 'POST', '/reminders', { action: 'add', text: 'zanzibar reminder', ends_on: '2099-01-01' }))
  const fol = ok(await call(a, 'POST', '/folder', { action: 'make', path: '/hidden/', description: 'only A' }))
  const aVersions = ok(await call(a, 'GET', '/versions?path=/secrets/vault')).versions

  // nothing of A's shows up for B, anywhere
  const o = ok(await call(b, 'GET', ''))
  assert.deepEqual([o.pages, o.farm, o.rules, o.plans, o.reminders, o.index, o.folders, o.changes], [0, [], [], [], [], [], [], []])
  refused(await call(b, 'GET', '/page?path=/secrets/vault'), 404)
  refused(await call(b, 'GET', '/folder?path=/secrets/'), 404)
  refused(await call(b, 'GET', '/folder?path=/hidden/'), 404)
  assert.deepEqual(ok(await call(b, 'GET', '/search?q=zanzibar')).results, [])
  assert.deepEqual(ok(await call(b, 'GET', '/reminders?ended=1')).reminders, [])
  assert.deepEqual(ok(await call(b, 'GET', '/changes')).changes, [])
  assert.deepEqual(ok(await call(b, 'GET', '/versions?path=/secrets/vault')).versions, [])

  // and cannot change it
  refused(await call(b, 'POST', '/undo', { change_id: w.changeId }), 404)
  refused(await call(b, 'POST', '/undo', { change_id: rem.changeId }), 404)
  refused(await call(b, 'POST', '/undo', { change_id: fol.changeId }), 404)
  refused(await call(b, 'POST', '/restore', { path: '/secrets/vault', version_id: aVersions[0].id }), 404)
  refused(await call(b, 'POST', '/page/archive', { path: '/secrets/vault' }), 404)
  refused(await call(b, 'POST', '/page/move', { from: '/secrets/vault', to: '/secrets/mine' }), 404)
  refused(await call(b, 'DELETE', '/page?path=/secrets/vault'), 404)
  refused(await call(b, 'POST', '/reminders', { action: 'end', id: rem.reminder.id }), 404)
  refused(await call(b, 'POST', '/reminders', { action: 'extend', id: rem.reminder.id, ends_on: '2099-12-31' }), 404)
  refused(await call(b, 'POST', '/folder', { action: 'remove', path: '/hidden/' }), 404)
  refused(await call(b, 'POST', '/folder', { action: 'rename', path: '/hidden/', name: 'mine' }), 404)
  // writing the same path as B makes B's own page; A's is untouched
  ok(await save(b, '/secrets/vault', { title: 'B vault', content: 'b only' }))
  assert.equal(ok(await call(a, 'GET', '/page?path=/secrets/vault')).page.content, 'the zanzibar plan, version two')
  assert.equal(ok(await call(b, 'GET', '/page?path=/secrets/vault')).page.content, 'b only')

  // and the download holds only B's page
  const zipOf = async (u) => readZip(Buffer.from(await (await fetch(`${base}/api/agent/memory/export`, { headers: { authorization: `Bearer ${u.token}` } })).arrayBuffer()))
  const bz = await zipOf(b)
  assert.deepEqual(Object.keys(bz).sort(), ['reminders.md', 'secrets/vault.md'])
  assert.ok(!JSON.stringify(bz).includes('zanzibar'))
  assert.ok(JSON.stringify(await zipOf(a)).includes('zanzibar'))
})
