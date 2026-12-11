import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// A crop with its own sowing day is planned on that weekday, so one sowing covers the week's deliveries instead of one per delivery.
let u, crop
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const plan = async () => ok(await call(u, 'GET', '/api/forecast?from=2027-05-05&to=2027-05-07')).items
before(async () => {
  await setup()
  crop = await mkCatalogueCrop('sd-fennel', { name: 'Sd Fennel' })
  u = await mkUser('sow-day')
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'SD Cafe', order_pattern: 'random' }), 201).id
  const p = ok(await call(u, 'POST', '/api/products', { name: 'SD Fennel', crops: [{ crop_id: crop, grams: 10 }], default_price: 3 }), 201).id
  for (const d of ['2027-05-05', '2027-05-06', '2027-05-07']) ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: d, lines: [{ product_id: p, qty_ordered: 1 }] }), 201)
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { days_to_harvest: 19, est_yield_g_per_tray: 80 }))
})
after(teardown)

test('without a sowing day each delivery gets its own tray', async () => {
  assert.deepEqual((await plan()).map((i) => [i.sow_by, i.trays_to_sow]), [['2027-04-16', 1], ['2027-04-17', 1], ['2027-04-18', 1]])
})

test('with a sowing day the week is one sowing, and other guide changes keep the day', async () => {
  assert.equal((await call(u, 'PATCH', `/api/guide/${crop}`, { sow_day: 8 })).status, 400)
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { sow_day: 1 }))                      // Monday
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { soak_hours: 8 }))
  assert.deepEqual((await plan()).map((i) => [i.sow_by, i.trays_to_sow, i.grams_needed]), [['2027-04-12', 1, 30]])
})
