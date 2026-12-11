import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, isoDow, todayIso } from '../dates.js'
import { cutFor, cutWindow } from '../harvestplan.js'

// Changing the days: once (a sowing, a harvest, a delivery), for good (a weekday), and your own number of trays for a sowing.
const today = todayIso()
const day = (k) => addDays(today, k)
const dow = (k) => isoDow(day(k))
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('dm-pea', { name: 'Dm Pea' }) })
after(teardown)

/** Trays take 10 days and give 100 g, a box is 100 g. */
async function farm(name, settings = {}) {
  const u = await mkUser(name)
  if (Object.keys(settings).length) ok(await call(u, 'PUT', '/api/settings', settings))
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 10, est_yield_g_per_tray: 100 }))
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe' }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 100 }] }), 201).id
  const order = async (k, qty) => ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(k), lines: [{ product_id: box, qty_ordered: qty }] }), 201).id
  const sowing = async () => ok(await call(u, 'GET', `/api/forecast?from=${today}&to=${day(40)}`)).items
  const cuts = async () => ok(await call(u, 'GET', '/api/harvest-plan')).days
  const orders = async () => ok(await call(u, 'GET', '/api/orders?lines=true')).orders
  const move = (kind, from, to) => call(u, 'POST', '/api/day-moves', { kind, moves: [{ from: day(from), to: day(to) }] })
  return { u, cust, box, order, sowing, cuts, orders, move }
}

test('the rules: a moved harvest day takes its trays with it, and never serves a delivery that has already gone', () => {
  const wed = '2026-12-16', thu = '2026-12-17', fri = '2026-12-18', sat = '2026-12-19', cut = [3, 4, 5]
  assert.deepEqual(cutWindow('2026-12-07', thu, cut, new Map([[wed, '2026-12-15']])), { opens_on: '2026-12-15', final_on: fri })
  assert.deepEqual(cutWindow('2026-12-07', thu, cut, new Map([[fri, sat]])), { opens_on: wed, final_on: sat })
  assert.equal(cutFor(thu, cut, 0, new Map([[thu, wed]])), wed)
  assert.equal(cutFor(thu, cut, 0, new Map([[thu, sat]])), wed)                    // moved past the delivery: the one before it
  assert.equal(cutFor(fri, cut, 1, new Map([[thu, fri]])), fri)                    // you cut the day before, but this once on the day
})

test('a harvest moved for once: the plan and the trays follow, the sowing day does not, and it can be put back', async () => {
  const f = await farm('dm-harvest', { harvest_days: [dow(2), dow(4)], planting_days: [] })
  await f.order(4, 3)
  const sownBy = (await f.sowing()).map((i) => i.sow_by)
  ok(await f.move('harvest', 4, 3))
  assert.deepEqual((await f.cuts()).filter((d) => d.date <= day(4)).map((d) => d.date), [day(2), day(3)])
  assert.deepEqual((await f.cuts()).find((d) => d.date === day(3)).deliveries, [day(4)])
  assert.deepEqual((await f.sowing()).map((i) => i.sow_by), sownBy)
  assert.deepEqual(ok(await call(f.u, 'GET', '/api/day-moves')).moves, [{ kind: 'harvest', from: day(4), to: day(3) }])
  ok(await f.move('harvest', 4, 4))
  assert.deepEqual(ok(await call(f.u, 'GET', '/api/day-moves')).moves, [])
  assert.equal((await f.move('harvest', 4, -1)).status, 400)
  assert.equal((await f.move('harvest', 4, 30)).status, 400)
})

test('a sowing moved for once, and your own number of trays, which stays with it', async () => {
  const f = await farm('dm-sow')
  await f.order(12, 5)
  const [was] = await f.sowing()
  assert.deepEqual([was.sow_by, was.trays_to_sow, was.plan_days, was.changed], [day(2), 5, [day(2)], false])
  const set = (trays) => call(f.u, 'POST', '/api/sow-changes', { changes: [{ crop_id: pea, days: [day(2)], trays }] })
  ok(await set(3))
  ok(await f.move('sow', 2, 3))
  let [now] = await f.sowing()
  assert.deepEqual([now.sow_by, now.trays_to_sow, now.planned_trays, now.changed], [day(3), 3, 5, true])
  ok(await set(0))
  ;[now] = await f.sowing()
  assert.deepEqual([now.trays_to_sow, now.trays_needed], [0, 0])
  ok(await set(null))
  ;[now] = await f.sowing()
  assert.deepEqual([now.trays_to_sow, now.changed], [5, false])
  assert.equal((await set(-1)).status, 400)
})

test('a delivery moved a day keeps the sowing already done for it', async () => {
  // sow on one weekday only: moving the delivery a day earlier would otherwise ask for a sowing a week back
  const f = await farm('dm-deliver', { planting_days: [dow(-2)] })
  const id = await f.order(8, 4)
  assert.equal((await f.sowing())[0].sow_by, day(-2))
  ok(await call(f.u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-2), trays: 4 }), 201)
  ok(await call(f.u, 'PATCH', `/api/orders/${id}`, { delivery_date: day(7) }))
  assert.equal((await f.orders())[0].moved_from, day(8))
  assert.deepEqual((await f.sowing()).map((i) => [i.sow_by, i.trays_to_sow]), [[day(-2), 0]])
  ok(await call(f.u, 'PATCH', `/api/orders/${id}`, { delivery_date: day(8) }))
  assert.equal((await f.orders())[0].moved_from, null)
})

