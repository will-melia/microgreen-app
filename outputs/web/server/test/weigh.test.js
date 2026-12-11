// "Weighed what is left": the bag counts down from the scales, and nothing already written down changes.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, todayIso } from '../dates.js'

const today = todayIso()
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let crop
before(async () => { await setup(); crop = await mkCatalogueCrop('weigh-radish') })
after(teardown)

test('lower, higher and zero counts, then a later sowing', async () => {
  const u = await mkUser('weigh')
  const id = ok(await call(u, 'POST', '/api/seed-batches', { batch_ref: 'W1', crop_id: crop, crop_name: 'Radish', bought_g: 1000, cost: 20, tracking: 'tracking', seed_g_per_tray: 30 }), 201).id
  const bag = async () => ok(await call(u, 'GET', '/api/seed-batches')).batches.find((b) => b.id === id)
  const sow = (trays, on = today) => call(u, 'POST', '/api/plantings', { crop_id: crop, trays, sown_on: on, seed_batch_id: id })
  const weigh = (grams, extra = {}) => call(u, 'POST', `/api/seed-batches/${id}/weigh`, { grams, ...extra })
  ok(await sow(10, addDays(today, -3)), 201)
  assert.equal((await bag()).left_g, 700)

  const low = ok(await weigh(620, { reason: 'spilled', key: 'weigh-test-0001' }), 201)
  assert.equal(low.previous_g, 700)
  ok(await weigh(620, { reason: 'spilled', key: 'weigh-test-0001' }))                    // the same press again
  let b = await bag()
  assert.deepEqual([b.left_g, b.bought_g, b.cost, b.used_g, b.trays_sown, b.weighings.length], [620, 1000, 20, 300, 10, 1])
  assert.deepEqual([b.weighings[0].reason, b.weighings[0].on, b.weighings[0].previous_g], ['spilled', today, 700])

  ok(await sow(2), 201)
  assert.equal((await bag()).left_g, 560)
  ok(await sow(1))                                                                        // more of the same, added to today's row
  assert.equal((await bag()).left_g, 530)
  ok(await sow(1, addDays(today, -2)), 201)                                               // written down late: it was out of the bag before the weighing
  assert.equal((await bag()).left_g, 530)

  ok(await weigh(900), 201)
  assert.equal((await bag()).left_g, 900)
  const zero = ok(await weigh(0, { reason: 'empty' }), 201)
  b = await bag()
  assert.deepEqual([b.left_g, b.status, b.used_g], [0, 'FINISHED', 420])
  ok(await call(u, 'DELETE', `/api/seed-batches/${id}/weighings/${zero.weighing_id}`))
  assert.equal((await bag()).left_g, 900)
  ok(await sow(3))
  assert.equal((await bag()).left_g, 810)

  assert.equal((await weigh(-1)).status, 400)
  assert.equal((await weigh('')).status, 400)
  const other = await mkUser('weigh-other')
  assert.equal((await call(other, 'POST', `/api/seed-batches/${id}/weigh`, { grams: 5 })).status, 404)
})

test('a snipped tray weighed afterwards counts the snips, once', async () => {
  const u = await mkUser('weigh-snip')
  const p = ok(await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 1, sown_on: addDays(today, -10) }), 201).id
  const send = (key, rest) => call(u, 'POST', '/api/trays/outcome', { key, planting_ids: [p], ...rest })
  ok(await send('snip-test-0001', { snips: [{ planting_id: p, grams: 60 }] }), 201)
  const id = ok(await send('snip-test-0002', { harvest: { trays: 1 } }), 201).harvests[0]
  const row = async () => ok(await call(u, 'GET', '/api/harvests')).harvests.find((x) => x.id === id)
  assert.equal((await row()).snipped_g, 60)
  ok(await call(u, 'PATCH', `/api/harvests/${id}`, { yield_g: 40 }))
  assert.equal(Number((await row()).yield_g), 100)
  ok(await call(u, 'PATCH', `/api/harvests/${id}`, { yield_g: 90 }))      // putting a weight right: what is typed is the whole tray
  assert.equal(Number((await row()).yield_g), 90)
})
