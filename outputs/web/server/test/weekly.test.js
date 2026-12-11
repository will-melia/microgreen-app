import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

let u, other, radish, pea, cafe, shop
before(async () => {
  await setup()
  radish = await mkCatalogueCrop('wk-radish', { name: 'Wk Radish' })
  pea = await mkCatalogueCrop('wk-pea', { name: 'Wk Pea', category: 'legume' })
  u = await mkUser('weekly'); other = await mkUser('weekly-other')
  cafe = (await call(u, 'POST', '/api/customers', { name: 'Cafe' })).id
  shop = (await call(u, 'POST', '/api/customers', { name: 'Shop' })).id
})
after(teardown)

const order = (customer_id, delivery_date, lines, extra = {}) => call(u, 'POST', '/api/orders', { customer_id, delivery_date, lines, ...extra })

test('weekly sales: Monday weeks, by customer and by crop, returns and delivery charges counted, drafts and other users left out', async () => {
  // 2026-11-02 is a Monday. Week 1 = 2 Nov..8 Nov, week 2 = 9 Nov..15 Nov.
  await order(cafe, '2026-11-02', [{ crop_id: radish, qty_ordered: 10, unit_price: 3 }])                           // Mon, 30
  const o2 = await order(shop, '2026-11-08', [{ crop_id: radish, qty_ordered: 5, unit_price: 3 }, { crop_id: pea, qty_ordered: 2, unit_price: 4 }], { delivery_charge: 2 })   // Sun, 15+8+2 = 25
  await order(cafe, '2026-11-09', [{ crop_id: pea, qty_ordered: 4, unit_price: 4 }])                               // next Monday, 16
  await order(cafe, '2026-11-04', [{ crop_id: pea, qty_ordered: 9, unit_price: 4 }], { status: 'draft' })          // draft: not counted
  await call(u, 'POST', `/api/orders/${o2.order.id}/payments`, { amount: 10 })
  const radishLine = o2.order.lines.find((l) => l.crop_id === radish)
  await call(u, 'POST', `/api/orders/${o2.order.id}/deliver`, { lines: [{ id: radishLine.id, qty_delivered: 5, qty_returned: 1 }] })   // 4 radish sold -> 12+8+2 = 22

  const r = await call(u, 'GET', '/api/sales/weekly?from=2026-11-01&to=2026-11-30')
  assert.equal(r.status, 200, JSON.stringify(r))
  assert.deepEqual(r.weeks.map((w) => w.week_start), ['2026-11-09', '2026-11-02'])                                      // newest first
  const [w2, w1] = r.weeks
  close(w1.revenue, 30 + 22); assert.equal(w1.orders, 2); close(w1.delivery_charges, 2); close(w1.paid, 10); close(w1.balance_owed, 52 - 10)
  close(w2.revenue, 16); assert.equal(w2.orders, 1)
  close(r.total_revenue, 68)
  assert.deepEqual(w1.customers.map((c) => c.customer_name), ['Cafe', 'Shop'])                                          // biggest first
  const rad = w1.crops.find((c) => c.crop_name === 'Wk Radish')
  assert.equal(rad.items_sold, 14); close(rad.revenue, 42); assert.equal(rad.customers, 2)                              // delivery charge is not a crop sale
  close(w1.crops.reduce((a, c) => a + c.revenue, 0) + w1.delivery_charges, w1.revenue)                                   // crops + delivery = week total

  // matches the profit report for the same days
  const p = await call(u, 'GET', '/api/profit?from=2026-11-02&to=2026-11-08')
  close(p.revenue, w1.revenue)

  assert.equal((await call(u, 'GET', '/api/sales/weekly?from=2026-12-01&to=2026-11-01')).status, 400)
  assert.equal((await call(u, 'GET', '/api/sales/weekly?from=nonsense')).status, 400)
  assert.deepEqual((await call(other, 'GET', '/api/sales/weekly?from=2026-11-01&to=2026-11-30')).weeks, [])              // someone else sees none of it
})

test('weekly sales stop at `to`, and a receipt line is money but not a thing sold', async () => {
  const solo = await mkUser('weekly-receipt')
  const who = (await call(solo, 'POST', '/api/customers', { name: 'Imported' })).id
  const add = (delivery_date, lines) => call(solo, 'POST', '/api/orders', { customer_id: who, delivery_date, lines })
  await add('2026-11-02', [{ crop_id: radish, qty_ordered: 1, unit: 'receipt', unit_price: 12 }])
  await add('2026-11-03', [{ crop_id: pea, qty_ordered: 3, unit_price: 4 }])
  await add('2026-11-06', [{ crop_id: pea, qty_ordered: 5, unit_price: 4 }])          // later that week than `to`
  const r = await call(solo, 'GET', '/api/sales/weekly?from=2026-11-04&to=2026-11-04')
  assert.equal(r.status, 200, JSON.stringify(r))
  const [w] = r.weeks
  assert.equal(w.orders, 2); close(w.revenue, 24); close(w.unitemised_revenue, 12); assert.equal(w.items_sold, 3)
  assert.deepEqual(w.crops.map((c) => c.crop_name), ['Wk Pea'])
  const pack = await call(solo, 'GET', '/api/packing?from=2026-11-02&to=2026-11-02')
  assert.deepEqual(pack.days[0].orders[0].lines, [])
})
