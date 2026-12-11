// A visit to a sale-or-return shop: what was left, what sold, what came back, what is left now.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, todayIso } from '../dates.js'

const today = todayIso()
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
const key = () => `test-${Math.random().toString(36).slice(2)}-${Date.now()}`
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('shop-pea') })
after(teardown)

async function shop(name) {
  const u = await mkUser(name)
  const small = ok(await call(u, 'POST', '/api/products', { name: 'Small punnet', default_price: 3, crops: [{ crop_id: pea, grams: 30 }] }), 201).id
  const c = ok(await call(u, 'POST', '/api/customers', { name: 'Corner Shop', terms: 'sale_and_return' }), 201).id
  const visit = (body, k = key()) => call(u, 'POST', `/api/shops/${c}/visit`, { key: k, ...body })
  const drops = async () => ok(await call(u, 'GET', `/api/shops/${c}`)).drops
  const orders = async () => ok(await call(u, 'GET', '/api/orders?lines=true')).orders
  const order = async (id) => (await orders()).find((o) => o.id === id)
  return { u, c, small, visit, drops, orders, order }
}

test('ten left, six sold, four collected, eight dropped: six are billed and eight are planned', async () => {
  const { u, small, visit, drops, orders, order } = await shop('shop-visit')
  const first = ok(await visit({ date: addDays(today, -14), fresh: { lines: [{ product_id: small, qty: 10 }] } }), 201).fresh_id
  let o = await order(first)
  assert.deepEqual([o.status, o.shop_stock, o.shop_left, o.balance_owed], ['draft', true, true, 0])
  const line = (await drops())[0].lines[0]
  assert.deepEqual([line.left, line.sold, line.collected, line.price], [10, null, null, 3])

  const wrong = await visit({ drop_id: first, counts: [{ line_id: line.id, sold: 6, collected: 5 }] })
  assert.equal(wrong.status, 400)

  const next = addDays(today, 3), k = key()
  const body = { drop_id: first, counts: [{ line_id: line.id, sold: 6, collected: 4 }], fresh: { date: next, lines: [{ product_id: small, qty: 8 }] } }
  const saved = ok(await visit(body, k), 201)
  assert.equal(saved.bill.total, 18)
  const again = ok(await visit(body, k))
  assert.equal(again.repeated, true)
  assert.equal((await orders()).length, 3, 'the drop, its bill and the fresh drop, once each')
  assert.equal((await visit(body)).status, 409, 'the same visit typed again does not leave a second drop')

  const bill = await order(saved.bill.id), fresh = await order(saved.fresh_id)
  assert.deepEqual([bill.status, bill.total, bill.balance_owed, bill.lines[0].qty_ordered], ['delivered', 18, 18, 6])
  assert.deepEqual([fresh.status, fresh.shop_left, fresh.lines[0].qty_ordered, fresh.balance_owed], ['draft', false, 8, 0])

  // only the eight are to be grown and packed; the bill is money, not boxes
  const pack = ok(await call(u, 'GET', `/api/packing?from=${today}&to=${next}`)).days
  assert.deepEqual(pack.map((d) => [d.date, d.products[0]?.qty]), [[next, 8]])

  // a correction changes the same bill
  const fixed = ok(await visit({ drop_id: first, counts: [{ line_id: line.id, sold: 5 }] }), 201)
  assert.deepEqual([fixed.bill.id, fixed.bill.total], [saved.bill.id, 15])
  assert.equal((await orders()).length, 3)

  const ref = ok(await call(u, 'POST', `/api/orders/${saved.bill.id}/invoice`, {})).order.invoice_ref
  const blocked = await visit({ drop_id: first, counts: [{ line_id: line.id, sold: 7 }] })
  assert.equal(blocked.status, 409)
  assert.equal((await drops()).find((d) => d.id === first).lines[0].sold, 5, 'a refused correction changes nothing')
  ok(await visit({ drop_id: first, counts: [{ line_id: line.id, sold: 7 }], change_invoiced: true }), 201)
  o = await order(saved.bill.id)
  assert.deepEqual([o.invoice_ref, o.total], [ref, 21])

  // paid money is not quietly turned into an overpayment, and a billed drop cannot be removed or called sold
  ok(await call(u, 'POST', `/api/orders/${saved.bill.id}/payments`, { amount: 21 }), 201)
  assert.equal((await visit({ drop_id: first, counts: [{ line_id: line.id, sold: 2 }], change_invoiced: true })).status, 409)
  assert.equal((await call(u, 'DELETE', `/api/orders/${first}`)).status, 409)
  assert.equal((await call(u, 'PATCH', `/api/orders/${first}`, { status: 'delivered' })).status, 409)
  assert.equal((await call(u, 'PATCH', `/api/orders/${saved.fresh_id}`, { status: 'confirmed' })).status, 409)
})

