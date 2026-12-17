import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// What a sowing keeps beyond the tray: the crop's seed per tray and compost when it had none, and a one-way test trial.
const ok = (r, status = 201) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
let crop
before(async () => { await setup(); crop = await mkCatalogueCrop('sk-amaranth', { name: 'Sk Amaranth' }) })
after(teardown)

const entry = async (u) => ok(await call(u, 'GET', '/api/guide'), 200).guide.find((g) => g.crop_id === crop)
const trials = async (u) => ok(await call(u, 'GET', '/api/experiments'), 200).items
const sow = (u, groups, extra = {}) => call(u, 'POST', '/api/sow', { key: `sk-${Math.random().toString(36).slice(2)}`, rows: [{ crop_id: crop, groups, ...extra }] })

test('a sowing fills only the blank seed per tray and compost, and undo takes it back', async () => {
  const u = await mkUser('sow-keeps')
  const key = 'sk-fill-and-undo'
  ok(await call(u, 'POST', '/api/sow', { key, rows: [{ crop_id: crop, groups: [{ trays: 1, seed_g_per_tray: 20, medium: 'Sylvagro' }] }] }))
  let g = await entry(u)
  assert.deepEqual([Number(g.seed_g_per_tray), g.medium], [20, 'Sylvagro'])
  ok(await sow(u, [{ trays: 1, seed_g_per_tray: 30, medium: 'Coir' }]))
  g = await entry(u)
  assert.deepEqual([Number(g.seed_g_per_tray), g.medium], [20, 'Sylvagro'])
  ok(await call(u, 'POST', '/api/undo', { key }), 200)
  assert.equal((await entry(u)).has_entry, false)
})

test('ways that differ do not set the crop, and only a named test makes a trial of one way', async () => {
  const u = await mkUser('sow-trials')
  ok(await sow(u, [{ trays: 1, seed_g_per_tray: 20 }, { trays: 1, seed_g_per_tray: 30 }]))
  assert.equal((await entry(u)).seed_g_per_tray, null)
  const trial = { title: 'Amaranth test', variable: 'First try' }
  ok(await sow(u, [{ trays: 1 }], { trial }))                                  // as the sowing screen sends it
  assert.equal((await trials(u)).length, 0)
  ok(await sow(u, [{ trays: 1 }], { trial: { ...trial, one_way: true } }))     // as the assistant sends it
  assert.deepEqual((await trials(u)).map((t) => t.title), ['Amaranth test'])
})

test('a sowing puts the crop on your list, and undo takes it off', async () => {
  const u = await mkUser('sow-grows')
  const key = 'sk-grows-and-undo'
  assert.equal((await entry(u)).growing, false)
  ok(await call(u, 'POST', '/api/sow', { key, rows: [{ crop_id: crop, groups: [{ trays: 2 }] }] }))
  assert.equal((await entry(u)).growing, true)
  ok(await call(u, 'POST', '/api/undo', { key }), 200)
  assert.equal((await entry(u)).growing, false)
})

test('losing every tray of a trial stops it, losing some does not, and undo starts it again', async () => {
  const u = await mkUser('sow-lost')
  const made = ok(await sow(u, [{ trays: 2 }], { trial: { title: 'Lost test', variable: 'First try', one_way: true } }))
  const lose = (key, trays) => call(u, 'POST', '/api/trays/outcome', { key, planting_ids: [made.done[0].id], losses: [{ trays, reason: 'damping_off' }] })
  ok(await lose('sk-lose-some', 1))
  assert.equal((await trials(u))[0].status, 'running')
  const rest = ok(await lose('sk-lose-rest', 1))
  assert.equal(rest.stopped.length, 1)
  let [trial] = await trials(u)
  assert.deepEqual([trial.status, trial.conclusion], ['abandoned', 'Every tray was lost to damping off.'])
  ok(await call(u, 'POST', '/api/undo', { key: 'sk-lose-rest' }), 200)
  ;[trial] = await trials(u)
  assert.deepEqual([trial.status, trial.conclusion], ['running', null])
})
