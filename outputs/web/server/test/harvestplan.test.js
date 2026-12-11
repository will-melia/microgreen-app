// What to cut on which day: the rule on its own with fixed dates, then the plan, the automatic harvest and the API on top of it.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
// helpers first: it points the app at the test database before anything else loads db.js
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, cutWindow, cuttingDays, cutsAhead, isoDow, planHarvest } from '../harvestplan.js'

// ---- the rule ------------------------------------------------------------------------------------------------------
// 2026-12-07 is a Monday. Trays take 10 days, so what is sown Mon 7 is grown Thu 17 and what is sown Tue 8 is grown Fri 18.
const PEA = 1, G = 100
const WED = '2026-12-16', THU = '2026-12-17', FRI = '2026-12-18'
let n = 0
const sown = (sown_on, left, cut, days = 10, crop_id = PEA) => ({ planting_id: ++n, crop_id, sown_on, left, ...cutWindow(sown_on, addDays(sown_on, days), cut) })
const need = (date, trays, crop_id = PEA) => ({ crop_id, date, grams: trays * G })
const plan = (o) => planHarvest({ crops: new Map([[PEA, { name: 'Pea', g_per_tray: G }]]), dates: (o.needs ?? []).map((x) => x.date), ...o })
/** { day: [suggested, available, trays from each sowing] } */
const brief = (days) => Object.fromEntries(days.filter((d) => d.items.length).map((d) => [d.date, [d.items[0].suggested, d.items[0].available, d.items[0].parts.map((p) => p.trays)]]))

test('cutting days are the harvest days, else the delivery days, else any day', () => {
  assert.deepEqual(cuttingDays({ harvest_days: [2], delivery_days: [3] }), [2])
  assert.deepEqual(cuttingDays({ harvest_days: [], delivery_days: [3] }), [3])
  assert.deepEqual(cuttingDays({ harvest_days: [], delivery_days: [] }), [])
})

test('a sowing opens on the first cutting day from the day before it is grown, and ends with the run of cutting days', () => {
  const at = (expected, cut) => Object.values(cutWindow('2026-12-01', expected, cut))
  assert.deepEqual(at(THU, [3, 4, 5]), [WED, FRI])
  assert.deepEqual(at(FRI, [3, 4, 5]), [THU, FRI])
  assert.deepEqual(at('2026-12-19', [3, 4, 5]), [FRI, FRI])
  assert.deepEqual(at('2026-12-20', [3, 4, 5]), ['2026-12-23', '2026-12-25'])                  // Sunday: waits for the next Wednesday
  assert.deepEqual(at('2026-12-19', [1, 7]), ['2026-12-20', '2026-12-21'])                     // Sunday and Monday: one run over the week end
  assert.deepEqual(at('2026-12-22', [1, 7]), ['2026-12-21', '2026-12-21'])
  assert.deepEqual(at(WED, [2]), ['2026-12-15', '2026-12-15'])                                 // Tuesday only
  assert.deepEqual(at(THU, [2]), ['2026-12-22', '2026-12-22'])
  assert.deepEqual(at(THU, [1, 2, 3, 4, 5, 6, 7]), [WED, '2026-12-19'])                        // every day: three days more
  assert.deepEqual(at(THU, []), [THU, THU])                                                    // none set: the day it is grown
  assert.deepEqual(Object.values(cutWindow(WED, WED, [3, 4, 5])), [WED, FRI])                  // never before it was sown
})