test('nothing sold bills nothing, and a count not made yet stays open', async () => {
  const { small, visit, drops, orders } = await shop('shop-zero')
  const zero = ok(await visit({ date: addDays(today, -14), fresh: { lines: [{ product_id: small, qty: 10 }] } }), 201).fresh_id
  const l1 = (await drops())[0].lines[0]
  const r = ok(await visit({ drop_id: zero, counts: [{ line_id: l1.id, sold: 0 }] }), 201)
  assert.deepEqual([r.bill, r.open], [null, 0])
  assert.equal((await drops())[0].lines[0].collected, 10)
  assert.equal((await orders()).length, 1)

  const open = ok(await visit({ date: addDays(today, -7), fresh: { lines: [{ product_id: small, qty: 5 }] } }), 201).fresh_id
  const l2 = (await drops()).find((d) => d.id === open).lines[0]
  const u1 = ok(await visit({ drop_id: open, counts: [{ line_id: l2.id }] }), 201)
  assert.deepEqual([u1.bill, u1.open], [null, 1])
  const d = (await drops()).find((x) => x.id === open)
  assert.deepEqual([d.lines[0].sold, d.lines[0].collected, d.open], [null, null, 1])
  // later, only the collected number is known: sold follows from it
  const u2 = ok(await visit({ drop_id: open, counts: [{ line_id: l2.id, collected: 2 }] }), 201)
  assert.equal(u2.bill.total, 9)
  // and taking the count back removes a bill nobody has seen
  const u3 = ok(await visit({ drop_id: open, counts: [{ line_id: l2.id }] }), 201)
  assert.equal(u3.bill, null)
  assert.equal((await orders()).length, 2)
})

test('an imported stock record can be counted without changing what it says, and is not billed unless asked', async () => {
  const { u, c, small, visit, drops, order } = await shop('shop-import')
  const day = addDays(today, -60)
  const made = ok(await call(u, 'POST', '/api/orders', { customer_id: c, delivery_date: day, status: 'draft', notes: 'Historic shop stock record from Corner spreadsheet', lines: [{ product_id: small, qty_ordered: 3, unit_price: 0, notes: 'row 115: 3 placed, unknown sold' }] }), 201).id
  await as(u).q('update order_lines set qty_delivered = qty_ordered where order_id = $1 and user_id = $2', [made, u.id])
  const d = (await drops())[0]
  assert.deepEqual([d.id, d.imported, d.lines[0].left, d.lines[0].sold, d.bill], [made, true, 3, null, null])
  const before = await order(made)
  assert.equal((await visit({ drop_id: made, counts: [{ line_id: d.lines[0].id, left: 4, sold: 1 }], bill: false })).status, 409)
  const r = ok(await visit({ drop_id: made, counts: [{ line_id: d.lines[0].id, sold: 2 }], bill: false }), 201)
  assert.equal(r.bill, null)
  const after = await order(made)
  assert.deepEqual([after.status, after.delivery_date, after.notes, after.total, after.balance_owed], [before.status, before.delivery_date, before.notes, before.total, 0])
  assert.deepEqual([after.lines[0].qty_ordered, after.lines[0].qty_delivered, after.lines[0].unit_price, after.lines[0].notes, after.lines[0].shop_sold], [3, 3, 0, before.lines[0].notes, 2])
  assert.equal((await drops())[0].lines[0].collected, 1)

  const other = await mkUser('shop-import-other')
  assert.equal((await call(other, 'GET', `/api/shops/${c}`)).status, 404)
  assert.equal((await call(other, 'POST', `/api/shops/${c}/visit`, { key: key(), drop_id: made, counts: [] })).status, 404)
})

test('a planned drop is left, not sold, from the delivery buttons', async () => {
  const { u, small, visit, order } = await shop('shop-leave')
  const id = ok(await visit({ fresh: { left: false, lines: [{ product_id: small, qty: 8 }] } }), 201).fresh_id
  const k = key()
  assert.deepEqual(ok(await call(u, 'POST', '/api/deliveries', { key: k, orders: [{ id }] })).delivered, [id])
  let o = await order(id)
  assert.deepEqual([o.status, o.shop_left, o.lines[0].qty_delivered, o.balance_owed], ['draft', true, 8, 0])
  ok(await call(u, 'POST', '/api/undo', { key: k }))
  o = await order(id)
  assert.deepEqual([o.shop_left, o.lines[0].qty_delivered], [false, null])
  // short: six of the eight went
  ok(await call(u, 'POST', `/api/orders/${id}/deliver`, { lines: [{ id: o.lines[0].id, qty_delivered: 6 }] }))
  o = await order(id)
  assert.deepEqual([o.status, o.shop_left, o.lines[0].qty_ordered, o.lines[0].qty_delivered], ['draft', true, 8, 6])
})
