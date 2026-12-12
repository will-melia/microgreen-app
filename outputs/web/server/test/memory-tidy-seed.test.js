import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkUser, pool, setup, teardown } from './helpers.js'
import { userDb } from '../db.js'
import * as m from '../agent/memory/store.js'
import { ensureSeeded, isNewFarm } from '../agent/memory/seed.js'
import { runTidy, startTidyInBackground, takeTidyNotice, tidyDue } from '../agent/memory/tidy.js'

// Seeding the memory from Setup, and the weekly tidy, against the test database with row-level security on.
const TODAY = '2026-12-11'
let n = 0
const farm = async (name = 'ts') => { const u = await mkUser(`${name}${n++}`); return { u, db: userDb(u.id) } }
const profile = (u, f = {}) => pool.query(
  `insert into farm_profile (user_id, name, farm_type, town, county, team_size, about, ai_notes) values ($1,$2,$3,$4,$5,$6,$7,$8)
   on conflict (user_id) do update set name=$2, farm_type=$3, town=$4, county=$5, team_size=$6, about=$7, ai_notes=$8`,
  [u.id, f.name ?? 'Hill Farm', f.farm_type ?? 'Microgreens for cafes', f.town ?? 'Stroud', f.county ?? 'Gloucestershire', f.team_size ?? 3,
    f.about ?? 'We started in a shed.', f.ai_notes ?? 'Never promise Friday deliveries.'])
const staff = (u, rows) => pool.query('delete from farm_staff where user_id=$1', [u.id]).then(async () => {
  for (const [name, job] of rows) await pool.query('insert into farm_staff (user_id, name, job) values ($1,$2,$3)', [u.id, name, job])
})
const ledger = async (db, kind) => (await db.query('select * from agent_memory_changes where user_id=$1 and kind=$2 order by id', [db.userId, kind])).rows
const pages = async (db) => (await db.query('select path from agent_files where user_id=$1 order by path', [db.userId])).rows.map((r) => r.path)
const put = (db, path, extra = {}) => m.writePage(db, { path, title: extra.title ?? path.split('/').pop(), content: extra.content ?? `About ${path}`, actor: 'agent', ...extra })
const model = (obj, seen) => async (messages) => { seen?.push(messages); return typeof obj === 'string' ? obj : JSON.stringify(obj) }

before(setup)
after(teardown)

// ---------- seeding ----------

test('seeding writes the farm, rules and people pages from Setup, and asking again changes nothing', async () => {
  const { u, db } = await farm('seed')
  await profile(u)
  await staff(u, [['Sam', 'Packing'], ['Alex', null]])
  const r = await ensureSeeded(db, TODAY)
  assert.deepEqual(r, { seeded: true, synced: [] })
  assert.deepEqual(await pages(db), ['/farm/about-the-farm', '/farm/rules-and-preferences', '/people/team'])

  const about = await m.readPage(db, '/farm/about-the-farm')
  assert.equal(about.prompt_slot, 'farm')
  assert.match(about.content, /Hill Farm/); assert.match(about.content, /Microgreens for cafes/); assert.match(about.content, /Stroud, Gloucestershire/)
  assert.match(about.content, /from-setup:start/); assert.match(about.prompt_text, /We started in a shed/)
  const rules = await m.readPage(db, '/farm/rules-and-preferences')
  assert.equal(rules.prompt_slot, 'rules'); assert.match(rules.prompt_text, /Never promise Friday/)
  const people = await m.readPage(db, '/people/team')
  assert.match(people.content, /- Sam: Packing/); assert.match(people.content, /- Alex\n|- Alex$/m)
  assert.equal(people.prompt_slot, null)
  assert.ok((await m.listIndex(db)).some((f) => f.path === '/people/' && f.description))

  const before = (await ledger(db, 'page_write')).length
  assert.equal(before, 3)
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
  assert.equal((await ledger(db, 'page_write')).length, 3)
  assert.equal((await pages(db)).length, 3)
})

test('a farm with no Setup data, or only its name, gets nothing', async () => {
  const { u, db } = await farm('empty')
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
  await pool.query('insert into farm_profile (user_id, name) values ($1, $2)', [u.id, 'Just A Name'])
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
  assert.deepEqual(await pages(db), [])
})