test('the owner’s week: 18 sown Monday and 2 on Tuesday are cut 8, 9, then 1 and 2', () => {
  const cut = [3, 4, 5]
  const sowings = [sown('2026-12-08', 2, cut), sown('2026-12-07', 18, cut)]                     // whatever order they come in
  const needs = [need(WED, 8), need(THU, 9), need(FRI, 3)]
  const days = plan({ cut, from: '2026-12-14', to: '2026-12-20', sowings, needs })
  assert.deepEqual(days.map((d) => d.date), [WED, THU, FRI])                                    // never anything on another day
  assert.deepEqual(brief(days), { [WED]: [8, 18, [8]], [THU]: [9, 12, [9, 0]], [FRI]: [3, 3, [1, 2]] })
  assert.deepEqual(days.map((d) => [d.items[0].needed, d.items[0].spare, d.items[0].short, d.items[0].last_day]), [[8, 0, 0, false], [9, 0, 0, false], [3, 0, 0, true]])
  assert.deepEqual(days.map((d) => d.deliveries), [[WED], [THU], [FRI]])

  // Wednesday's 8 are done: reading it again does not ask for them twice, and the days after are as they were
  const done = [{ ...sowings[0] }, { ...sowings[1], left: 10 }]
  const again = plan({ cut, from: WED, to: FRI, sowings: done, needs, harvested: [{ crop_id: PEA, planting_id: sowings[1].planting_id, date: WED, trays: 8, automatic: false }] })
  assert.deepEqual(brief(again), { [WED]: [0, 10, [0]], [THU]: [9, 12, [9, 0]], [FRI]: [3, 3, [1, 2]] })
  assert.equal(again[0].items[0].harvested, 8)
  // only 5 of them so far: 3 to go
  const half = plan({ cut, from: WED, to: WED, sowings: [{ ...sowings[1], left: 13 }], needs, harvested: [{ crop_id: PEA, planting_id: 2, date: WED, trays: 5, automatic: false }] })
  assert.deepEqual(brief(half), { [WED]: [3, 13, [3]] })
})

test('harvest the day before: Tuesday to Thursday for Wednesday to Friday', () => {
  const cut = [2, 3, 4], ahead = cutsAhead({ harvest_days: cut, delivery_days: [3, 4, 5] })
  assert.equal(ahead, 1)
  const days = plan({ cut, ahead, from: '2026-12-14', to: '2026-12-20', sowings: [sown('2026-12-06', 18, cut), sown('2026-12-07', 2, cut)], needs: [need(WED, 8), need(THU, 9), need(FRI, 3)] })
  assert.deepEqual(brief(days), { '2026-12-15': [8, 18, [8]], [WED]: [9, 12, [9, 0]], [THU]: [3, 3, [1, 2]] })
  assert.deepEqual(days.map((d) => d.deliveries), [[WED], [THU], [FRI]])
})

test('cutting ahead is only assumed when every harvest day needs it; otherwise a delivery is cut on its own day or the latest one before', () => {
  const ahead = (harvest_days, delivery_days) => cutsAhead({ harvest_days, delivery_days })
  assert.equal(ahead([7, 1], [1, 2]), 1)                                                        // Sunday and Monday for Monday and Tuesday
  for (const [h, d] of [[[2, 5], [2, 5]], [[], [3, 4, 5]], [[2, 3, 4], []], [[1], [2]], [[1, 2, 3, 4, 5, 6, 7], [3, 4, 5]], [[2, 4], [4]], [[3, 4], [3, 4, 5]]]) assert.equal(ahead(h, d), 0, `${h} / ${d}`)
  // one harvest day for two deliveries
  const days = plan({ cut: [2], from: '2026-12-14', to: '2026-12-20', sowings: [sown('2026-12-05', 9, [2])], needs: [need(WED, 2), need(FRI, 3)] })
  assert.deepEqual([days.length, days[0].deliveries, days[0].items[0].needed, days[0].items[0].deliveries], [1, [WED, FRI], 5, [WED, FRI]])
})

test('Sunday and Monday: one delivery run across the week end, the leftovers go on Monday', () => {
  const cut = [1, 7], SUN = '2026-12-20', MON = '2026-12-21'
  const days = plan({ cut, from: FRI, to: '2026-12-27', sowings: [sown('2026-12-10', 6, cut)], needs: [need(SUN, 2), need('2026-12-22', 1)] })
  assert.deepEqual(brief(days), { [SUN]: [2, 6, [2]], [MON]: [4, 4, [4]] })
  assert.deepEqual([days[1].items[0].needed, days[1].items[0].spare, days[1].items[0].last_day], [1, 3, true])
})

