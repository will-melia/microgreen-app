// Pausing a customer, deleting one standing delivery, payments for chosen invoices, harvesting from the shelf, seed bags as purchases.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

let pea
const plus = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10)
const day = (n) => plus(new Date().toISOString().slice(0, 10), n)
const dow = (iso) => ((new Date(iso).getUTCDay() + 6) % 7) + 1
before(async () => { await setup(); pea = await mkCatalogueCrop('fix-pea', { name: 'Fix Pea' }) })
after(teardown)

const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
/** A customer with a standing order delivered tomorrow and a week later, and the orders for both. */
async function farm(name) {
  const u = await mkUser(name)
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe', order_pattern: 'mixed' }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 50 }] }), 201).id
  ok(await call(u, 'POST', '/api/standing-orders', { customer_id: cust, weekday: dow(day(1)), valid_from: day(0), lines: [{ product_id: box, qty: 4 }] }), 201)
  const gen = (extra) => call(u, 'POST', '/api/orders/generate', { from: day(1), to: day(8), ...extra })
  const orders = async () => (await call(u, 'GET', '/api/orders?lines=true')).orders
  const pack = async (d) => (await call(u, 'GET', `/api/packing?from=${d}&to=${d}`)).days[0]
  return { u, cust, box, gen, orders, pack }
}

test('pausing a customer takes their coming standing orders off; resuming puts them back', async () => {
  const { u, cust, box, gen, orders, pack } = await farm('pause')
  assert.equal(ok(await gen(), 201).created, 2)
  const oneOff = ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(2), lines: [{ product_id: box, qty_ordered: 1 }] }), 201).id
  const r = ok(await call(u, 'POST', `/api/customers/${cust}/pause`, { paused: true }))
  assert.equal(r.taken_off, 2); assert.equal(r.still_on, 1)
  assert.equal((await orders()).filter((o) => o.status === 'cancelled').length, 2)
  assert.equal((await orders()).find((o) => o.id === oneOff).status, 'confirmed')
  assert.equal(await pack(day(1)), undefined)
  assert.equal(ok(await call(u, 'POST', `/api/customers/${cust}/pause`, { paused: true })).taken_off, 0)      // pressing twice changes nothing
  assert.equal(ok(await gen(), 201).created, 0)
  assert.equal(ok(await call(u, 'POST', `/api/customers/${cust}/pause`, { paused: false })).put_back, 2)
  assert.ok((await orders()).every((o) => o.status === 'confirmed'))
  assert.equal((await pack(day(1))).products[0].qty, 4)

  // one the user cancelled, or has already invoiced, is not touched by pausing
  const [a, b] = (await orders()).filter((o) => o.source === 'rota' && o.delivery_date <= day(8))
  ok(await call(u, 'PATCH', `/api/orders/${a.id}`, { status: 'cancelled' }))
  ok(await call(u, 'POST', `/api/orders/${b.id}/invoice`))
  assert.equal(ok(await call(u, 'POST', `/api/customers/${cust}/pause`, { paused: true })).taken_off, 2)      // only the two later ones
  assert.equal((await orders()).find((o) => o.id === b.id).status, 'confirmed')
  ok(await call(u, 'POST', `/api/customers/${cust}/pause`, { paused: false }))
  assert.equal((await orders()).find((o) => o.id === a.id).status, 'cancelled')
  const other = await mkUser('pause2')
  assert.equal((await call(other, 'POST', `/api/customers/${cust}/pause`, { paused: true })).status, 404)
})

test('editing or deleting one standing delivery changes only that one, and packing follows', async () => {
  const { u, cust, gen, orders, pack } = await farm('oneoff')
  assert.equal((await pack(day(1))).products[0].qty, 4)                     // already an order, with nothing pressed
  const [late, soon] = (await orders()).filter((o) => o.delivery_date <= day(8))
  assert.equal(soon.delivery_date, day(1))
  ok(await call(u, 'PUT', `/api/orders/${soon.id}`, { lines: [{ id: soon.lines[0].id, qty_ordered: 9 }] }))
  assert.equal((await pack(day(1))).products[0].qty, 9); assert.equal((await pack(day(8))).products[0].qty, 4)
  ok(await call(u, 'DELETE', `/api/orders/${soon.id}`))
  assert.equal(await pack(day(1)), undefined)                              // gone, and not listed as "not created yet"
  const again = ok(await gen(), 201)
  assert.equal(again.created, 0); assert.equal(again.skipped_deleted, 1); assert.equal(again.skipped_existing, 1)
  const near = (await orders()).filter((o) => o.delivery_date <= day(8))
  assert.equal(near.length, 1); assert.equal(near[0].id, late.id)
  assert.equal((await call(u, 'GET', '/api/rota')).items[0].qty, 4)        // the standing order itself is unchanged
  // brought back on purpose
  assert.equal(ok(await gen({ include_deleted: true }), 201).created, 1)

})

