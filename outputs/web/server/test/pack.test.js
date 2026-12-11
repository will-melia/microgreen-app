// The packing checklist and the stop order, shared between phones.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, todayIso } from '../dates.js'

const today = todayIso()
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('pack-pea') })
after(teardown)

test('ticks are saved line by line, say when the line has changed, and stops keep their order on any week', async () => {
  const u = await mkUser('pack')
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 50 }] }), 201).id
  const make = async (name, day = today, qty = 2) => {
    const c = ok(await call(u, 'POST', '/api/customers', { name }), 201).id
    return { c, o: ok(await call(u, 'POST', '/api/orders', { customer_id: c, delivery_date: day, lines: [{ product_id: box, qty_ordered: qty }] }), 201).order }
  }
  const a = await make('Able'), b = await make('Baker'), z = await make('Zebra')
  const list = async (day = today) => ok(await call(u, 'GET', `/api/packing?from=${day}&to=${day}`)).days[0]
  let d = await list()
  assert.deepEqual(d.orders.map((o) => o.customer), ['Able', 'Baker', 'Zebra'])

  // two phones, two lines, at the same moment
  const [s1, s2] = d.orders
  await Promise.all([s1, s2].map((s) => call(u, 'POST', '/api/packing/tick', { day: today, item: s.item, on: true, seen: s.seen, label: `${s.customer}'s stop` })))
  ok(await call(u, 'POST', '/api/packing/tick', { day: today, item: d.crops[0].item, on: true, seen: d.crops[0].seen, label: 'Pea' }))
  d = await list()
  assert.deepEqual(d.ticks.map((t) => t.item).sort(), [s1.item, s2.item, d.crops[0].item].sort())
  assert.equal(d.orders[0].status, 'confirmed', 'a tick is not a delivery')

  // an order changes after packing: its stop and the totals no longer match what was ticked
  ok(await call(u, 'PUT', `/api/orders/${a.o.id}`, { lines: [{ id: a.o.lines[0].id, qty_ordered: 5 }] }))
  d = await list()
  const tick = (item) => d.ticks.find((t) => t.item === item)
  assert.notEqual(tick(s1.item).seen, d.orders.find((o) => o.item === s1.item).seen)
  assert.equal(tick(s2.item).seen, d.orders.find((o) => o.item === s2.item).seen)
  assert.notEqual(tick(d.crops[0].item).seen, d.crops[0].seen)
  // and one that is cancelled is still there to be reviewed
  ok(await call(u, 'PATCH', `/api/orders/${b.o.id}`, { status: 'cancelled' }))
  d = await list()
  assert.ok(tick(s2.item) && !d.orders.some((o) => o.item === s2.item))
  ok(await call(u, 'PATCH', `/api/orders/${b.o.id}`, { status: 'confirmed' }))

  const dates = async () => (await call(u, 'GET', '/api/orders')).orders.map((o) => `${o.id} ${o.delivery_date}`).sort()
  const before = await dates()
  ok(await call(u, 'PUT', '/api/packing/stops', { day: today, customers: [z.c, a.c, b.c] }))
  assert.deepEqual((await list()).orders.map((o) => o.customer), ['Zebra', 'Able', 'Baker'])
  assert.deepEqual(await dates(), before, 'no delivery date moves')

  // next week only two of them: moving those leaves the third in its place
  const next = addDays(today, 7)
  for (const c of [a.c, b.c]) ok(await call(u, 'POST', '/api/orders', { customer_id: c, delivery_date: next, lines: [{ product_id: box, qty_ordered: 1 }] }), 201)
  assert.deepEqual((await list(next)).orders.map((o) => o.customer), ['Able', 'Baker'])
  ok(await call(u, 'PUT', '/api/packing/stops', { day: next, customers: [b.c, a.c] }))
  assert.deepEqual((await list()).orders.map((o) => o.customer), ['Zebra', 'Baker', 'Able'])

  ok(await call(u, 'POST', `/api/orders/${z.o.id}/missed`, {}))
  d = await list()
  assert.deepEqual(d.missed.map((m) => m.customer), ['Zebra'])

  const other = await mkUser('pack-other')
  assert.equal((await call(other, 'GET', `/api/packing?from=${today}&to=${today}`)).days.length, 0)
  assert.equal((await call(other, 'PUT', '/api/packing/stops', { day: today, customers: [a.c] })).status, 404)
})