test('a change in Setup updates only the marked part and keeps what was added', async () => {
  const { u, db } = await farm('sync')
  await profile(u); await staff(u, [['Sam', 'Packing']])
  await ensureSeeded(db, TODAY)
  // the agent adds its own text on the page, outside the markers
  const about = await m.readPage(db, '/farm/about-the-farm')
  await m.writePage(db, { path: '/farm/about-the-farm', content: `Intro by the agent.\n\n${about.content}\n\nThey also have a polytunnel.`, actor: 'agent' })
  await profile(u, { about: 'We moved to a barn in 2026.', ai_notes: 'Never promise Friday deliveries. Always ring first.' })
  await staff(u, [['Sam', 'Packing'], ['Pat', 'Driver']])

  const r = await ensureSeeded(db, TODAY)
  assert.equal(r.seeded, false)
  assert.deepEqual([...r.synced].sort(), ['/farm/about-the-farm', '/farm/rules-and-preferences', '/people/team'])
  const a = await m.readPage(db, '/farm/about-the-farm')
  assert.match(a.content, /^Intro by the agent\./); assert.match(a.content, /polytunnel\.$/)
  assert.match(a.content, /moved to a barn/); assert.doesNotMatch(a.content, /started in a shed/)
  assert.match(a.prompt_text, /moved to a barn/)
  assert.equal(a.content.match(/from-setup:start/g).length, 1)
  assert.match((await m.readPage(db, '/farm/rules-and-preferences')).prompt_text, /Always ring first/)
  assert.match((await m.readPage(db, '/people/team')).content, /Pat: Driver/)
  assert.equal((await pages(db)).length, 3)
  // and it is quiet again afterwards
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
})

test('what the agent put inside the block is not rewritten while Setup is unchanged; a page the agent took over is left alone', async () => {
  const { u, db } = await farm('own')
  await profile(u)
  await ensureSeeded(db, TODAY)
  const about = await m.readPage(db, '/farm/about-the-farm')
  await m.writePage(db, { path: '/farm/about-the-farm', content: about.content.replace('Hill Farm', 'Hill Farm (the Curriotts)'), actor: 'agent' })
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
  assert.match((await m.readPage(db, '/farm/about-the-farm')).content, /the Curriotts/)

  // the agent rewrites the rules page without the markers: Setup never touches it again
  await m.writePage(db, { path: '/farm/rules-and-preferences', content: 'Rewritten rules.', actor: 'agent' })
  await profile(u, { ai_notes: 'Something new' })
  const r = await ensureSeeded(db, TODAY)
  assert.deepEqual(r.synced, ['/farm/about-the-farm'].filter(() => false))
  assert.equal((await m.readPage(db, '/farm/rules-and-preferences')).content, 'Rewritten rules.')
})

test('a page the owner deleted is not made again, and a page the agent already wrote is not duplicated', async () => {
  const { u, db } = await farm('del')
  await profile(u)
  await put(db, '/farm/rules-and-preferences', { content: 'My own rules page.' })      // the agent got there first
  await ensureSeeded(db, TODAY)
  assert.equal((await m.readPage(db, '/farm/rules-and-preferences')).content, 'My own rules page.')
  assert.equal((await m.readPage(db, '/farm/rules-and-preferences')).prompt_slot, null)
  await m.deletePage(db, { path: '/farm/about-the-farm', actor: 'owner' })
  assert.deepEqual(await ensureSeeded(db, TODAY), { seeded: false, synced: [] })
  assert.equal(await m.readPage(db, '/farm/about-the-farm'), null)
})

test('a seeded page that was moved is still found and updated', async () => {
  const { u, db } = await farm('moved')
  await profile(u)
  await ensureSeeded(db, TODAY)
  await m.movePage(db, { from: '/farm/about-the-farm', to: '/farm/history/the-farm', actor: 'agent' })
  await profile(u, { about: 'New words.' })
  const r = await ensureSeeded(db, TODAY)
  assert.deepEqual(r.synced, ['/farm/history/the-farm'])
  assert.equal(await m.readPage(db, '/farm/about-the-farm'), null)
  assert.match((await m.readPage(db, '/farm/history/the-farm')).content, /New words/)
})

test('isNewFarm: false once the agent has saved a page or the farm has 4 pages of its own', async () => {
  const { u, db } = await farm('new')
  assert.equal(await isNewFarm(db), true)                       // nothing at all
  await profile(u)
  await ensureSeeded(db, TODAY)
  assert.equal(await isNewFarm(db), true)                       // three pages, but all Setup's
  await put(db, '/crops/basil', { actor: 'owner' })
  await put(db, '/crops/rocket', { actor: 'owner' })
  await put(db, '/crops/kale', { actor: 'owner' })
  assert.equal(await isNewFarm(db), true)                       // 3 own pages
  await put(db, '/crops/mizuna', { actor: 'owner' })
  assert.equal(await isNewFarm(db), false)                      // 4 own pages
  const other = await farm('new2')
  await put(other.db, '/lessons/damp', { actor: 'agent' })
  assert.equal(await isNewFarm(other.db), false)                // the agent has saved something
})