test('no days set: every tray on the day it is grown, as before', () => {
  const sowings = [sown('2026-12-07', 18, []), sown('2026-12-08', 2, [])]
  const days = plan({ cut: [], from: '2026-12-14', to: '2026-12-20', sowings, needs: [need(WED, 8), need(FRI, 3)] })
  assert.equal(days.length, 7)
  assert.deepEqual(brief(days), { [WED]: [0, 0, []], [THU]: [18, 18, [18]], [FRI]: [2, 2, [2]] })
  assert.equal(days[2].items[0].short, 8)
})

test('grams per tray not known: all of it, flagged, and for a day that has passed only on the last day', () => {
  const cut = [3, 4, 5], crops = new Map([[PEA, { name: 'Pea', g_per_tray: null }]])
  const o = { cut, from: WED, to: FRI, sowings: [sown('2026-12-07', 4, cut)], needs: [need(WED, 1), need(FRI, 1)], crops }
  const days = plan(o)
  assert.deepEqual(days.map((d) => [d.items[0].needed, d.items[0].suggested, d.items[0].grams_needed]), [[null, 4, G], [0, 0, 0], [null, 4, G]])   // nothing ordered needs nothing, known or not
  assert.deepEqual(brief(plan({ ...o, passed: true })), { [WED]: [0, 4, [0]], [THU]: [0, 4, [0]], [FRI]: [4, 4, [4]] })
})

test('nothing ordered: the trays are shown, none is asked for until their last day; not enough is said', () => {
  const cut = [3, 4, 5]
  const none = plan({ cut, from: WED, to: FRI, sowings: [sown('2026-12-07', 5, cut)] })
  assert.deepEqual(brief(none), { [WED]: [0, 5, [0]], [THU]: [0, 5, [0]], [FRI]: [5, 5, [5]] })
  assert.equal(none[2].items[0].spare, 5)
  const few = plan({ cut, from: WED, to: WED, sowings: [sown('2026-12-07', 5, cut)], needs: [{ crop_id: PEA, date: WED, grams: 601 }] })[0].items[0]
  assert.deepEqual([few.needed, few.suggested, few.short], [7, 5, 2])
  const late = plan({ cut, from: FRI, to: '2026-12-24', sowings: [sown('2026-11-20', 2, cut)] })                                 // long past its last day: due on the next cutting day
  assert.deepEqual(brief(late), { [FRI]: [2, 2, [2]] })
  assert.deepEqual(plan({ cut, from: '2026-12-14', to: '2026-12-15', sowings: [sown('2026-11-20', 2, cut)] }), [])
})

test('a passed day somebody logged is settled: only other sowings on their last day are added', () => {
  const cut = [3, 4, 5], a = sown('2026-12-07', 5, cut), b = sown('2026-12-08', 2, cut)
  const log = (date, s, trays) => ({ crop_id: PEA, planting_id: s.planting_id, date, trays, automatic: false })
  const go = (harvested, needs) => brief(plan({ cut, from: WED, to: FRI, sowings: [a, b], needs, harvested, passed: true }))
  assert.deepEqual(go([log(WED, a, 1)], [need(WED, 4), need(THU, 2)]), { [WED]: [0, 5, [0]], [THU]: [2, 7, [2, 0]], [FRI]: [5, 5, [3, 2]] })
  assert.deepEqual(go([log(FRI, a, 1)], [need(FRI, 9)])[FRI], [2, 7, [0, 2]])                    // what is left of a waits for the next cutting day
})

// ---- the plan and the automatic harvest, from the database ---------------------------------------------------------
const today = new Date().toISOString().slice(0, 10)
const day = (k) => addDays(today, k)
const dow = (k) => isoDow(day(k))
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let pea, radish
before(async () => { await setup(); pea = await mkCatalogueCrop('hp-pea', { name: 'Plan Pea' }); radish = await mkCatalogueCrop('hp-radish', { name: 'Plan Radish' }) })
after(teardown)

