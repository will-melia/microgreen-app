import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, isoDow, todayIso } from '../dates.js'

// Moving one delivery, from any day, to today or later: the harvest goes with it.
const today = todayIso()
const day = (k) => addDays(today, k)
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('mo-pea', { name: 'Mo Pea' }) })
after(teardown)

/** Harvesting every day. Trays take 10 days and give 100 g, a box is 100 g. */
async function farm(name) {
  const u = await mkUser(name)
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: [1, 2, 3, 4, 5, 6, 7] }))
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 10, est_yield_g_per_tray: 100 }))
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 100 }] }), 201).id
  const customer = async (n) => ok(await call(u, 'POST', '/api/customers', { name: n }), 201).id
  const cafe = await customer('Cafe')
  const order = async (k, qty, who = cafe) => ok(await call(u, 'POST', '/api/orders', { customer_id: who, delivery_date: day(k), lines: [{ product_id: box, qty_ordered: qty, unit_price: 5 }] }), 201).id
  const sow = async (k, trays) => ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(k), trays }), 201).id
  const get = async (id) => ok(await call(u, 'GET', '/api/orders?lines=true')).orders.find((o) => o.id === id)
  const harvests = async () => ok(await call(u, 'GET', '/api/harvests')).harvests.map((h) => [h.harvested_on, h.trays]).sort()
  const onShelf = async () => ok(await call(u, 'GET', '/api/plantings')).plantings.reduce((a, p) => a + p.trays_remaining, 0)
  /** Trays to cut for orders, by day (only days with some). */
  const toCut = async () => Object.fromEntries(ok(await call(u, 'GET', '/api/harvest-plan')).days.map((d) => [d.date, d.items.reduce((a, i) => a + (i.needed ?? 0), 0)]).filter(([, n]) => n > 0))
  const look = (id, k) => call(u, 'GET', `/api/orders/${id}/move?to=${day(k)}`)
  const move = (id, k, greens, key) => call(u, 'POST', `/api/orders/${id}/move`, { to: day(k), greens, key })
  const undo = (key) => call(u, 'POST', '/api/undo', { key })
  return { u, cafe, box, customer, order, sow, get, harvests, onShelf, toCut, look, move, undo }
}

test('a delivery still to come: the harvest follows, with nothing to ask, and Undo puts it back', async () => {
  const f = await farm('mo-future')
  const id = await f.order(2, 3)
  assert.deepEqual(await f.toCut(), { [day(2)]: 3 })
  assert.deepEqual(ok(await f.look(id, 5)).cut, [])
  ok(await f.move(id, 5, undefined, 'mo-future-key'))
  assert.deepEqual([(await f.get(id)).delivery_date, (await f.get(id)).moved_from], [day(5), day(2)])
  assert.deepEqual(await f.toCut(), { [day(5)]: 3 })
  ok(await f.undo('mo-future-key'))
  assert.deepEqual([(await f.get(id)).delivery_date, (await f.get(id)).moved_from], [day(2), null])
  assert.deepEqual(await f.toCut(), { [day(2)]: 3 })
})

/** An order for 3 boxes two days ago: the app has written the harvest down and marked it delivered. */
async function gone(name) {
  const f = await farm(name)
  const id = await f.order(-2, 3)
  await f.sow(-12, 5)
  const o = await f.get(id)
  assert.equal(o.status, 'delivered')
  assert.deepEqual(await f.harvests(), [[day(-2), 3]])
  return { ...f, id }
}

test('a past delivery, greens kept: it goes again on the new day and nothing more is cut for it', async () => {
  const f = await gone('mo-keep')
  const asked = ok(await f.look(f.id, 3))
  assert.deepEqual([asked.cut_on, asked.harvest_on, asked.cut.map((x) => [x.trays, x.back])], [day(-2), day(3), [[3, 3]]])
  assert.equal((await f.move(f.id, 3)).status, 409)                                 // it has to be said
  ok(await f.move(f.id, 3, 'keep', 'mo-keep-key1'))
  const o = await f.get(f.id)
  assert.deepEqual([o.delivery_date, o.status, o.greens_cut, o.lines[0].qty_delivered, o.balance_owed], [day(3), 'confirmed', true, null, 15])
  assert.deepEqual(await f.toCut(), {})
  assert.deepEqual(await f.harvests(), [[day(-2), 3]])
  assert.deepEqual(ok(await f.look(f.id, 4)).cut, [])                              // moving it again asks nothing
  ok(await f.undo('mo-keep-key1'))
  const was = await f.get(f.id)
  assert.deepEqual([was.delivery_date, was.status, was.greens_cut, was.lines[0].qty_delivered, was.moved_from], [day(-2), 'delivered', false, 3, null])
})

test('a past delivery, harvest again: the trays go back, are asked for on the new day, and are not simply written down again', async () => {
  const f = await gone('mo-back')
  assert.equal(await f.onShelf(), 2)
  ok(await f.move(f.id, 3, 'back', 'mo-back-key1'))
  assert.equal(await f.onShelf(), 5)
  assert.deepEqual(await f.harvests(), [])
  assert.deepEqual(await f.toCut(), { [day(3)]: 3 })
  assert.deepEqual(await f.harvests(), [])                                          // still there after another look
  ok(await f.undo('mo-back-key1'))
  assert.equal(await f.onShelf(), 2)
  assert.deepEqual(await f.harvests(), [[day(-2), 3]])
  assert.equal((await f.get(f.id)).status, 'delivered')
})