// ---------- when the tidy is due ----------

test('tidyDue: needs 5 live pages, then once a week by the day on the last run', async () => {
  const { db } = await farm('due')
  for (const p of ['a', 'b', 'c', 'd']) await put(db, `/crops/${p}`)
  assert.equal(await tidyDue(db, TODAY), false)                 // 4 pages
  await put(db, '/crops/e')
  assert.equal(await tidyDue(db, TODAY), true)                  // 5 and never run
  await m.archivePage(db, { path: '/crops/e', actor: 'agent' })
  assert.equal(await tidyDue(db, TODAY), false)                 // archived pages do not count
  await put(db, '/crops/f')
  assert.equal(await tidyDue(db, TODAY), true)
  const ran = (date) => db.query(`insert into agent_memory_changes (user_id, actor, kind, summary, after) values ($1,'tidy','tidy_run','x',$2)`, [db.userId, JSON.stringify({ date, moves: [], announced: true })])
  await ran('2026-12-10'); assert.equal(await tidyDue(db, TODAY), false)
  await ran('2026-12-05'); assert.equal(await tidyDue(db, TODAY), false)     // the latest still counts: 1 day ago
  assert.equal(await tidyDue(db, '2026-12-16'), false)          // 6 days after the 10th
  assert.equal(await tidyDue(db, '2026-12-17'), true)           // 7 days after
  assert.equal(await tidyDue(db, '2027-01-30'), true)
  await assert.rejects(tidyDue(db, 'yesterday'), m.MemoryError)
})

// ---------- the tidy itself ----------

async function tidyFarm(name) {
  const f = await farm(name)
  await put(f.db, '/farm/about', { title: 'About', content: 'The farm.', prompt_slot: 'farm', prompt_text: 'Short farm.' })
  await put(f.db, '/farm/rules', { title: 'Rules', content: 'Never X.', prompt_slot: 'rules', prompt_text: 'Never X.' })
  await put(f.db, '/customers/example-cafe', { title: 'Example Cafe', content: 'A cafe that orders weekly. '.repeat(10) })
  await put(f.db, '/customers/old-shop', { title: 'Old shop', content: 'Closed in 2025.' })
  await put(f.db, '/plans/packaging', { title: 'Packaging', content: 'Done.', status: 'done' })
  await put(f.db, '/crops/basil', { title: 'Basil', content: 'Sow thick. '.repeat(10) })
  await put(f.db, '/crops/basil-notes', { title: 'Basil notes', content: 'Basil likes warmth. '.repeat(10) })
  return f
}