test('a payment pays the oldest first, in part if need be, or only the invoices picked', async () => {
  const { u, cust, box } = await farm('pay')
  const mk = async (d, qty) => ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(d), lines: [{ product_id: box, qty_ordered: qty, unit_price: 5 }] }), 201).id
  const a = await mk(-30, 4), b = await mk(-20, 4), c = await mk(-10, 4)                                 // £20 each
  const pay = (body) => call(u, 'POST', `/api/customers/${cust}/payments`, body)
  assert.deepEqual(ok(await pay({ amount: 30 }), 201).payments.map((p) => [p.order_id, p.amount, p.still_owed]), [[a, 20, 0], [b, 10, 10]])
  assert.deepEqual(ok(await pay({ amount: 15, order_ids: [c] }), 201).payments.map((p) => [p.order_id, p.amount, p.still_owed]), [[c, 15, 5]])
  assert.equal((await pay({ amount: 10, order_ids: [c] })).status, 409)                                   // more than that invoice
  assert.equal((await pay({ amount: 1, order_ids: [a] })).status, 409)                                    // already paid
  assert.equal((await pay({ amount: 1, order_ids: 'x' })).status, 400)
  assert.deepEqual(ok(await pay({ amount: 15, order_ids: [] }), 201).payments.map((p) => [p.order_id, p.amount]), [[b, 10], [c, 5]])
  assert.equal((await call(u, 'GET', '/api/receivables')).count, 0)
})

test('picked invoices are paid and the older ones stay owed', async () => {
  const { u, cust, box } = await farm('pick')
  const mk = async (d, qty) => ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(d), lines: [{ product_id: box, qty_ordered: qty, unit_price: 5 }] }), 201).id
  const a = await mk(-30, 4), b = await mk(-20, 2), c = await mk(-10, 3), d = await mk(-5, 1)
  const r = ok(await call(u, 'POST', `/api/customers/${cust}/payments`, { amount: 20, order_ids: [d, c], method: 'cash', paid_on: day(-1) }), 201)
  assert.deepEqual(r.payments.map((p) => [p.order_id, p.amount, p.still_owed]), [[c, 15, 0], [d, 5, 0]])
  assert.deepEqual(ok(await call(u, 'GET', '/api/receivables')).items.map((x) => [x.id, x.balance_owed]), [[a, 20], [b, 10]])
})

test('harvesting some trays from the shelf, with the weight now or later', async () => {
  const u = await mkUser('shelf')
  const p = ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-8), trays: 5 }), 201).id
  const one = async () => (await call(u, 'GET', '/api/plantings')).plantings.find((x) => x.id === p)
  const list = async () => (await call(u, 'GET', '/api/harvests')).harvests
  const h = ok(await call(u, 'POST', '/api/harvests', { planting_id: p, harvested_on: day(0), trays: 2 }), 201).id
  assert.equal((await one()).trays_remaining, 3); assert.equal((await one()).trays_unweighed, 0)
  assert.equal((await list())[0].automatic, false); assert.equal((await call(u, 'GET', '/api/yield')).yield.length, 0)
  assert.equal((await call(u, 'POST', '/api/harvests', { planting_id: p, harvested_on: day(0), trays: 4 })).status, 409)
  // correcting the growing time or the sowing never undoes a harvest somebody did; only the rest is automatic
  ok(await call(u, 'PATCH', `/api/guide/${pea}`, { days_to_harvest: 5 }))
  assert.equal((await one()).trays_remaining, 0); assert.equal((await one()).trays_unweighed, 3)
  ok(await call(u, 'PATCH', `/api/guide/${pea}`, { days_to_harvest: 20 }))
  assert.equal((await one()).trays_remaining, 3)
  ok(await call(u, 'PATCH', `/api/plantings/${p}`, { notes: 'x' }))
  assert.equal((await list()).length, 1)
  // weighed later
  ok(await call(u, 'PATCH', `/api/harvests/${h}`, { trays: 1, yield_g: 300 }))
  assert.equal(Number((await call(u, 'GET', '/api/yield')).yield[0].avg_yield_g_per_tray), 300)
  ok(await call(u, 'DELETE', `/api/harvests/${h}`))
  assert.equal((await one()).auto_harvest, true); assert.equal((await one()).trays_remaining, 5)
})

