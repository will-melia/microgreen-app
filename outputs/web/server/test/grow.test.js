import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'

import { call, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'

let cropId
before(async () => {
  await setup()
  cropId = await mkCatalogueCrop('grow-crop', { name: 'Grow Test Crop' })
})
after(teardown)

test('requires auth', async () => {
  for (const p of ['/api/guide', '/api/plantings', '/api/harvests', '/api/discards', '/api/yield', '/api/crops']) {
    assert.equal((await call(null, 'GET', p)).status, 401)
  }
})

test('yield is stored per user, weighted, and isolated', async () => {
  const a = await mkUser('a'); const b = await mkUser('b')
  const p = await call(a, 'POST', '/api/plantings', { crop_id: cropId, sown_on: '2026-11-01', trays: 4, seed_g_per_tray: 30 })
  assert.equal(p.status, 201)
  assert.equal((await call(a, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-08', trays: 1, yield_g: 100 })).status, 201)
  assert.equal((await call(a, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-10', trays: 3, yield_g: 500 })).status, 201)
  assert.equal((await call(a, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-10', trays: 1, yield_g: 1 })).status, 409)
  assert.equal((await call(a, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-10-01', trays: 1, yield_g: 1 })).status, 400)

  const y = await call(a, 'GET', '/api/yield')
  assert.equal(y.yield.length, 1)
  assert.equal(Number(y.yield[0].avg_yield_g_per_tray), 150)        // 600 g / 4 trays
  assert.equal(Number(y.yield[0].avg_days_to_harvest), 8)           // mean(7, 9)
  assert.equal(y.yield[0].harvest_count, 2)

  assert.equal((await call(b, 'GET', '/api/yield')).yield.length, 0)
  assert.equal((await call(b, 'GET', '/api/plantings')).plantings.length, 0)
  assert.equal((await call(b, 'GET', '/api/harvests')).harvests.length, 0)
  assert.equal((await call(b, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-09', trays: 1, yield_g: 5 })).status, 404)
  assert.equal((await call(b, 'DELETE', `/api/plantings/${p.id}`)).status, 404)

  const hs = (await call(a, 'GET', '/api/harvests')).harvests
  await call(a, 'DELETE', `/api/harvests/${hs.find((h) => h.trays === 3).id}`)
  assert.equal(Number((await call(a, 'GET', '/api/yield')).yield[0].avg_yield_g_per_tray), 100)
  await call(a, 'DELETE', `/api/plantings/${p.id}`)
  assert.equal((await call(a, 'GET', '/api/yield')).yield.length, 0)
})

test('guide is per user and crop list carries no yield', async () => {
  const a = await mkUser('ga'); const b = await mkUser('gb')
  assert.equal((await call(a, 'PUT', `/api/guide/${cropId}`, { seed_g_per_tray: 25, days_to_harvest: 8, notes: 'hi' })).status, 200)
  const g = (u) => call(u, 'GET', '/api/guide').then((r) => r.guide.find((x) => x.crop_id === cropId))
  assert.equal(Number((await g(a)).seed_g_per_tray), 25)
  assert.equal((await g(b)).has_entry, false)
  assert.equal((await call(a, 'PUT', `/api/guide/${cropId}`, { seed_g_per_tray: -1 })).status, 400)
  const crops = await call(a, 'GET', '/api/crops')
  assert.ok(!Object.keys(crops.crops[0]).some((k) => k.includes('yield') || k.startsWith('avg_')))
})

test('seed batches: usage, left, trays left, dates, link validation and isolation', async () => {
  const a = await mkUser('sa'); const b = await mkUser('sb')
  const mk = await call(a, 'POST', '/api/seed-batches', {
    batch_ref: 'LOT-1', crop_id: cropId, crop_name: 'Grow Test Crop', supplier: 'Test Seeds', product_url: 'https://example.test/seed',
    purchased_on: '2026-10-01', bought_g: 500, cost: 25 })
  assert.equal(mk.status, 201)
  const get = async (u = a) => (await call(u, 'GET', '/api/seed-batches')).batches.find((x) => x.id === mk.id)
  let r = await get()
  assert.equal(r.status, 'WAITING TO START')
  assert.equal(r.left_g, 500)
  assert.equal(r.start_used_on, null)
  assert.equal(r.cost_per_g, 0.05)

  // bad input
  assert.equal((await call(a, 'POST', '/api/seed-batches', { batch_ref: 'LOT-1', crop_name: 'X' })).status, 409)   // duplicate ref
  assert.equal((await call(a, 'POST', '/api/seed-batches', { batch_ref: 'L2', crop_name: 'X', product_url: 'javascript:alert(1)' })).status, 400)
  assert.equal((await call(a, 'POST', '/api/seed-batches', { batch_ref: 'L3', crop_name: 'X', tracking: 'nope' })).status, 400)
  assert.equal((await call(a, 'POST', '/api/seed-batches', { crop_name: 'X' })).status, 400)

  // another user's batch cannot be used
  assert.equal((await call(b, 'POST', '/api/plantings', { crop_id: cropId, sown_on: '2026-11-01', trays: 1, seed_batch_id: mk.id })).status, 400)
  assert.equal((await call(b, 'GET', '/api/seed-batches')).batches.length, 0)
  assert.equal((await call(b, 'PATCH', `/api/seed-batches/${mk.id}`, { notes: 'x' })).status, 404)
  assert.equal((await call(b, 'DELETE', `/api/seed-batches/${mk.id}`)).status, 404)

  // two plantings use it: 4x30 g and 2x30 g = 180 g; a use starts a waiting bag
  await call(a, 'PUT', `/api/guide/${cropId}`, { seed_g_per_tray: 30 })
  const p1 = await call(a, 'POST', '/api/plantings', { crop_id: cropId, sown_on: '2026-11-02', trays: 4, seed_g_per_tray: 30, seed_batch_id: mk.id })
  assert.equal(p1.status, 201)
  await call(a, 'POST', '/api/plantings', { crop_id: cropId, sown_on: '2026-11-09', trays: 2, seed_batch_id: String(mk.id) })   // rate falls back to guide
  r = await get()
  assert.equal(r.status, 'TRACKING')
  assert.equal(r.used_g, 180)
  assert.equal(r.left_g, 320)
  assert.equal(r.trays_sown, 6)
  assert.equal(r.trays_left, 10)                       // 320 g / 30 g per tray, floored
  assert.equal(r.start_used_on, '2026-11-02')
  assert.equal(r.end_used_on, null)
  assert.equal((await call(a, 'GET', '/api/plantings')).plantings.find((p) => p.id === p1.id).seed_batch_ref, 'LOT-1')

  // grams used before logging count, and exhausting the bag sets the end date
  assert.equal((await call(a, 'PATCH', `/api/seed-batches/${mk.id}`, { used_before_g: 320 })).status, 200)
  r = await get()
  assert.equal(r.status, 'FINISHED')
  assert.equal(r.left_g, 0)
  assert.equal(r.trays_left, 0)
  assert.equal(r.end_used_on, '2026-11-09')

  // overrides win; end before start is rejected
  assert.equal((await call(a, 'PATCH', `/api/seed-batches/${mk.id}`, { start_used_on: '2026-10-20', end_used_on: '2026-10-01' })).status, 400)
  assert.equal((await call(a, 'PATCH', `/api/seed-batches/${mk.id}`, { start_used_on: '2026-10-20' })).status, 200)
  assert.equal((await get()).start_used_on, '2026-10-20')

  // ignored shows no balance
  await call(a, 'PATCH', `/api/seed-batches/${mk.id}`, { tracking: 'ignored' })
  r = await get()
  assert.equal(r.status, 'IGNORED'); assert.equal(r.left_g, null)

  // deleting a batch unlinks its plantings but keeps them
  assert.equal((await call(a, 'DELETE', `/api/seed-batches/${mk.id}`)).status, 200)
  const ps = (await call(a, 'GET', '/api/plantings')).plantings
  assert.equal(ps.length, 2)
  assert.ok(ps.every((p) => p.seed_batch_id === null))
})

test('seed batch trays left prefers the batch’s own seed rate', async () => {
  const a = await mkUser('sr')
  const mk = await call(a, 'POST', '/api/seed-batches', { batch_ref: 'R1', crop_name: 'Anything', bought_g: 1000, tracking: 'tracking', used_before_g: 250, seed_g_per_tray: 50 })
  assert.equal(mk.status, 201)
  const r = (await call(a, 'GET', '/api/seed-batches')).batches[0]
  assert.equal(r.left_g, 750); assert.equal(r.trays_left, 15); assert.equal(r.start_used_on, null)
  assert.equal((await call(a, 'PATCH', `/api/seed-batches/${mk.id}`, { seed_g_per_tray: 0 })).status, 400)
})

test('discards: failed trays are accounted for, cannot exceed the sown trays, and show as a loss rate', async () => {
  const a = await mkUser('da'); const b = await mkUser('db')
  const p = await call(a, 'POST', '/api/plantings', { crop_id: cropId, sown_on: '2026-11-01', trays: 5 })
  assert.equal((await call(a, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-08', trays: 3, yield_g: 600 })).status, 201)
  const d = await call(a, 'POST', '/api/discards', { planting_id: p.id, discarded_on: '2026-11-07', trays: 1, reason: 'mould' })
  assert.equal(d.status, 201)
  let pl = (await call(a, 'GET', '/api/plantings')).plantings.find((x) => x.id === p.id)
  assert.equal(pl.trays_discarded, 1); assert.equal(pl.trays_remaining, 1)
  assert.equal((await call(a, 'POST', '/api/discards', { planting_id: p.id, trays: 2 })).status, 409)               // only 1 left
  assert.equal((await call(a, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-09', trays: 2, yield_g: 1 })).status, 409)
  assert.equal((await call(a, 'POST', '/api/discards', { planting_id: p.id, trays: 1, reason: 'cosmic rays' })).status, 400)
  assert.equal((await call(a, 'POST', '/api/discards', { planting_id: p.id, discarded_on: '2026-10-01', trays: 1 })).status, 400)
  const y = await call(a, 'GET', '/api/yield')
  assert.equal(y.losses[0].trays_discarded, 1); assert.equal(y.losses[0].loss_pct, 20)
  assert.equal(Number(y.yield[0].avg_yield_g_per_tray), 200)                          // failures do not drag the average down
  // the database refuses too, whatever route the rows come through
  await assert.rejects(pool.query('insert into discards (user_id, planting_id, discarded_on, trays) values ($1,$2,$3,9)', [a.id, p.id, '2026-11-09']), /left to account for/)
  // another user can't see, add to or remove them
  assert.equal((await call(b, 'GET', '/api/discards')).discards.length, 0)
  assert.equal((await call(b, 'POST', '/api/discards', { planting_id: p.id, trays: 1 })).status, 404)
  assert.equal((await call(b, 'DELETE', `/api/discards/${d.id}`)).status, 404)
  assert.equal((await call(a, 'PATCH', `/api/discards/${d.id}`, { trays: 2 })).status, 200)
  assert.equal((await call(a, 'PATCH', `/api/plantings/${p.id}`, { trays: 4 })).status, 409)                      // 3 harvested + 2 discarded > 4
  assert.equal((await call(a, 'DELETE', `/api/discards/${d.id}`)).status, 200)
})

test('seed batch linked to a cost-sheet purchase takes its size and price from it', async () => {
  const a = await mkUser('pl')
  const item = (await pool.query("insert into cost_items (user_id,name,kind,unit,category) values ($1,'Radish seed','consumable','g','seed') returning id", [a.id])).rows[0].id
  const kg = (await pool.query("insert into cost_items (user_id,name,kind,unit) values ($1,'Bag','consumable','each') returning id", [a.id])).rows[0].id
  const pu = (await pool.query("insert into purchases (user_id,item_id,supplier,purchased_on,price_paid,pack_size) values ($1,$2,'Seeds Ltd','2026-10-05',22,1000) returning id", [a.id, item])).rows[0].id
  const bag = (await pool.query("insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,'2026-10-05',2,1) returning id", [a.id, kg])).rows[0].id
  const mk = await call(a, 'POST', '/api/seed-batches', { batch_ref: 'LINKED', crop_name: 'Radish', purchase_id: pu, bought_g: 5, cost: 999 })
  assert.equal(mk.status, 201)
  const r = (await call(a, 'GET', '/api/seed-batches')).batches.find((x) => x.id === mk.id)
  assert.equal(r.bought_g, 1000); assert.equal(r.cost, 22); assert.equal(r.cost_per_g, 0.022)    // typed values ignored: one source of truth
  assert.equal(r.supplier, 'Seeds Ltd'); assert.equal(r.purchased_on, '2026-10-05')
  assert.equal((await call(a, 'POST', '/api/seed-batches', { batch_ref: 'BAD', crop_name: 'x', purchase_id: bag })).status, 400)   // not in grams
  const b = await mkUser('pl2')
  assert.equal((await call(b, 'POST', '/api/seed-batches', { batch_ref: 'STEAL', crop_name: 'x', purchase_id: pu })).status, 400)  // someone else's purchase
})