test('runTidy applies the valid moves as the tidy, each can be undone, and the run is recorded', async () => {
  const { db } = await tidyFarm('moves')
  for (let i = 0; i < 4; i++) await m.readPage(db, '/customers/example-cafe')
  const seen = []
  const res = await runTidy(db, {
    today: TODAY,
    callModel: model({ moves: [
      { op: 'promote', path: '/customers/example-cafe', prompt_text: 'Cafe: cut last, ring before 9.' },
      { op: 'demote', path: '/farm/about' },
      { op: 'archive', path: '/plans/packaging' },
      { op: 'move_page', from: '/customers/old-shop', to: '/customers/shops/old-shop' },
      { op: 'rename_folder', from: '/crops/', to: '/growing/' },
    ] }, seen),
  })
  assert.equal(res.recorded, true)
  assert.equal(res.moves.length, 5, res.skipped.join('; '))
  assert.deepEqual(res.skipped, [])
  assert.ok(res.moves.every((x) => x.summary && Number.isInteger(x.changeId)))
  // the model was shown the farm
  const text = seen[0].map((x) => x.content).join('\n')
  assert.match(text, /\/customers\/example-cafe/); assert.match(text, /opened 4 times/); assert.match(text, /IN THE PROMPT \(rules\)/)

  const cafe = await m.readPage(db, '/customers/example-cafe', { count: false })
  assert.equal(cafe.prompt_slot, 'farm'); assert.equal(cafe.prompt_text, 'Cafe: cut last, ring before 9.')
  const about = await m.readPage(db, '/farm/about', { count: false })
  assert.equal(about.prompt_slot, null); assert.equal(about.prompt_text, null)
  assert.equal((await m.readPage(db, '/plans/packaging', { count: false })).status, 'archived')
  assert.ok(await m.readPage(db, '/customers/shops/old-shop', { count: false }))
  assert.ok(await m.readPage(db, '/growing/basil', { count: false }))

  const ch = await m.recentChanges(db, { limit: 20 })
  for (const x of res.moves) assert.equal(ch.find((c) => c.id === x.changeId).actor, 'tidy')
  const run = (await ledger(db, 'tidy_run'))
  assert.equal(run.length, 1)
  assert.equal(run[0].actor, 'tidy'); assert.equal(run[0].after.date, TODAY); assert.equal(run[0].after.announced, false)
  assert.equal(run[0].after.moves.length, 5)

  // undo every one of them
  for (const x of [...res.moves].reverse()) await m.undoChange(db, x.changeId, { actor: 'owner' })
  assert.equal((await m.readPage(db, '/customers/example-cafe', { count: false })).prompt_slot, null)
  assert.equal((await m.readPage(db, '/farm/about', { count: false })).prompt_slot, 'farm')
  assert.equal((await m.readPage(db, '/plans/packaging', { count: false })).status, 'done')
  assert.ok(await m.readPage(db, '/customers/old-shop', { count: false }))
  assert.ok(await m.readPage(db, '/crops/basil', { count: false }))
  assert.equal(await tidyDue(db, TODAY), false)                 // the run still counts as done
})

test('join_pages merges two pages shown whole: the new text goes in, the old page is archived, both can be undone', async () => {
  const { db } = await tidyFarm('join')
  const before = (await m.readPage(db, '/crops/basil', { count: false })).content
  const seen = []
  const merged = `${before}\nBasil likes warmth.`.padEnd(200, '.')
  const res = await runTidy(db, { today: TODAY, callModel: model({ moves: [{ op: 'join_pages', from: '/crops/basil-notes', into: '/crops/basil', content: merged }] }, seen) })
  assert.equal(res.moves.length, 1, res.skipped.join('; '))
  assert.match(seen[0][1].content, /Pages with similar titles[^\n]*\/crops\/basil/)
  assert.equal((await m.readPage(db, '/crops/basil', { count: false })).content, merged)
  assert.equal((await m.readPage(db, '/crops/basil-notes', { count: false })).status, 'archived')
  assert.equal(res.moves[0].changeIds.length, 2)
  for (const id of [...res.moves[0].changeIds].reverse()) await m.undoChange(db, id, { actor: 'owner' })
  assert.equal((await m.readPage(db, '/crops/basil', { count: false })).content, before)
  assert.equal((await m.readPage(db, '/crops/basil-notes', { count: false })).status, 'live')
})

test('join_pages that would lose text, or touch a page that was not shown, is refused', async () => {
  const { db } = await tidyFarm('joinbad')
  await put(db, '/crops/huge', { content: 'x'.repeat(5000) })
  const res = await runTidy(db, { today: TODAY, callModel: model({ moves: [
    { op: 'join_pages', from: '/crops/basil-notes', into: '/crops/basil', content: 'Basil.' },
    { op: 'join_pages', from: '/crops/huge', into: '/crops/basil', content: 'x'.repeat(5000) },
    { op: 'join_pages', from: '/farm/about', into: '/farm/rules', content: 'x'.repeat(200) },
    { op: 'join_pages', from: '/crops/basil', into: '/crops/basil', content: 'x' },
  ] }) })
  assert.equal(res.moves.length, 0)
  assert.equal(res.skipped.length, 4, res.skipped.join('; '))
  assert.equal((await m.readPage(db, '/crops/basil-notes', { count: false })).status, 'live')
})

test('join_folders puts one folder into the other', async () => {
  const { db } = await tidyFarm('jf')
  await put(db, '/shopz/one', { content: 'One' })
  const res = await runTidy(db, { today: TODAY, callModel: model({ moves: [{ op: 'join_folders', from: '/shopz/', into: '/customers/' }] }) })
  assert.equal(res.moves.length, 1, res.skipped.join('; '))
  assert.ok(await m.readPage(db, '/customers/one', { count: false }))
})

