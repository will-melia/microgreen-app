import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// Your own estimate of what a tray gives plans the sowing until a harvest has been weighed, and is never mistaken for a weighing.
let u, crop
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const plan = async () => ok(await call(u, 'GET', '/api/forecast?from=2027-05-06&to=2027-05-06'))
before(async () => {
  await setup()
  crop = await mkCatalogueCrop('ye-pea', { name: 'Ye Pea' })
  u = await mkUser('yield-est')
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'YE Cafe', order_pattern: 'random' }), 201).id
  const p = ok(await call(u, 'POST', '/api/products', { name: 'YE Pea', crops: [{ crop_id: crop, grams: 100 }], default_price: 3 }), 201).id
  ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: '2027-05-06', lines: [{ product_id: p, qty_ordered: 10 }] }), 201)
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { days_to_harvest: 10 }))
})
after(teardown)

test('with neither a weighing nor an estimate the trays are unknown', async () => {
  const f = await plan()
  assert.equal(f.items[0].trays_to_sow, null); assert.equal(f.missing.yield.length, 1)
})

test('an estimate plans the trays, marked as an estimate, and is not a logged yield', async () => {
  assert.equal((await call(u, 'PATCH', `/api/guide/${crop}`, { est_yield_g_per_tray: 0 })).status, 400)
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { est_yield_g_per_tray: 170 }))
  const f = await plan()
  assert.equal(f.items[0].trays_to_sow, 6); assert.equal(f.items[0].yield_estimated, true); assert.deepEqual(f.missing.yield, [])   // 1000 / 170
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { soak_hours: 8 }))                                                                // another change keeps it
  const g = ok(await call(u, 'GET', '/api/guide')).guide.find((x) => x.crop_id === crop)
  close(g.est_yield_g_per_tray, 170); assert.equal(g.logged_yield_g_per_tray, null)
  assert.deepEqual(await as(u).q('select * from user_crop_stats'), [])
})

test('an estimate with no growing days is still reported as having no day to sow', async () => {
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { days_to_harvest: null }))
  assert.equal((await plan()).missing.days_to_harvest.length, 1)
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { days_to_harvest: 10 }))
})

test('the first weighed harvest takes over, and the estimate comes back if it is deleted', async () => {
  const sow = ok(await call(u, 'POST', '/api/plantings', { crop_id: crop, sown_on: '2026-06-01', trays: 1 }), 201).id
  const h = ok(await call(u, 'POST', '/api/harvests', { planting_id: sow, harvested_on: '2026-06-11', trays: 1, yield_g: 250 }), 201).id
  let i = (await plan()).items[0]
  assert.equal(i.trays_to_sow, 4); assert.equal(i.yield_estimated, false)
  ok(await call(u, 'DELETE', `/api/harvests/${h}`))
  i = (await plan()).items[0]
  assert.equal(i.trays_to_sow, 6); assert.equal(i.yield_estimated, true)
})
