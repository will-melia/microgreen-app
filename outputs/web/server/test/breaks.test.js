// Farm closures and customer pauses: what drops out, what is protected, and what comes back.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, isoDow, todayIso } from '../dates.js'

const today = todayIso()
const day = (n) => addDays(today, n)
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('break-pea') })
after(teardown)

async function farm(name) {
  const u = await mkUser(name)
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 8, est_yield_g_per_tray: 100, seed_g_per_tray: 50 }))
  const cust = async (n) => ok(await call(u, 'POST', '/api/customers', { name: n }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 50 }] }), 201).id
  const weekly = async (c, n, qty = 4) => ok(await call(u, 'PUT', '/api/standing-orders', { customer_id: c, weekday: isoDow(day(n)), cycle: 'every', lines: [{ product_id: box, qty }] }))
  const fortnightly = async (c, n, qty = 2) => ok(await call(u, 'PUT', '/api/standing-orders', { customer_id: c, weekday: isoDow(day(n)), cycle: 'fortnight', first_on: day(n), lines: [{ product_id: box, qty }] }))
  const oneOff = async (c, n, qty = 3) => ok(await call(u, 'POST', '/api/orders', { customer_id: c, delivery_date: day(n), lines: [{ product_id: box, qty_ordered: qty }] }), 201).id
  const orders = async () => ok(await call(u, 'GET', '/api/orders?lines=true')).orders.sort((x, y) => x.delivery_date.localeCompare(y.delivery_date) || x.id - y.id)
  // the days a customer has a delivery that is really happening
  const going = async (c) => (await orders()).filter((o) => o.customer_id === c && o.status !== 'cancelled').map((o) => o.delivery_date)
  const needs = async () => ok(await call(u, 'GET', `/api/forecast?from=${today}&to=${day(41)}`)).items.reduce((a, i) => a + i.grams_needed, 0)
  const packed = async (n) => ok(await call(u, 'GET', `/api/packing?from=${day(n)}&to=${day(n)}`)).days.flatMap((d) => d.orders.map((o) => o.customer_id ?? o.customer))
  return { u, cust, box, weekly, fortnightly, oneOff, orders, going, needs, packed }
}

test('a farm week off: standing deliveries drop out and come back; an agreed one-off is kept for a decision', async () => {
  const { u, cust, weekly, oneOff, orders, going, needs, packed } = await farm('week-off')
  const a = await cust('Weekly cafe'), b = await cust('Hand order')
  await weekly(a, 8)
  const one = await oneOff(b, 9)
  assert.deepEqual(await going(a), [day(1), day(8), day(15), day(22)])
  const grams = await needs()
  const skipped = (await orders()).find((o) => o.customer_id === a && o.delivery_date === day(22))
  ok(await call(u, 'DELETE', `/api/orders/${skipped.id}`))                   // a skip made for its own reason

  const plan = { first_day: day(6), last_day: day(12), sowing: true, harvesting: true, delivering: true }
  const preview = ok(await call(u, 'POST', '/api/breaks/preview', plan))
  assert.deepEqual(preview.dropped.map((x) => x.date), [day(8)])
  assert.deepEqual(preview.decide.map((x) => [x.order_id, x.why, x.choice]), [[one, 'one-off', 'review']])
  assert.equal(preview.first_back, day(13))
  assert.equal(preview.next_delivery, day(15))
  assert.deepEqual(await going(a), [day(1), day(8), day(15)], 'a preview changes nothing')
  assert.equal((await call(u, 'GET', '/api/breaks')).items.length, 0)

  const saved = ok(await call(u, 'POST', '/api/breaks', plan), 201)
  assert.deepEqual(await going(a), [day(1), day(15)])
  assert.deepEqual(await going(b), [day(9)], 'the one-off is not cancelled')
  assert.ok((await orders()).find((o) => o.id === one).in_break)
  assert.equal((await packed(8)).length, 0)
  assert.equal((await packed(9)).length, 1)
  assert.ok(await needs() < grams)
  // making orders again, by hand or by itself, does not bring the week back
  ok(await call(u, 'POST', '/api/orders/generate', { from: today, to: day(40) }), 201)
  assert.deepEqual((await going(a)).filter((d) => d >= day(6) && d <= day(12)), [])

  ok(await call(u, 'POST', '/api/breaks/choices', { choices: { [one]: 'keep' } }))
  assert.equal((await orders()).find((o) => o.id === one).break_choice, 'keep')

  ok(await call(u, 'DELETE', `/api/breaks/${saved.id}`))
  assert.deepEqual((await going(a)).filter((d) => d <= day(22)), [day(1), day(8), day(15)], 'back again, and the skip made by hand stays')
  assert.equal((await orders()).find((o) => o.id === one).break_choice, null)
})