test('seed bags that were never recorded as purchases can all be counted in the costs', async () => {
  const u = await mkUser('bags')
  const bag = (ref, on, cost, extra) => call(u, 'POST', '/api/seed-batches', { batch_ref: ref, crop_id: pea, crop_name: 'Pea', purchased_on: on, bought_g: 1000, cost, ...extra })
  ok(await bag('new', day(-2), 30), 201); ok(await bag('old', day(-40), 10), 201); ok(await bag('noprice', day(-1), ''), 201)
  const item = async () => (await call(u, 'GET', '/api/costs/items')).items.find((i) => i.category === 'seed')
  assert.equal(await item(), undefined)
  assert.equal(ok(await call(u, 'POST', '/api/seed-batches/record-purchases')).count, 2)
  assert.equal(Number((await item()).unit_cost), 0.03)                                                    // the newest price wins
  assert.equal(ok(await call(u, 'POST', '/api/seed-batches/record-purchases')).count, 0)
  const rows = (await call(u, 'GET', '/api/seed-batches')).batches
  assert.equal(rows.find((b) => b.batch_ref === 'new').cost, 30)
  // a new purchase moves the cost item straight away
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: (await item()).id, purchased_on: day(0), price_paid: 50, pack_size: 1000 }), 201)
  assert.equal(Number((await item()).unit_cost), 0.05)
})

test('one shelf tile can stand for several sowings: harvesting takes trays from each and shares out the weight', async () => {
  const u = await mkUser('tile')
  const sow = async (trays, notes, on = day(-9)) => ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: on, trays, notes }), 201).id
  const ids = [await sow(1, 'a'), await sow(2, 'b'), await sow(1, 'c')]
  const left = async () => { const r = (await call(u, 'GET', '/api/plantings')).plantings; return ids.map((i) => r.find((p) => p.id === i).trays_remaining) }
  const harvest = (trays, yield_g, planting_ids = ids) => call(u, 'POST', '/api/harvests', { planting_ids, harvested_on: day(0), trays, yield_g })
  assert.equal(ok(await harvest(2, 301), 201).ids.length, 2)
  assert.deepEqual(await left(), [0, 1, 1])
  const rows = (await call(u, 'GET', '/api/harvests')).harvests
  assert.equal(rows.reduce((a, h) => a + Number(h.yield_g), 0), 301)
  assert.equal((await harvest(3, null)).status, 409)                         // more than is left: nothing is written
  assert.deepEqual(await left(), [0, 1, 1])
  ok(await harvest(2, null), 201)
  assert.deepEqual(await left(), [0, 0, 0])
  assert.equal((await harvest(1, null, [])).status, 400)
  // sowings from different days go oldest first; another crop, or a day before one of them was sown, is refused
  const late = await sow(1, 'd', day(-8)), early = await sow(1, 'e', day(-10))
  const r = ok(await harvest(1, null, [late, early]), 201)
  assert.equal((await call(u, 'GET', '/api/harvests')).harvests.find((h) => h.id === r.id).planting_id, early)
  assert.equal((await call(u, 'POST', '/api/harvests', { planting_ids: [late, early], harvested_on: day(-9), trays: 1 })).status, 400)
  const other_crop = ok(await call(u, 'POST', '/api/plantings', { crop_id: await mkCatalogueCrop('tile-radish'), sown_on: day(-8), trays: 1 }), 201).id
  assert.equal((await harvest(1, null, [late, other_crop])).status, 400)
  const other = await mkUser('tile2')
  assert.equal((await call(other, 'POST', '/api/harvests', { planting_ids: ids, harvested_on: day(0), trays: 1 })).status, 404)
})