/** A farm that cuts on the weekdays of these days from today; trays take 10 days and give 100 g (or nobody knows). */
async function farm(name, cutOn, { g = 100 } = {}) {
  const u = await mkUser(name)
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: cutOn.map(dow) }))
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 10, est_yield_g_per_tray: g }))
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe' }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 100 }] }), 201).id
  const order = async (k, qty) => ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(k), lines: [{ product_id: box, qty_ordered: qty, unit_price: 5 }] }), 201)
  const sow = async (k, trays, extra) => ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(k), trays, ...extra }), 201).id
  const cut = (planting_id, k, trays, extra) => call(u, 'POST', '/api/harvests', { planting_id, harvested_on: day(k), trays, ...extra })
  /** [day from today, trays, automatic] of every harvest, in order */
  const rows = async () => ok(await call(u, 'GET', '/api/harvests')).harvests
  const log = async () => (await rows()).map((h) => [Math.round((Date.parse(h.harvested_on.slice(0, 10)) - Date.parse(today)) / 86400000), h.trays, h.automatic]).sort((x, y) => x[0] - y[0] || x[1] - y[1])
  const left = async (id) => ok(await call(u, 'GET', '/api/plantings')).plantings.find((p) => p.id === id)
  return { u, box, cust, order, sow, cut, rows, log, left }
}
/** The owner's week, all of it passed: the last three days were cutting days. */
async function week(name, opts) {
  const f = await farm(name, [-3, -2, -1], opts)
  const a = await f.sow(-12, 18), b = await f.sow(-11, 2)
  for (const [k, qty] of [[-3, 8], [-2, 9], [-1, 3]]) await f.order(k, qty)
  return { ...f, a, b }
}

test('automatic: every passed cutting day is written down as it was planned, once', async () => {
  const f = await week('hp-auto')
  const want = [[-3, 8, true], [-2, 9, true], [-1, 1, true], [-1, 2, true]]
  await Promise.all(['/api/plantings', '/api/harvests', '/api/harvest-plan', '/api/forecast'].map((p) => call(f.u, 'GET', p)))
  assert.deepEqual(await f.log(), want)
  assert.ok((await f.rows()).every((h) => h.yield_g == null))
  ok(await call(f.u, 'PUT', '/api/settings', { currency: 'GBP' }))                                // something saved: looked at afresh
  assert.deepEqual(await f.log(), want)
  ok(await call(f.u, 'PATCH', `/api/plantings/${f.a}`, { notes: 'top shelf' }))                   // a note changes nothing
  assert.deepEqual(await f.log(), want)
  ok(await call(f.u, 'PATCH', `/api/plantings/${f.a}`, { trays: 19 }))                            // one more than was thought: worked out again
  assert.deepEqual(await f.log(), [[-3, 8, true], [-2, 9, true], [-1, 2, true], [-1, 2, true]])
  assert.equal((await f.left(f.a)).trays_unweighed, 19)

  // several automatic rows behind one sowing: trays that turn out mouldy come off the latest first, then the one before
  ok(await call(f.u, 'POST', '/api/discards', { planting_id: f.a, trays: 4 }), 201)
  assert.deepEqual(await f.log(), [[-3, 8, true], [-2, 7, true], [-1, 2, true]])
  assert.equal((await call(f.u, 'POST', '/api/discards', { planting_id: f.a, trays: 16 })).status, 409)
  // weighing one makes it an ordinary harvest and leaves the rest alone
  const wed = (await f.rows()).find((h) => h.trays === 8)
  ok(await call(f.u, 'PATCH', `/api/harvests/${wed.id}`, { yield_g: 1600 }))
  assert.deepEqual(await f.log(), [[-3, 8, false], [-2, 7, true], [-1, 2, true]])
})