test('invalid JSON, unknown moves, unknown paths and rules demotion change nothing', async () => {
  const { db } = await tidyFarm('bad')
  const snapshot = async () => JSON.stringify((await db.query('select path, title, content, prompt_slot, prompt_text, status from agent_files where user_id=$1 order by path', [db.userId])).rows)
  const start = await snapshot()
  for (const text of ['not json at all', '{"moves": "no"}', '[1,2]', '', 'null']) {
    const r = await runTidy(db, { today: TODAY, callModel: model(text) })
    assert.equal(r.moves.length, 0); assert.equal(r.recorded, false); assert.equal(r.skipped.length, 1)
  }
  const r = await runTidy(db, { today: TODAY, callModel: model({ moves: [
    { op: 'delete', path: '/customers/old-shop' },
    { op: 'demote', path: '/farm/rules' },
    { op: 'demote', path: '/customers/example-cafe' },
    { op: 'demote', path: '/nothing/here' },
    { op: 'archive', path: '/nothing/here' },
    { op: 'archive', path: '/farm/about' },
    { op: 'archive', path: '/farm/rules' },
    { op: 'promote', path: '/customers/old-shop', prompt_text: '' },
    { op: 'promote', path: '/plans/packaging', prompt_text: 'x' },
    { op: 'move_page', from: '/nothing/x', to: '/crops/x' },
    { op: 'move_page', from: '/customers/old-shop', to: '/customers/example-cafe' },
    { op: 'rename_folder', from: '/nowhere/', to: '/somewhere/' },
  ] }) })
  assert.equal(r.moves.length, 0, JSON.stringify(r.moves))
  assert.equal(r.skipped.length, 12, r.skipped.join('\n'))
  assert.ok(r.skipped.some((s) => /rules never move out/.test(s)))
  const odd = await runTidy(db, { today: TODAY, callModel: model({ moves: ['a string', null, 7, [], { op: 'rename_folder', from: '../etc', to: '/x/' }, { op: 'archive' }] }) })
  assert.equal(odd.moves.length, 0); assert.equal(odd.skipped.length, 6, odd.skipped.join('\n'))
  assert.equal(await snapshot(), start)
  assert.equal((await ledger(db, 'tidy_run')).length, 2)        // these were usable (if empty-handed) answers
  assert.equal((await ledger(db, 'page_write')).filter((c) => c.actor === 'tidy').length, 0)
})

test('a fenced answer is accepted, and no more than 12 moves are ever applied', async () => {
  const { db } = await farm('cap')
  for (let i = 0; i < 20; i++) await put(db, `/crops/c${i}`, { title: `Crop ${i}` })
  const moves = Array.from({ length: 20 }, (_, i) => ({ op: 'archive', path: `/crops/c${i}` }))
  const res = await runTidy(db, { today: TODAY, callModel: model(`\`\`\`json\n${JSON.stringify({ moves })}\n\`\`\``) })
  assert.equal(res.moves.length, 12)
  assert.equal(res.skipped.length, 1); assert.match(res.skipped[0], /8 moves beyond/)
  assert.equal((await db.query("select count(*)::int n from agent_files where user_id=$1 and status='archived'", [db.userId])).rows[0].n, 12)
})

test('recently opened pages and live plans are not archived, and the prompt budget is kept', async () => {
  const { db } = await tidyFarm('guard')
  await put(db, '/plans/saving', { title: 'Saving', content: 'Live.', summary: 'Save money' })
  await m.readPage(db, '/customers/example-cafe')
  const res = await runTidy(db, { today: TODAY, callModel: model({ moves: [
    { op: 'archive', path: '/customers/example-cafe' },
    { op: 'archive', path: '/plans/saving' },
    { op: 'promote', path: '/crops/basil', prompt_text: 'y'.repeat(1600) },
    { op: 'promote', path: '/farm/about', prompt_text: 'z' },
  ] }) })
  assert.equal(res.moves.length, 0, JSON.stringify(res.moves))
  assert.equal(res.skipped.length, 4)
})

test('a model that fails records nothing, and does not throw', async () => {
  const { db } = await tidyFarm('fail')
  const res = await runTidy(db, { today: TODAY, callModel: async () => { throw new Error('OpenRouter said 502') } })
  assert.equal(res.moves.length, 0); assert.equal(res.recorded, false)
  assert.match(res.skipped[0], /502/)
  assert.equal((await ledger(db, 'tidy_run')).length, 0)
  assert.equal(await tidyDue(db, TODAY), true)                  // so it tries again at the next chat
})

