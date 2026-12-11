import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// A one-off product is typed straight into an order. It counts everywhere a product does, but never joins the product list.
let u, other, radish, cafe, salad
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const order = (date, lines) => call(u, 'POST', '/api/orders', { customer_id: cafe, delivery_date: date, lines })
const oneOffs = () => as(u).q('select id, name from products where one_off order by id')
const listed = async () => ok(await call(u, 'GET', '/api/products')).items.map((p) => p.name)
before(async () => {
  await setup()
  radish = await mkCatalogueCrop('oo-radish', { name: 'Oo Radish' })
  u = await mkUser('one-off'); other = await mkUser('one-off-other')
  cafe = ok(await call(u, 'POST', '/api/customers', { name: 'OO Cafe', order_pattern: 'random' }), 201).id
  salad = ok(await call(u, 'POST', '/api/products', { name: 'OO Salad', crops: [{ crop_id: radish, grams: 40 }], default_price: 3 }), 201).item
})
after(teardown)

test('a one-off is sold on the order but stays out of the product list, and goes when the order goes', async () => {
  const o = ok(await order('2027-04-01', [{ product_id: salad.id, qty_ordered: 2 }, { one_off: { name: ' Wedding tray ', crops: [{ crop_id: radish, grams: 100 }] }, qty_ordered: 3, unit_price: 12.5 }]), 201).order
  const l = o.lines.find((x) => x.one_off)
  assert.equal(l.name, 'Wedding tray'); assert.equal(l.unit, 'each'); close(l.unit_price, 12.5); close(o.lines_total, 43.5)
  assert.equal(o.lines.find((x) => x.product_id === salad.id).one_off, false)

  assert.deepEqual(await listed(), ['OO Salad'])
  assert.deepEqual(ok(await call(u, 'GET', '/api/products?one_off=true')).items.map((p) => [p.id, p.crops[0].grams]), [[l.product_id, 100]])
  assert.deepEqual(ok(await call(u, 'GET', '/api/products/costs')).items.map((p) => p.product_id), [salad.id])
  assert.equal(ok(await call(other, 'GET', '/api/products?one_off=true')).count, 0)

  // what is in it is packed and forecast with everything else: 2 x 40 + 3 x 100
  const pack = ok(await call(u, 'GET', '/api/packing?from=2027-04-01&to=2027-04-01')).days[0]
  close(pack.crops.find((c) => c.crop_id === radish).grams, 380)
  ok(await call(u, 'PUT', `/api/guide/${radish}`, { days_to_harvest: 7 }))
  close(ok(await call(u, 'GET', '/api/forecast?from=2027-04-01&to=2027-04-01')).items.find((i) => i.crop_id === radish).grams_needed, 380)

  ok(await call(u, 'DELETE', `/api/orders/${o.id}`))
  assert.deepEqual(await oneOffs(), [])
  assert.deepEqual(await listed(), ['OO Salad'])                                              // an ordinary product is never cleaned up
})

test('one-off names can repeat, and can match a product you sell', async () => {
  const a = ok(await order('2027-04-02', [{ one_off: { name: 'OO Salad' }, qty_ordered: 1, unit_price: 2 }, { one_off: { name: 'OO Salad' }, qty_ordered: 1, unit_price: 4 }]), 201)
  const b = ok(await order('2027-04-03', [{ one_off: { name: 'OO Salad' }, qty_ordered: 1, unit_price: 0 }]), 201)       // free is a price
  assert.equal((await oneOffs()).length, 3)
  assert.equal((await call(u, 'POST', '/api/products', { name: 'OO Salad' })).status, 409)                                  // products still cannot share a name
  for (const id of [a.id, b.id]) ok(await call(u, 'DELETE', `/api/orders/${id}`))
})

test('an empty one-off (not greens) is packed without asking what goes in it', async () => {
  const o = ok(await order('2027-04-04', [{ one_off: { name: 'Crate deposit' }, qty_ordered: 1, unit_price: 5 }]), 201)
  const day = ok(await call(u, 'GET', '/api/packing?from=2027-04-04&to=2027-04-04')).days[0]
  assert.deepEqual(day.unknown, []); assert.deepEqual(day.products.map((p) => p.name), ['Crate deposit'])
  assert.deepEqual(ok(await call(u, 'GET', '/api/forecast?from=2027-04-04&to=2027-04-04')).missing.product_crops, [])
  ok(await call(u, 'DELETE', `/api/orders/${o.id}`))
})

test('a one-off can be added to and removed from an order already made', async () => {
  const o = ok(await order('2027-04-05', [{ product_id: salad.id, qty_ordered: 1 }]), 201).order
  const keep = { id: o.lines[0].id, qty_ordered: 1 }
  const put = (lines) => call(u, 'PUT', `/api/orders/${o.id}`, { lines })
  const added = ok(await put([keep, { one_off: { name: 'Herb jar' }, qty_ordered: 2, unit_price: 6 }])).order
  close(added.lines_total, 15)
  const jar = added.lines.find((l) => l.one_off)
  const changed = ok(await put([keep, { id: jar.id, qty_ordered: 3, unit_price: 5 }])).order    // then it is changed like any other line
  close(changed.lines_total, 18); assert.equal(changed.lines.find((l) => l.one_off).product_id, jar.product_id)
  ok(await put([keep]))
  assert.deepEqual(await oneOffs(), [])
  ok(await call(u, 'POST', `/api/orders/${o.id}/lines`, { one_off: { name: 'Herb jar' }, qty_ordered: 1, unit_price: 6 }), 201)
  assert.equal((await oneOffs()).length, 1)
  ok(await call(u, 'DELETE', `/api/orders/${o.id}`))
})

test('a one-off needs a name and a price, and a refused order leaves nothing behind', async () => {
  const line = { one_off: { name: 'Tray' }, qty_ordered: 1, unit_price: 1 }
  for (const bad of [{ ...line, one_off: { name: ' ' } }, { ...line, unit_price: '' }, { ...line, product_id: salad.id }, { ...line, one_off: { name: 'Tray', crops: [{ crop_id: radish, grams: 0 }] } }, { ...line, one_off: 'Tray' }]) {
    assert.equal((await order('2027-04-06', [line, bad])).status, 400, JSON.stringify(bad))
  }
  assert.deepEqual(await oneOffs(), [])
  assert.equal(ok(await call(u, 'GET', '/api/orders?from=2027-04-06&to=2027-04-06')).count, 0)
})