test('a standing order delivery moved for once still follows the standing order', async () => {
  const f = await farm('dm-rota-once')
  ok(await call(f.u, 'PUT', '/api/standing-orders', { customer_id: f.cust, weekday: dow(2), lines: [{ product_id: f.box, qty: 2 }] }))
  const first = (await f.orders()).find((o) => o.delivery_date === day(2))
  ok(await call(f.u, 'PATCH', `/api/orders/${first.id}`, { delivery_date: day(3) }))
  ok(await call(f.u, 'PUT', '/api/standing-orders', { customer_id: f.cust, weekday: dow(2), lines: [{ product_id: f.box, qty: 6 }] }))
  const after = (await f.orders()).find((o) => o.id === first.id)
  assert.deepEqual([after.delivery_date, after.lines[0].qty_ordered], [day(3), 6])
})

test('a delivery weekday changed for good moves the standing orders and what was made from them, once each', async () => {
  const f = await farm('dm-week', { delivery_days: [dow(2)] })
  ok(await call(f.u, 'PUT', '/api/standing-orders', { customer_id: f.cust, weekday: dow(2), lines: [{ product_id: f.box, qty: 2 }] }))
  const had = (await f.orders()).map((o) => o.delivery_date).sort()
  const r = ok(await call(f.u, 'POST', '/api/week-days', { kind: 'deliver', from: dow(2), to: dow(3) }))
  const now = (await f.orders()).filter((o) => o.status !== 'cancelled').map((o) => o.delivery_date).sort()
  assert.deepEqual(ok(await call(f.u, 'GET', '/api/settings')).settings.delivery_days, [dow(3)])
  assert.equal(new Set(now).size, now.length)
  assert.ok(now.every((d) => (d < r.starts_on ? had.includes(d) : isoDow(d) === dow(3))), JSON.stringify({ had, now, r }))
  const week = (d) => addDays(d, 1 - isoDow(d))                      // one delivery a week; how many fit in the weeks made ahead depends on today
  assert.equal(new Set(now.map(week)).size, now.length)
  assert.ok(had.every((d) => now.map(week).includes(week(d))), JSON.stringify({ had, now, r }))
})

test('today’s delivery day moved to an earlier weekday leaves today’s delivery where it is', async () => {
  const f = await farm('dm-week-today', { delivery_days: [dow(0)] })
  ok(await call(f.u, 'PUT', '/api/standing-orders', { customer_id: f.cust, weekday: dow(0), lines: [{ product_id: f.box, qty: 2 }] }))
  assert.ok((await f.orders()).some((o) => o.delivery_date === today))
  ok(await call(f.u, 'POST', '/api/week-days', { kind: 'deliver', from: dow(0), to: dow(-1) }))
  const now = (await f.orders()).filter((o) => o.status !== 'cancelled').map((o) => o.delivery_date).sort()
  assert.equal(now[0], today, JSON.stringify(now))
})

test('a sowing or harvest weekday changed for good, crops with that day of their own included', async () => {
  const f = await farm('dm-week-sow', { planting_days: [1, 3], delivery_days: [5] })
  ok(await call(f.u, 'PATCH', `/api/guide/${pea}`, { sow_day: 1 }))
  ok(await call(f.u, 'POST', '/api/week-days', { kind: 'sow', from: 1, to: 2 }))
  ok(await call(f.u, 'POST', '/api/week-days', { kind: 'harvest', from: 5, to: 4 }))          // you harvest on delivery days until you say otherwise
  const s = ok(await call(f.u, 'GET', '/api/settings')).settings
  assert.deepEqual([s.planting_days, s.harvest_days, s.delivery_days], [[2, 3], [4], [5]])
  assert.equal(ok(await call(f.u, 'GET', '/api/guide')).guide.find((g) => g.crop_id === pea).sow_day, 2)
  assert.equal((await call(f.u, 'POST', '/api/week-days', { kind: 'sow', from: 2, to: 2 })).status, 400)
})

test('a sowing that is in a trial can still be deleted', async () => {
  const f = await farm('dm-trial')
  const p = ok(await call(f.u, 'POST', '/api/plantings', { crop_id: pea, trays: 2, seed_g_per_tray: 25, notes: 'more seed' }), 201).id
  const e = ok(await call(f.u, 'POST', '/api/experiments', { title: 'Pea: 25 g', variable: 'Seed weight', crop_id: pea, status: 'running' }), 201).id
  ok(await call(f.u, 'POST', '/api/experiment-trays', { experiment_id: e, variant: '25 g', planting_id: p, trays: 2 }), 201)
  ok(await call(f.u, 'DELETE', `/api/plantings/${p}`))
})

test('other people see none of it', async () => {
  const a = await farm('dm-a'), b = await farm('dm-b')
  ok(await a.move('sow', 2, 3))
  assert.deepEqual(ok(await call(b.u, 'GET', '/api/day-moves')).moves, [])
})