test('only the trays that were for this order go back', async () => {
  const f = await farm('mo-share')
  const mine = await f.order(-2, 2), other = await f.customer('Inn')
  await f.order(-2, 4, other)
  await f.sow(-12, 8)
  await f.get(mine)
  assert.deepEqual(await f.harvests(), [[day(-2), 6]])
  assert.deepEqual(ok(await f.look(mine, 1)).cut.map((x) => [x.trays, x.back]), [[6, 2]])
  ok(await f.move(mine, 1, 'back'))
  assert.deepEqual(await f.harvests(), [[day(-2), 4]])
  assert.deepEqual(await f.toCut(), { [day(1)]: 2 })
})

test('a missed delivery can go again, and one already moved with its greens is cut again if more is added', async () => {
  const f = await farm('mo-missed')
  const id = await f.order(0, 2)
  await f.sow(-10, 5)
  ok(await call(f.u, 'POST', `/api/orders/${id}/missed`, { note: 'van' }))
  ok(await f.move(id, 2, undefined, 'mo-missed-key'))
  let o = await f.get(id)
  assert.deepEqual([o.delivery_date, o.status, o.missed_at], [day(2), 'confirmed', null])
  ok(await f.undo('mo-missed-key'))
  o = await f.get(id)
  assert.deepEqual([o.delivery_date, o.status, o.missed_note, !!o.missed_at], [today, 'cancelled', 'van', true])

  // cut this morning, then moved: kept, until the order grows
  ok(await call(f.u, 'PATCH', `/api/orders/${id}`, { status: 'confirmed' }))
  const [p] = ok(await call(f.u, 'GET', '/api/plantings')).plantings
  ok(await call(f.u, 'POST', '/api/harvests', { planting_id: p.id, trays: 2 }), 201)
  ok(await f.move(id, 2, 'keep'))
  assert.deepEqual(await f.toCut(), {})
  o = await f.get(id)
  ok(await call(f.u, 'PUT', `/api/orders/${id}`, { lines: [{ id: o.lines[0].id, qty_ordered: 3 }] }))
  assert.deepEqual(await f.toCut(), { [day(2)]: 3 })
})

test('what cannot be moved', async () => {
  const f = await farm('mo-no'), stranger = await farm('mo-no-other')
  const id = await f.order(2, 1)
  assert.equal((await f.move(id, -1)).status, 400)
  assert.equal((await f.move(id, 2)).status, 400)                                   // already there
  assert.equal((await stranger.move(id, 3)).status, 404)
  ok(await call(f.u, 'PATCH', `/api/orders/${id}`, { status: 'cancelled' }))
  assert.equal((await f.move(id, 3)).status, 409)
})

/** The same farm harvesting on two weekdays: today, the last of its run, and four days on. */
async function twoDays(name, first) {
  const f = await farm(name)
  ok(await call(f.u, 'PUT', '/api/settings', { harvest_days: [isoDow(day(first)), isoDow(day(first + 4))] }))
  const plan = async () => Object.fromEntries(ok(await call(f.u, 'GET', '/api/harvest-plan')).days
    .map((d) => [d.date, d.items.map((i) => ({ orders: i.suggested - i.spare, spare: i.spare, short: i.short, kept: i.kept }))[0]]))
  return { ...f, plan }
}

test('the harvest goes with a moved delivery: onto a day you do not usually harvest, and the trays it needs are kept for it', async () => {
  const f = await twoDays('mo-follow', 0)
  const id = await f.order(0, 3)
  await f.sow(-10, 5)                                                              // all on their last day today
  assert.deepEqual((await f.plan())[today], { orders: 3, spare: 2, short: 0, kept: 0 })

  ok(await f.move(id, 4))
  let p = await f.plan()
  assert.deepEqual(p[today], { orders: 0, spare: 2, short: 0, kept: 3 })
  assert.deepEqual(p[day(4)], { orders: 3, spare: 0, short: 0, kept: 0 })

  ok(await f.move(id, 2))                                                          // not a harvest day, until a delivery is moved to it
  p = await f.plan()
  assert.deepEqual(p[today], { orders: 0, spare: 2, short: 0, kept: 3 })
  assert.equal(p[day(2)].orders, 3)
  assert.equal(p[day(4)]?.orders ?? 0, 0)
})

test('trays today’s own orders take are not also counted as kept', async () => {
  const f = await twoDays('mo-own', 0), other = await f.customer('Inn')
  await f.order(0, 4, other)
  const id = await f.order(0, 1)
  await f.sow(-10, 5)
  ok(await f.move(id, 4))
  assert.deepEqual((await f.plan())[today], { orders: 4, spare: 0, short: 0, kept: 1 })
  ok(await f.move(id, 0))
  await f.order(0, 1, other)
  ok(await f.move(id, 4))
  assert.deepEqual((await f.plan())[today], { orders: 5, spare: 0, short: 0, kept: 0 })
})

test('trays kept for a moved delivery are not written down as cut once their day has passed', async () => {
  const f = await twoDays('mo-kept-past', -2)
  const id = await f.order(-2, 3)
  ok(await call(f.u, 'PATCH', `/api/orders/${id}`, { delivery_date: day(2) }))
  await f.sow(-12, 5)
  assert.deepEqual(await f.harvests(), [[day(-2), 2]])                              // only the two nobody needs
  assert.equal(await f.onShelf(), 3)
  assert.deepEqual((await f.plan())[day(2)], { orders: 3, spare: 0, short: 0, kept: 0 })
})