test('automatic: a day somebody logged is left as they logged it, before or after the app got there', async () => {
  const f = await week('hp-manual')
  ok(await f.cut(f.a, -3, 5), 201)
  assert.deepEqual(await f.log(), [[-3, 5, false], [-2, 9, true], [-1, 2, true], [-1, 4, true]])

  const g = await week('hp-manual2')
  assert.equal((await g.log()).length, 4)
  ok(await g.cut(g.a, -3, 6, { yield_g: 1200 }), 201)                                              // it was 6, not the 8 the app wrote down; they give 200 g a tray
  assert.deepEqual((await g.log()).filter(([k]) => k === -3), [[-3, 6, false]])
  assert.equal((await g.log()).reduce((t, r) => t + r[1], 0), 20)                                  // the other two went later

  // some of a sowing cut by hand on its last day: the rest waits for the next cutting day, other sowings still go
  const h = await week('hp-manual3')
  ok(await h.cut(h.a, -1, 1), 201)
  ok(await call(h.u, 'PATCH', `/api/plantings/${h.a}`, { trays: 20 }))
  assert.deepEqual(await h.log(), [[-3, 8, true], [-2, 9, true], [-1, 1, false], [-1, 2, true]])
  assert.equal((await h.left(h.a)).trays_remaining, 2)
  const p = ok(await call(h.u, 'GET', '/api/harvest-plan')).days[0]
  assert.deepEqual([p.date, p.items[0].suggested, p.items[0].last_day], [day(4), 2, true])
})

test('automatic: sowings you look after yourself count in the plan but are never written down; unknown grams wait for the last day', async () => {
  const f = await farm('hp-own', [-3, -2, -1])
  const mine = await f.sow(-13, 5), theirs = await f.sow(-12, 10)
  ok(await call(f.u, 'PATCH', `/api/plantings/${mine}`, { auto_harvest: false }))
  await f.order(-3, 8)
  assert.deepEqual(await f.log(), [[-3, 3, true], [-1, 7, true]])
  assert.equal((await f.left(mine)).trays_remaining, 5); assert.equal((await f.left(theirs)).trays_remaining, 0)
  const u = await week('hp-unknown', { g: null })
  assert.deepEqual(await u.log(), [[-1, 2, true], [-1, 18, true]])
})

test('automatic: nothing happens before a cutting day has passed, and a sowing logged late is written down on its last day', async () => {
  const f = await farm('hp-late', [0, 3])                                                          // today and in three days: the run ends today (4 days to the next)
  const now = await f.sow(-10, 4)
  assert.deepEqual(await f.log(), [])
  assert.equal((await f.left(now)).trays_remaining, 4)
  await f.sow(-30, 2)                                                                              // grown 20 days ago
  const [[k, trays]] = await f.log()
  assert.equal(trays, 2); assert.equal(isoDow(day(k)), dow(3)); assert.ok(k < -15)
})

test('automatic: a day that was written down does not change when an order or the grams per tray change later', async () => {
  const f = await farm('hp-settled', [-1, 1])
  const a = await f.sow(-10, 9)
  await f.order(-1, 3)
  assert.deepEqual(await f.log(), [[-1, 3, true]])
  ok(await call(f.u, 'PATCH', `/api/guide/${pea}`, { est_yield_g_per_tray: 50 }))                      // would be 6 trays
  await f.order(-1, 2)
  assert.deepEqual(await f.log(), [[-1, 3, true]])
  assert.equal((await f.left(a)).trays_remaining, 6)
})