test('a customer away two weeks on a fortnightly cycle comes back in the right week, including orders made later', async () => {
  const { u, cust, weekly, fortnightly, orders, going } = await farm('away')
  const f = await cust('Fortnight shop'), w = await cust('Neighbour')
  await fortnightly(f, 3)
  await weekly(w, 3)
  const planned = async () => ok(await call(u, 'GET', `/api/orders/planned?from=${day(28)}&to=${day(80)}`)).planned.filter((p) => p.customer_id === f).map((p) => p.delivery_date)
  const before = await planned()
  assert.deepEqual(before, [day(31), day(45), day(59), day(73)])

  const saved = ok(await call(u, 'POST', '/api/breaks', { customer_id: f, first_day: day(14), last_day: day(45) }), 201)
  assert.deepEqual(await going(f), [day(3)])
  assert.equal(saved.next_delivery, day(59))
  assert.deepEqual(await planned(), [day(59), day(73)], 'later ones stay out and the cycle does not shift')
  assert.deepEqual(await going(w), [day(3), day(10), day(17), day(24)], 'nobody else is touched')

  // shortening it puts back what is no longer covered
  const edited = ok(await call(u, 'PUT', `/api/breaks/${saved.id}`, { customer_id: f, first_day: day(14), last_day: day(20) }))
  assert.equal(edited.id, saved.id)
  assert.deepEqual(await going(f), [day(3)], 'day 17 is still inside it')
  assert.deepEqual((await planned()), before)
  ok(await call(u, 'DELETE', `/api/breaks/${saved.id}`))
  assert.deepEqual(await going(f), [day(3), day(17)])
  assert.equal((await orders()).filter((o) => o.status === 'cancelled').length, 0)
})

test('delivered, invoiced and paid orders are left alone, and a changed standing order is never cancelled by itself', async () => {
  const { u, cust, weekly, orders } = await farm('protected')
  const a = await cust('Cafe')
  await weekly(a, 1)
  const [first, second, third] = await orders()
  ok(await call(u, 'POST', `/api/orders/${first.id}/invoice`, {}))
  ok(await call(u, 'PATCH', `/api/orders/${second.id}`, { notes: 'agreed on the phone' }))
  const r = ok(await call(u, 'POST', '/api/breaks', { first_day: day(0), last_day: day(15), delivering: true }), 201)
  assert.deepEqual(r.fixed.map((x) => [x.order_id, x.why]), [[first.id, 'invoiced']])
  assert.deepEqual(r.decide.map((x) => [x.order_id, x.why]), [[second.id, 'changed by you']])
  assert.deepEqual(r.dropped.map((x) => x.order_id), [third.id])
  const now = await orders()
  assert.deepEqual([first.id, second.id, third.id].map((i) => now.find((o) => o.id === i).status), ['confirmed', 'confirmed', 'cancelled'])
})

test('an order nobody kept is not taken as delivered once the day passes; a kept one is', async () => {
  const { u, cust, box, orders } = await farm('past')
  const a = await cust('Cafe')
  const make = async () => ok(await call(u, 'POST', '/api/orders', { customer_id: a, delivery_date: day(0), lines: [{ product_id: box, qty_ordered: 1 }] }), 201).id
  const kept = await make(), unsure = await make()
  const saved = ok(await call(u, 'POST', '/api/breaks', { first_day: day(0), last_day: day(2), choices: { [kept]: 'keep' } }), 201)
  // the days go by
  await as(u).q('update orders set delivery_date = delivery_date - 3, order_date = order_date - 3 where user_id = $1', [u.id])
  await as(u).q('update breaks set first_day = first_day - 3, last_day = last_day - 3 where user_id = $1', [u.id])
  const status = async () => { const o = await orders(); return [kept, unsure].map((i) => o.find((x) => x.id === i).status) }
  assert.deepEqual(await status(), ['delivered', 'confirmed'])
  ok(await call(u, 'DELETE', `/api/breaks/${saved.id}`))
  assert.deepEqual(await status(), ['delivered', 'confirmed'], 'removing the break later does not mark it either')
})

