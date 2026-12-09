import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// The day-to-day running of the business: editing orders, invoices, payments, boxes with several greens in them, packing lists,
// and buying seed.
let u, other, radish, pea, mix, shop, random, label, box, plain
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const iso = (n = 0) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const isoDow = (s) => ((new Date(`${s}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
const post = (path, body) => call(u, 'POST', path, body)
const newOrder = async (lines, extra = {}) => ok(await post('/api/orders', { customer_id: random, delivery_date: iso(1), lines, ...extra }), 201).order

before(async () => {
  await setup()
  radish = await mkCatalogueCrop('biz-radish', { name: 'Biz Radish' })
  pea = await mkCatalogueCrop('biz-pea', { name: 'Biz Pea' })
  mix = await mkCatalogueCrop('biz-mix', { name: 'Biz Mix', is_mix: true })
  u = await mkUser('biz'); other = await mkUser('biz-other')
  shop = ok(await post('/api/customers', { name: 'Biz Shop', order_pattern: 'standing' }), 201).id
  random = ok(await post('/api/customers', { name: 'Biz Cafe', order_pattern: 'random' }), 201).id
  label = ok(await post('/api/costs/items', { name: 'Biz label', kind: 'consumable', unit: 'each', category: 'label' }), 201).id
  ok(await call(u, 'PUT', `/api/crops/${mix}/mix`, { components: [{ crop_id: radish, share_pct: 75 }, { crop_id: pea, share_pct: 25 }] }))
  box = ok(await post('/api/products', { name: 'Biz salad box', default_price: 5, crops: [{ crop_id: radish, grams: 40 }, { crop_id: pea, grams: 60 }, { crop_id: mix, grams: 20 }], packaging: [{ item_id: label, qty: 2 }] }), 201).id
  plain = ok(await post('/api/products', { name: 'Biz radish punnet', default_price: 3, crops: [{ crop_id: radish, grams: 50 }] }), 201).id
})
after(teardown)

test('the order list carries each order\'s lines and payments (the screen opens an order from it)', async () => {
  const o = await newOrder([{ product_id: box, qty_ordered: 2 }])
  let row = ok(await call(u, 'GET', '/api/orders?lines=true')).orders.find((x) => x.id === o.id)
  assert.deepEqual(row.payments, [])
  ok(await post(`/api/orders/${o.id}/payments`, { amount: 4, method: 'cash' }), 201)
  row = ok(await call(u, 'GET', '/api/orders?lines=true')).orders.find((x) => x.id === o.id)
  assert.equal(row.lines.length, 1); assert.equal(row.payments.length, 1); close(row.payments[0].amount, 4)
})

test('editing an order saves details and lines together, or not at all', async () => {
  const o = await newOrder([{ product_id: box, qty_ordered: 2 }])
  const line = o.lines[0]
  const e = ok(await call(u, 'PUT', `/api/orders/${o.id}`, {
    delivery_date: iso(3), delivery_charge: 2.5, notes: 'Back door', lines: [{ id: line.id, qty_ordered: 5, unit_price: 4 }, { product_id: plain, qty_ordered: 3, unit_price: '' }] })).order
  assert.equal(e.delivery_date, iso(3)); assert.equal(e.notes, 'Back door'); close(e.total, 5 * 4 + 3 * 3 + 2.5)
  // a bad line undoes everything, including the date
  assert.equal((await call(u, 'PUT', `/api/orders/${o.id}`, { delivery_date: iso(5), lines: [{ id: line.id, qty_ordered: 0 }] })).status, 400)
  assert.equal((await call(u, 'PUT', `/api/orders/${o.id}`, { lines: [] })).status, 400)
  assert.equal(ok(await call(u, 'GET', `/api/orders/${o.id}`)).order.delivery_date, iso(3))
  // leaving a line out removes it; bringing the delivery before the order date moves the order date too
  const g = ok(await call(u, 'PUT', `/api/orders/${o.id}`, { delivery_date: iso(-2), lines: [{ id: line.id, qty_ordered: 5 }] })).order
  assert.equal(g.lines.length, 1); close(g.lines[0].unit_price, 4); assert.equal(g.order_date, iso(-2))
  const twice = await call(u, 'PUT', `/api/orders/${o.id}`, { lines: [{ id: line.id, qty_ordered: 1 }, { product_id: box, qty_ordered: 1, unit_price: 5 }] })
  assert.equal(twice.status, 409); assert.match(twice.error, /twice/)
  assert.equal((await call(other, 'PUT', `/api/orders/${o.id}`, { lines: [{ id: line.id, qty_ordered: 1 }] })).status, 404)
  // returns recorded after the delivery (sale or return)
  ok(await post(`/api/orders/${o.id}/deliver`, {}))
  close(ok(await call(u, 'PUT', `/api/orders/${o.id}`, { lines: [{ id: line.id, qty_ordered: 5, qty_delivered: 5, qty_returned: 2 }] })).order.total, 3 * 4 + 2.5)
  const over = await call(u, 'PUT', `/api/orders/${o.id}`, { lines: [{ id: line.id, qty_ordered: 5, qty_delivered: 5, qty_returned: 9 }] })
  assert.equal(over.status, 400); assert.match(over.error, /return more/)
  // marked delivered by mistake: taking it back forgets the delivered and returned amounts
  const back = ok(await call(u, 'PATCH', `/api/orders/${o.id}`, { status: 'confirmed' })).order
  assert.equal(back.lines[0].qty_delivered, null); close(back.total, 5 * 4 + 2.5)
})

test('invoices: numbers run in order, are never reused, and pressing twice keeps the same one', async () => {
  ok(await call(u, 'PUT', '/api/settings', { invoice_prefix: 'BIZ-', invoice_next_no: 7, payment_details: 'Pay by transfer' }))
  const a = await newOrder([{ product_id: plain, qty_ordered: 1 }]), b = await newOrder([{ product_id: plain, qty_ordered: 1 }], { invoice_ref: 'BIZ-0008' })
  const c = await newOrder([{ product_id: plain, qty_ordered: 1 }]), d = await newOrder([{ product_id: plain, qty_ordered: 1 }], { status: 'draft' })
  const ref = async (o) => ok(await post(`/api/orders/${o.id}/invoice`)).order.invoice_ref
  assert.equal(await ref(a), 'BIZ-0007'); assert.equal(await ref(a), 'BIZ-0007')
  assert.equal(await ref(b), 'BIZ-0008')
  assert.equal(await ref(c), 'BIZ-0009')                                       // 8 was typed by hand, so it is skipped
  assert.equal((await post(`/api/orders/${d.id}/invoice`)).status, 409)
  assert.equal(ok(await call(u, 'GET', '/api/settings')).settings.invoice_next_no, 10)
  assert.equal(ok(await call(u, 'GET', `/api/orders/${a.id}`)).order.invoiced_on, iso())
})

test('payments: no more than is owed; one customer payment clears the oldest orders first', async () => {
  const cust = ok(await post('/api/customers', { name: 'Biz Monthly' }), 201).id
  const mk = async (day) => ok(await post('/api/orders', { customer_id: cust, delivery_date: iso(day), lines: [{ product_id: plain, qty_ordered: 4, unit_price: 3 }] }), 201).order   // 12.00 each
  // a price that starts today does not reach back to an older order: say so, instead of guessing
  const past = await post('/api/orders', { customer_id: cust, delivery_date: iso(-20), lines: [{ product_id: plain, qty_ordered: 4 }] })
  assert.equal(past.status, 400); assert.match(past.error, /its price starts on/)
  const o1 = await mk(-20), o2 = await mk(-13), o3 = await mk(-6)
  const tooMuch = await post(`/api/orders/${o1.id}/payments`, { amount: 120 })
  assert.equal(tooMuch.status, 409); assert.match(tooMuch.error, /12\.00/)
  assert.equal((await post(`/api/customers/${cust}/payments`, { amount: 36.01 })).status, 409)
  const p = ok(await post(`/api/customers/${cust}/payments`, { amount: 20, paid_on: iso(), method: 'bank_transfer' }), 201)
  assert.deepEqual(p.payments.map((x) => [x.order_id, x.amount]), [[o1.id, 12], [o2.id, 8]])
  const owed = async (o) => ok(await call(u, 'GET', `/api/orders/${o.id}`)).order.balance_owed
  close(await owed(o1), 0); close(await owed(o2), 4); close(await owed(o3), 12)
  assert.equal((await call(other, 'POST', `/api/customers/${cust}/payments`, { amount: 1 })).status, 404)
  // a customer with sales cannot be deleted by accident; a new one can
  const del = await call(u, 'DELETE', `/api/customers/${cust}`)
  assert.equal(del.status, 409); assert.match(del.error, /3 orders/)
  const typo = ok(await post('/api/customers', { name: 'Biz Typo' }), 201).id
  ok(await call(u, 'DELETE', `/api/customers/${typo}`))
})

test('packing list: a box with several greens adds up the grams of each, with mixes split into their parts', async () => {
  const day = iso(25)
  await newOrder([{ product_id: box, qty_ordered: 10 }, { product_id: plain, qty_ordered: 2 }], { delivery_date: day })
  await newOrder([{ product_id: box, qty_ordered: 1 }], { delivery_date: day, status: 'draft' })
  const gone = await newOrder([{ product_id: box, qty_ordered: 50 }], { delivery_date: day })
  ok(await call(u, 'PATCH', `/api/orders/${gone.id}`, { status: 'cancelled' }))
  const { days } = ok(await call(u, 'GET', `/api/packing?from=${day}&to=${day}`))
  assert.equal(days.length, 1)
  const g = Object.fromEntries(days[0].crops.map((c) => [c.name, c.grams]))
  close(g['Biz Radish'], 11 * 40 + 11 * 20 * 0.75 + 2 * 50); close(g['Biz Pea'], 11 * 60 + 11 * 20 * 0.25); assert.equal(g['Biz Mix'], undefined)
  assert.deepEqual(days[0].products.map((p) => [p.name, p.qty]), [['Biz radish punnet', 2], ['Biz salad box', 11]])
  assert.equal(days[0].packaging[0].qty, 22)
  assert.equal(days[0].orders.length, 2)
  assert.equal(ok(await call(other, 'GET', `/api/packing?from=${day}&to=${day}`)).days.length, 0)
})

test('standing orders: moving a generated order to another day does not make a second one', async () => {
  const day = iso(9)
  ok(await post('/api/rota', { customer_id: shop, product_id: box, weekday: isoDow(day), qty: 6 }), 201)
  const made = ok(await post('/api/orders/generate', { from: day, to: day }), 201)
  assert.equal(made.created, 1)
  const o = ok(await call(u, 'GET', `/api/orders/${made.orders[0].id}`)).order
  assert.equal(o.lines[0].unit, 'each')
  ok(await call(u, 'PUT', `/api/orders/${o.id}`, { delivery_date: iso(10), lines: [{ id: o.lines[0].id, qty_ordered: 6 }] }))
  assert.equal(ok(await post('/api/orders/generate', { from: day, to: day }), 201).created, 0)
  // a product still on a standing order cannot be retired, or it would keep being ordered
  const r = await call(u, 'PATCH', `/api/products/${box}`, { active: false })
  assert.equal(r.status, 409); assert.match(r.error, /standing order/)
})

test('a box with several greens: its cost to make is every green plus the packaging; allergens come from what is in it', async () => {
  const c1 = ok(await post('/api/crops', { name: 'Biz Mustard', crop_group: 'Mustard', category: 'mustard', allergens: ['mustard'] }), 201).id
  const c2 = ok(await post('/api/crops', { name: 'Biz Celery', crop_group: 'Celery', category: 'herb', allergens: ['celery'] }), 201).id
  ok(await post('/api/costs/purchases', { item_id: label, purchased_on: iso(-5), price_paid: 10, pack_size: 100 }), 201)       // 0.10 each
  // buying seed as a batch is a purchase too, and puts seed in the crop's recipe
  for (const [id, n, cost] of [[c1, 'M1', 10], [c2, 'C1', 20]]) {
    ok(await call(u, 'PUT', `/api/guide/${id}`, { seed_g_per_tray: 20 }))
    ok(await post('/api/seed-batches', { batch_ref: n, crop_id: id, crop_name: n, bought_g: 1000, cost, purchased_on: iso(-5), record_purchase: true }), 201)
    const p = ok(await post('/api/plantings', { crop_id: id, sown_on: iso(-4), trays: 1 }), 201)
    ok(await post('/api/harvests', { planting_id: p.id, harvested_on: iso(), trays: 1, yield_g: 200 }), 201)
  }
  const b = ok(await post('/api/products', { name: 'Biz duo', default_price: 4, crops: [{ crop_id: c1, grams: 50 }, { crop_id: c2, grams: 100 }], packaging: [{ item_id: label, qty: 1 }] }), 201).item
  assert.deepEqual(b.allergens, ['celery', 'mustard'])
  // seed 20 g x 1p = 0.20 a tray / 200 g = 0.1p per g -> 50 g = 0.05; seed 20 g x 2p = 0.40 / 200 g -> 100 g = 0.20; label 0.10
  const cost = ok(await call(u, 'GET', '/api/products/costs')).items.find((x) => x.product_id === b.id)
  assert.deepEqual(cost.missing, []); close(cost.unit_cost, 0.35)
  close((await newOrder([{ product_id: b.id, qty_ordered: 10 }])).profit, 40 - 3.5)

  // correcting the bag's price corrects the purchase it is linked to
  const bag = ok(await call(u, 'GET', '/api/seed-batches')).batches.find((x) => x.batch_ref === 'M1')
  close(bag.cost, 10); assert.ok(bag.purchase_id)
  ok(await call(u, 'PATCH', `/api/seed-batches/${bag.id}`, { cost: 12, bought_g: 1000 }))
  close(ok(await call(u, 'GET', '/api/seed-batches')).batches.find((x) => x.batch_ref === 'M1').cost, 12)
  close(ok(await call(u, 'GET', `/api/costs/purchases/${bag.purchase_id}`)).item.price_paid, 12)
})

test('a refused form says what to do in plain words', async () => {
  const light = ok(await post('/api/costs/items', { name: 'Biz light', kind: 'equipment', unit: 'each' }), 201).id
  const rent = ok(await post('/api/costs/items', { name: 'Biz rent', kind: 'overhead', unit: 'month' }), 201).id
  const cases = [
    ['/api/costs/equipment', { item_id: light, purchased_on: iso(), price_each: 10, method: 'straight_line' }, /how many years/],
    ['/api/costs/equipment', { item_id: light, purchased_on: iso(), price_each: 10, method: 'per_use' }, /how many uses/],
    ['/api/costs/overheads', { item_id: rent, valid_from: iso(), amount: 10 }, /how often/],
    ['/api/costs/recipes', { crop_id: radish, item_id: label }, /amount per tray/],
    ['/api/customers', { name: 'Biz Shop' }, /already have a customer/],
  ]
  for (const [path, body, msg] of cases) { const r = await post(path, body); assert.ok(r.status === 400 || r.status === 409, JSON.stringify(r)); assert.match(r.error, msg) }
})