test('the API: the plan, ready days, harvesting what it says from several sowings, and other people see none of it', async () => {
  const f = await farm('hp-api', [0])
  const a = await f.sow(-11, 3), b = await f.sow(-10, 6)
  await f.order(0, 2); await f.order(1, 3)                                                         // tomorrow's is cut today as well
  const get = async (q = '') => ok(await call(f.u, 'GET', `/api/harvest-plan${q}`))
  const p = await get()
  assert.deepEqual([p.from, p.to, p.cutting_days, p.harvest_on_delivery_day], [day(0), day(13), [dow(0)], false])
  assert.deepEqual(p.days.map((d) => d.date), [day(0), day(7)]); assert.deepEqual(p.days[0].deliveries, [day(0), day(1)])
  const [i] = p.days[0].items
  assert.deepEqual([i.crop_id, i.crop_name, i.needed, i.g_per_tray, i.harvested, i.suggested, i.available, i.spare, i.short, i.last_day], [pea, 'Plan Pea', 5, 100, 0, 9, 9, 4, 0, true])
  close(i.grams_needed, 500)
  assert.deepEqual(i.parts, [{ planting_id: a, sown_on: day(-11), trays: 3, part_g: 0, available: 3, opens_on: day(0), final_on: day(0) }, { planting_id: b, sown_on: day(-10), trays: 6, part_g: 0, available: 6, opens_on: day(0), final_on: day(0) }])
  const row = await f.left(b)
  assert.deepEqual([row.opens_on, row.final_on, row.sown_text], [day(0), day(0), undefined])
  assert.deepEqual(ok(await call(f.u, 'GET', '/api/reminders')).harvest.map((h) => [h.planting_id, h.opens_on, h.trays_remaining, h.overdue]), [[a, day(0), 3, false], [b, day(0), 6, false]])

  const h = ok(await call(f.u, 'POST', '/api/harvests', { planting_ids: [b, a], trays: 5, yield_g: 1000 }), 201)
  assert.equal(h.ids.length, 2)
  assert.deepEqual([(await f.left(a)).trays_remaining, (await f.left(b)).trays_remaining], [0, 4])     // the oldest first
  const after = (await get()).days[0].items[0]
  assert.deepEqual([after.needed, after.harvested, after.g_per_tray, after.available], [3, 5, 200, 4])  // weighed now, so the estimate has had its day
  for (const x of h.ids) ok(await call(f.u, 'DELETE', `/api/harvests/${x}`))
  assert.equal((await get()).days[0].items[0].suggested, 9)

  assert.deepEqual((await get(`?from=${day(-5)}&to=${day(6)}`)).days.map((d) => d.date), [day(0)])
  for (const q of [`?from=${day(0)}&to=${day(40)}`, `?to=${day(-1)}`, '?from=soon']) assert.equal((await call(f.u, 'GET', `/api/harvest-plan${q}`)).status, 400, q)
  const other = await mkUser('hp-other')
  assert.ok(ok(await call(other, 'GET', '/api/harvest-plan')).days.every((d) => !d.items.length && !d.deliveries.length))
})

test('grams per tray: your own estimate until some have been weighed, in the guide and in the forecast', async () => {
  const f = await farm('hp-guide', [], { g: null })
  await f.order(20, 5)
  const plan = async () => ok(await call(f.u, 'GET', `/api/forecast?from=${day(20)}&to=${day(20)}`))
  const guide = async () => ok(await call(f.u, 'GET', '/api/guide')).guide.find((x) => x.crop_id === pea)
  assert.equal((await plan()).items[0].trays_to_sow, null); assert.equal((await plan()).missing.yield.length, 1)
  ok(await call(f.u, 'PATCH', `/api/guide/${pea}`, { est_yield_g_per_tray: 250 }))
  assert.equal(Number((await guide()).est_yield_g_per_tray), 250); assert.equal(Number((await guide()).days_to_harvest), 10); assert.equal((await guide()).logged_yield_g_per_tray, null)
  assert.equal((await plan()).items[0].trays_to_sow, 2); assert.equal((await plan()).missing.yield.length, 0)
  ok(await call(f.u, 'PATCH', `/api/guide/${pea}`, { days_to_harvest: 9 }))
  assert.equal(Number((await guide()).est_yield_g_per_tray), 250)
  for (const bad of [0, -1, 100001, 'lots']) assert.equal((await call(f.u, 'PATCH', `/api/guide/${pea}`, { est_yield_g_per_tray: bad })).status, 400)
  const id = await f.sow(-5, 1)
  ok(await f.cut(id, 0, 1, { yield_g: 500 }), 201)
  assert.equal((await plan()).items[0].yield_g_per_tray, 500)
  ok(await call(f.u, 'PUT', `/api/guide/${radish}`, { est_yield_g_per_tray: 80 }))                     // an entry of its own
  assert.equal(ok(await call(f.u, 'GET', '/api/yield')).yield.length, 1)                            // never an average
})