test('a batch ready during a closure waits for you instead of being written down as harvested', async () => {
  const { u } = await farm('growing')
  const sow = async (back, notes) => ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 4, sown_on: day(-back), notes }), 201).id
  const ready = await sow(8, 'ready today')                       // fully grown today
  const preview = ok(await call(u, 'POST', '/api/breaks/preview', { first_day: day(0), last_day: day(4), harvesting: true, delivering: false }))
  assert.deepEqual(preview.trays.map((t) => [t.planting_id, t.trays]), [[ready, 4]])
  ok(await call(u, 'POST', '/api/breaks', { first_day: day(0), last_day: day(4), harvesting: true, delivering: false }), 201)
  ok(await call(u, 'GET', '/api/plantings'))
  // a week later
  await as(u).q('update plantings set sown_on = sown_on - 7, held_from = held_from - 7 where user_id = $1', [u.id])
  await as(u).q('update breaks set first_day = first_day - 7, last_day = last_day - 7 where user_id = $1', [u.id])
  const after = ok(await call(u, 'GET', '/api/plantings')).plantings.find((p) => p.id === ready)
  assert.equal(after.trays_remaining, 4, 'not assumed harvested')
  assert.equal(after.held_from, day(-7))
  // one that was ready after the closure had ended is written down as usual
  const normal = await sow(10, 'nothing to do with the closure')
  const later = ok(await call(u, 'GET', '/api/plantings')).plantings
  assert.equal(later.find((p) => p.id === normal).trays_remaining, 0)
  assert.equal(later.find((p) => p.id === ready).trays_remaining, 4)
  // still waiting after the closure is removed, until you say what happened
  const [b] = ok(await call(u, 'GET', '/api/breaks')).items
  ok(await call(u, 'DELETE', `/api/breaks/${b.id}`))
  assert.equal(ok(await call(u, 'GET', '/api/plantings')).plantings.find((p) => p.id === ready).trays_remaining, 4)
  ok(await call(u, 'POST', '/api/harvests', { planting_id: ready, trays: 4 }), 201)
})

test('an empty farm loses sowings across the break and shows when cutting can start again', async () => {
  const { u, cust, oneOff } = await farm('unattended')
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: [1, 2, 3, 4, 5, 6, 7] }))
  const cafe = await cust('Cafe'), shop = await cust('Shop')
  const atRisk = ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 3, sown_on: today }), 201).id
  const ready = ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 3, sown_on: day(-5) }), 201).id
  await oneOff(cafe, 4)
  await oneOff(cafe, 12) // sow before leaving
  await oneOff(shop, 12) // same crop and day, different customer
  await oneOff(shop, 13) // sow on the first day away
  await oneOff(cafe, 20) // sow on the first day back

  const plan = { first_day: day(5), last_day: day(11), delivering: false, unattended: true, sowing: false, harvesting: false }
  const preview = ok(await call(u, 'POST', '/api/breaks/preview', plan))
  assert.deepEqual(preview.at_risk.map((t) => t.planting_id), [atRisk])
  assert.ok(!preview.at_risk.some((t) => t.planting_id === ready))
  assert.deepEqual(preview.cannot_grow.map((d) => [d.customer_name, d.date, d.crop_names]), [
    ['Cafe', day(12), ['Test break-pea']], ['Shop', day(12), ['Test break-pea']], ['Shop', day(13), ['Test break-pea']],
  ])
  assert.deepEqual(preview.first_harvest.map((h) => [h.crop_id, h.date]), [[pea, day(19)]])
  assert.deepEqual(ok(await call(u, 'GET', '/api/breaks')).items, [])

  const saved = ok(await call(u, 'POST', '/api/breaks', plan), 201)
  assert.deepEqual(saved.cannot_grow, preview.cannot_grow)
  const [b] = ok(await call(u, 'GET', '/api/breaks')).items
  assert.deepEqual([b.unattended, b.sowing, b.harvesting, b.delivering], [true, true, true, false])
  assert.deepEqual(b.cannot_grow, preview.cannot_grow)
  const forecast = ok(await call(u, 'GET', `/api/forecast?from=${today}&to=${day(24)}`))
  assert.deepEqual(forecast.cannot_grow, [
    { crop_id: pea, crop_name: 'Test break-pea', sow_by: day(4), deliveries: [day(12)] },
    { crop_id: pea, crop_name: 'Test break-pea', sow_by: day(5), deliveries: [day(13)] },
  ])
  assert.deepEqual(forecast.items.map((i) => i.deliveries.map((d) => d.date)), [[day(4)], [day(20)]])
  assert.equal(forecast.items[1].trays_to_sow, 2)

  // Even a batch that would have opened after the break is held back from automatic harvest.
  await as(u).q('update plantings set sown_on = sown_on - 12 where user_id = $1 and id = $2', [u.id, atRisk])
  await as(u).q('update breaks set first_day = first_day - 18, last_day = last_day - 18 where user_id = $1', [u.id])
  const after = ok(await call(u, 'GET', '/api/plantings')).plantings.find((p) => p.id === atRisk)
  assert.equal(after.held_from, day(-13))
  assert.equal(after.trays_remaining, 3)
})