test('takeTidyNotice gives the last run\'s moves once only', async () => {
  const { db } = await tidyFarm('notice')
  assert.deepEqual(await takeTidyNotice(db), [])
  const res = await runTidy(db, { today: TODAY, callModel: model({ moves: [{ op: 'demote', path: '/farm/about' }, { op: 'archive', path: '/plans/packaging' }] }) })
  const first = await takeTidyNotice(db)
  assert.equal(first.length, 2)
  assert.deepEqual(first.map((x) => x.changeId), res.moves.map((x) => x.changeId))
  assert.ok(first.every((x) => x.summary))
  assert.deepEqual(await takeTidyNotice(db), [])
  assert.equal((await ledger(db, 'tidy_run'))[0].after.announced, true)
  // a quiet run says nothing, and an older announced run is never read out again
  await runTidy(db, { today: TODAY, callModel: model({ moves: [] }) })
  assert.deepEqual(await takeTidyNotice(db), [])
  assert.deepEqual(await takeTidyNotice(db), [])
})

test('two farms never touch each other\'s pages', async () => {
  const a = await tidyFarm('iso-a'), b = await tidyFarm('iso-b')
  await a.db.query('select 1')
  await runTidy(a.db, { today: TODAY, callModel: model({ moves: [{ op: 'archive', path: '/plans/packaging' }, { op: 'demote', path: '/farm/about' }, { op: 'rename_folder', from: '/crops/', to: '/growing/' }] }) })
  assert.equal((await m.readPage(b.db, '/plans/packaging', { count: false })).status, 'done')
  assert.equal((await m.readPage(b.db, '/farm/about', { count: false })).prompt_slot, 'farm')
  assert.ok(await m.readPage(b.db, '/crops/basil', { count: false }))
  assert.deepEqual(await takeTidyNotice(b.db), [])
  assert.equal((await ledger(b.db, 'tidy_run')).length, 0)
  assert.equal(await tidyDue(b.db, TODAY), true)
  // a path from the other farm simply does not exist for this one
  const r = await runTidy(b.db, { today: TODAY, callModel: model({ moves: [{ op: 'archive', path: '/growing/basil' }] }) })
  assert.equal(r.moves.length, 0)
  // and one farm's setup never leaks into the other's pages
  await profile(a.u, { name: 'Alpha Farm' })
  await ensureSeeded(a.db, TODAY)
  assert.ok(!(await pages(b.db)).includes('/farm/about-the-farm'))
})

// ---------- in the background ----------

test('startTidyInBackground returns before the model finishes, and a second start waits for the first', async () => {
  const { db } = await tidyFarm('bg')
  let release, calls = 0
  const gate = new Promise((r) => { release = r })
  const slow = async () => { calls++; await gate; return JSON.stringify({ moves: [{ op: 'demote', path: '/farm/about' }] }) }
  const t0 = Date.now()
  const first = startTidyInBackground(db, { today: TODAY, callModel: slow })
  const second = startTidyInBackground(db, { today: TODAY, callModel: slow })
  assert.ok(Date.now() - t0 < 500)
  await second                                                  // the duplicate gave up at once
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(calls, 1)
  assert.equal((await ledger(db, 'tidy_run')).length, 0)        // the model has not finished, so nothing is recorded yet
  release()
  await first
  assert.equal(calls, 1)
  assert.equal((await ledger(db, 'tidy_run')).length, 1)
  assert.equal((await m.readPage(db, '/farm/about', { count: false })).prompt_slot, null)
  // not due any more, so a later chat does not call the model
  await startTidyInBackground(db, { today: TODAY, callModel: slow })
  assert.equal(calls, 1)
})

test('startTidyInBackground does nothing when the farm is small or has no key, and never throws', async () => {
  const small = await farm('bg-small')
  let calls = 0
  await startTidyInBackground(small.db, { today: TODAY, callModel: async () => { calls++; return '{}' } })
  assert.equal(calls, 0)
  const { db } = await tidyFarm('bg-nokey')
  await startTidyInBackground(db, { today: TODAY })
  assert.equal((await ledger(db, 'tidy_run')).length, 0)
  // a failing model: nothing recorded, no throw, and not hammered again straight away
  const errors = console.error
  console.error = () => {}
  try {
    await startTidyInBackground(db, { today: TODAY, callModel: async () => { calls++; throw new Error('down') } })
    await startTidyInBackground(db, { today: TODAY, callModel: async () => { calls++; throw new Error('down') } })
  } finally { console.error = errors }
  assert.equal(calls, 1)
  assert.equal((await ledger(db, 'tidy_run')).length, 0)
})