// ---- with part weights (harvests.weighed_trays) and your own estimate (planting_guide.est_yield_g_per_tray) ------------
test('weighing only some trays of a harvest over sowings from different days: the weighed trays are the first taken, oldest sowing first', async () => {
  const f = await farm('hp-part', [0])
  const old = await f.sow(-12, 2), young = await f.sow(-10, 4)
  const r = ok(await call(f.u, 'POST', '/api/harvests', { planting_ids: [young, old], trays: 5, yield_g: 900, weighed_trays: 3 }), 201)
  assert.equal(r.ids.length, 2)
  const of = async (pid) => { const h = (await f.rows()).find((x) => r.ids.includes(x.id) && x.planting_id === pid); return [h.trays, h.weighed_trays, Number(h.yield_g)] }
  assert.deepEqual(await of(old), [2, 2, 600])                                                     // all of the old sowing's trays were weighed
  assert.deepEqual(await of(young), [3, 1, 300])                                                   // and one of the young one's
  assert.equal(Math.round(ok(await call(f.u, 'GET', '/api/yield')).yield.find((y) => y.crop_id === pea).avg_yield_g_per_tray), 300)   // 900 g from 3 trays, not 5
  assert.equal(ok(await call(f.u, 'GET', '/api/harvest-plan')).days[0].items[0].g_per_tray, 300)  // the weighing takes over from the estimate (100)
  for (const bad of [{ weighed_trays: 6 }, { weighed_trays: 0 }, { yield_g: undefined, weighed_trays: 1 }]) {
    assert.equal((await call(f.u, 'POST', '/api/harvests', { planting_ids: [young], trays: 1, yield_g: 50, ...bad })).status, 400, JSON.stringify(bad))
  }
})

test('a part weight for a passed cutting day the app already wrote down: its rows make way, and no row breaks the weighed-trays rule', async () => {
  const f = await week('hp-part-auto')
  assert.equal((await f.log()).filter(([k]) => k === -1).reduce((t, x) => t + x[1], 0), 3)
  ok(await call(f.u, 'POST', '/api/harvests', { planting_ids: [f.b, f.a], harvested_on: day(-1), trays: 3, yield_g: 240, weighed_trays: 2 }), 201)
  const rows = await f.rows()
  const weighed = rows.filter((h) => h.yield_g != null)
  assert.equal(weighed.reduce((t, h) => t + Number(h.yield_g), 0), 240)
  assert.equal(weighed.reduce((t, h) => t + h.weighed_trays, 0), 2)
  assert.ok(rows.every((h) => h.weighed_trays == null || (h.weighed_trays > 0 && h.weighed_trays <= h.trays)))
  assert.ok(rows.filter((h) => h.automatic).every((h) => h.yield_g == null && h.weighed_trays == null))
  assert.equal(Math.round(ok(await call(f.u, 'GET', '/api/yield')).yield.find((y) => y.crop_id === pea).avg_yield_g_per_tray), 120)
  assert.equal(rows.reduce((t, h) => t + h.trays, 0), 20)                                          // every tray accounted for once
})

test('the harvest plan turns grams into trays with est_yield_g_per_tray until a harvest is weighed', async () => {
  const f = await farm('hp-est', [0, 1, 2], { g: 250 })
  const a = await f.sow(-10, 6)
  await f.order(0, 5)                                                                               // 500 g today
  const item = async () => ok(await call(f.u, 'GET', '/api/harvest-plan')).days[0].items[0]
  let i = await item()
  assert.deepEqual([i.g_per_tray, i.needed, i.suggested, i.last_day], [250, 2, 2, false])
  ok(await call(f.u, 'PATCH', `/api/guide/${pea}`, { est_yield_g_per_tray: 100 }))
  i = await item()
  assert.deepEqual([i.g_per_tray, i.needed, i.suggested], [100, 5, 5])
  assert.equal(ok(await call(f.u, 'GET', '/api/guide')).guide.find((g) => g.crop_id === pea).yield_g_per_tray, undefined)   // one estimate column only
  ok(await f.cut(a, 0, 1, { yield_g: 500 }), 201)
  i = await item()
  assert.deepEqual([i.g_per_tray, i.needed, i.harvested], [500, 1, 1])
})