test('a standing delivery beyond made orders can be affected; only real shortages warn on Today', async () => {
  const { u, cust, weekly, oneOff, orders } = await farm('unattended-standing')
  const cafe = await cust('Cafe')
  await weekly(cafe, 36)
  assert.ok(!(await orders()).some((o) => o.delivery_date === day(36)))
  const distant = ok(await call(u, 'POST', '/api/breaks/preview', { first_day: day(28), last_day: day(34), unattended: true }))
  assert.ok(distant.cannot_grow.some((d) => d.customer_name === 'Cafe' && d.date === day(36)))

  const shop = await cust('Shop')
  await oneOff(shop, 2)
  await oneOff(shop, 6)
  const forecast = async () => ok(await call(u, 'GET', `/api/forecast?from=${today}&to=${day(20)}`))
  assert.ok((await forecast()).uncovered.some((i) => i.deliveries.includes(day(6))))
  ok(await call(u, 'POST', '/api/breaks', { first_day: day(3), last_day: day(5), unattended: true, delivering: false }), 201)
  const dates = (await forecast()).uncovered.flatMap((i) => i.deliveries)
  assert.ok(dates.includes(day(2)))
  assert.ok(!dates.includes(day(6)))
})

test('deliveries can stay closed after the farm is back, and customers cannot have unattended breaks', async () => {
  const { u, cust, weekly, going } = await farm('unattended-extend')
  const cafe = await cust('Cafe')
  await weekly(cafe, 12)
  const plan = { first_day: day(5), last_day: day(11), unattended: true, deliveries_start_again: day(14) }
  const preview = ok(await call(u, 'POST', '/api/breaks/preview', plan))
  assert.ok(preview.dropped.some((d) => d.date === day(12)))
  assert.ok((await going(cafe)).includes(day(12)))
  ok(await call(u, 'POST', '/api/breaks', plan), 201)
  const [empty, deliveries] = ok(await call(u, 'GET', '/api/breaks')).items
  assert.equal(empty.unattended, true)
  assert.deepEqual([deliveries.first_day, deliveries.last_day, deliveries.delivering, deliveries.unattended, deliveries.sowing, deliveries.harvesting],
    [day(12), day(13), true, false, false, false])
  assert.ok(!(await going(cafe)).includes(day(12)))
  assert.ok((await going(cafe)).includes(day(19)))

  ok(await call(u, 'POST', '/api/breaks', { ...plan, customer_id: cafe }), 201)
  const b = ok(await call(u, 'GET', '/api/breaks')).items.find((b) => b.customer_id === cafe)
  assert.deepEqual([b.unattended, b.sowing, b.harvesting, b.delivering], [false, false, false, true])
})

test('a customer pause holds moved drafts and one-offs, preserving their details on return', async () => {
  const { u, cust, weekly, oneOff, orders, going } = await farm('pause-moved')
  const customer = await cust('Cafe')
  await weekly(customer, 8)
  const moved = (await orders()).find((o) => o.delivery_date === day(8))
  await as(u).q("update orders set delivery_date=$1, status='draft', follows_rota=false where id=$2", [day(7), moved.id])
  const extra = await oneOff(customer, 9)
  const saved = ok(await call(u, 'POST', '/api/breaks', { customer_id: customer, first_day: day(7), last_day: day(9) }), 201)
  assert.deepEqual(saved.dropped.map((o) => o.order_id), [moved.id, extra])
  assert.deepEqual(await going(customer), [day(1), day(15), day(22)])
  ok(await call(u, 'DELETE', `/api/breaks/${saved.id}`))
  const restored = (await orders()).find((o) => o.id === moved.id)
  assert.equal(restored.status, 'draft')
  assert.equal(restored.delivery_date, day(7))
  assert.ok((await going(customer)).includes(day(9)))
})