test('a few grams are snipped and the tray stays, past its last day too while a later order can use it', () => {
  const cut = [3, 4, 5]
  const sowings = [sown('2026-12-01', 1, cut)]
  const needs = [{ crop_id: PEA, date: '2026-12-11', grams: 5 }, { crop_id: PEA, date: '2026-12-17', grams: 30 }]
  const days = planHarvest({ cut, from: '2026-12-11', to: '2026-12-18', sowings, needs, crops: new Map([[PEA, { name: 'Pea', g_per_tray: 100 }]]) })
  const on = (d) => days.find((x) => x.date === d).items[0]
  assert.deepEqual([on('2026-12-11').suggested, on('2026-12-11').part_g, on('2026-12-11').short], [0, 5, 0])
  assert.deepEqual([on('2026-12-17').suggested, on('2026-12-17').part_g, on('2026-12-17').short], [1, 0, 0])       // nothing after it: the rest goes
})

test('a snip is saved, counts as cut, goes into the weight of the tray when it is finished, and Undo takes it back', async () => {
  const f = await farm('hp-snip', [0])
  const a = await f.sow(-10, 2)
  const key = 'snip-test-0000001'
  ok(await call(f.u, 'POST', '/api/trays/outcome', { key, planting_ids: [a], snips: [{ planting_id: a, grams: 30 }] }), 201)
  assert.deepEqual([(await f.left(a)).trays_remaining, (await f.left(a)).snipped_g], [2, 30])
  ok(await call(f.u, 'POST', '/api/undo', { key }))
  assert.equal((await f.left(a)).snipped_g, 0)
  ok(await call(f.u, 'POST', '/api/trays/outcome', { key: 'snip-test-0000002', planting_ids: [a], snips: [{ planting_id: a, grams: 30 }] }), 201)
  ok(await call(f.u, 'POST', '/api/harvests', { planting_ids: [a], trays: 1, yield_g: 70 }), 201)
  assert.equal(Number((await f.rows())[0].yield_g), 100)                       // 30 snipped before and 70 now
  assert.deepEqual([(await f.left(a)).trays_remaining, (await f.left(a)).snipped_g], [1, 0])
})

test('automatic: a passed day that only needed part of a tray is written down as a snip, once', async () => {
  const f = await farm('hp-snip-auto', [-2, 5])
  const a = await f.sow(-12, 1)
  ok(await call(f.u, 'POST', '/api/products', { name: 'Pinch', default_price: 1, crops: [{ crop_id: pea, grams: 10 }] }), 201)
  const pinch = ok(await call(f.u, 'GET', '/api/products')).items.find((p) => p.name === 'Pinch').id
  for (const k of [-2, 5]) ok(await call(f.u, 'POST', '/api/orders', { customer_id: f.cust, delivery_date: day(k), lines: [{ product_id: pinch, qty_ordered: 1, unit_price: 1 }] }), 201)
  for (let i = 0; i < 2; i++) assert.equal((await f.left(a)).snipped_g, 10)
  assert.deepEqual([(await f.left(a)).trays_remaining, await f.log()], [1, []])
})

test('an opened tray with too little left for a moved delivery keeps another tray back with it', () => {
  const cut = [3, 4, 5]
  const sowings = [sown('2026-12-01', 3, cut)]                                   // last day Friday 11
  const needs = [{ crop_id: PEA, date: '2026-12-11', grams: 20 }, { crop_id: PEA, date: '2026-12-17', was: '2026-12-11', grams: 150 }]
  const days = planHarvest({ cut, from: '2026-12-11', to: '2026-12-17', sowings, needs, crops: new Map([[PEA, { name: 'Pea', g_per_tray: 100 }]]) })
  const [first, last] = [days[0].items[0], days.at(-1).items[0]]
  assert.deepEqual([first.suggested, first.part_g, first.kept], [1, 20, 2])
  assert.deepEqual([last.short, last.grams_needed], [0, 150])
})

test('an opened tray on its last day with nothing ordered is spare, not wanted by an order', () => {
  const cut = [3, 4, 5]
  const sowings = [{ ...sown('2026-12-01', 1, cut), used: 40 }]                    // last day Friday 11
  const days = planHarvest({ cut, from: '2026-12-11', to: '2026-12-11', sowings, needs: [], crops: new Map([[PEA, { name: 'Pea', g_per_tray: 100 }]]) })
  const only = days[0].items[0]
  assert.deepEqual([only.suggested, only.spare, only.needed, only.part_g], [1, 1, 0, 0])
})
