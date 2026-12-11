// The day-to-day rules: logging the same sowing twice, harvesting by age, crops you grow, standing orders typed in by hand, order dates.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

let pea, radish
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
before(async () => { await setup(); pea = await mkCatalogueCrop('daily-pea', { name: 'Daily Pea' }); radish = await mkCatalogueCrop('daily-radish', { name: 'Daily Radish' }) })
after(teardown)
const plantings = async (u) => (await call(u, 'GET', '/api/plantings')).plantings
const harvests = async (u) => (await call(u, 'GET', '/api/harvests')).harvests

test('the same sowing logged twice is one planting with more trays; any difference keeps it separate', async () => {
  const u = await mkUser('merge')
  const same = { crop_id: pea, sown_on: day(-1), trays: 1, seed_g_per_tray: 200, medium: 'Compost', notes: '' }
  const a = await call(u, 'POST', '/api/plantings', same)
  assert.equal(a.status, 201); assert.equal(a.merged, false)
  const b = await call(u, 'POST', '/api/plantings', { ...same, trays: 2, seed_g_per_tray: '200.0', notes: null })
  assert.equal(b.status, 200); assert.equal(b.merged, true); assert.equal(b.id, a.id); assert.equal(b.trays, 3)
  for (const diff of [{ sown_on: day(-2) }, { crop_id: radish }, { seed_g_per_tray: 210 }, { medium: 'Coir' }, { notes: 'top shelf' }, { seed_g_per_tray: '' }]) {
    assert.equal((await call(u, 'POST', '/api/plantings', { ...same, ...diff })).merged, false, JSON.stringify(diff))
  }
  const rows = await plantings(u)
  assert.equal(rows.length, 7); assert.equal(rows.find((p) => p.id === a.id).trays, 3)
  // two at once (a double press) still make one row
  const v = await mkUser('merge2')
  await Promise.all([call(v, 'POST', '/api/plantings', same), call(v, 'POST', '/api/plantings', same)])
  const two = await plantings(v)
  assert.equal(two.length, 1); assert.equal(two[0].trays, 2)
})

test('trays older than the days to harvest are harvested automatically, without a weight', async () => {
  const u = await mkUser('auto'); const other = await mkUser('auto2')
  const old = await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-11), trays: 4 })
  const due = await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-10), trays: 1 })
  await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: day(-60), trays: 2 })
  assert.equal((await harvests(u)).length, 0)                                     // no time set: nothing happens
  assert.equal((await call(u, 'PATCH', `/api/guide/${pea}`, { days_to_harvest: 10 })).status, 200)
  // both lists asked for at once, as the app does: still exactly one harvest
  const [ps, hs] = await Promise.all([plantings(u), harvests(u), plantings(u), harvests(u)])
  assert.equal(ps.find((p) => p.id === old.id).trays_remaining, 0)
  assert.equal(ps.find((p) => p.id === old.id).trays_unweighed, 4)
  assert.equal(ps.find((p) => p.id === due.id).trays_remaining, 1)                // exactly 10 days old is not older than 10 days
  assert.equal(ps.find((p) => p.crop_id === radish).trays_remaining, 2)           // radish has no time set
  assert.equal(hs.length, 1)
  assert.equal(hs[0].trays, 4); assert.equal(hs[0].automatic, true); assert.equal(hs[0].yield_g, null)
  assert.equal(hs[0].harvested_on.slice(0, 10), day(-1))                          // the day it was due
  assert.equal((await call(u, 'GET', '/api/yield')).yield.length, 0)              // never counts as a 0 g yield
  assert.equal((await harvests(other)).length, 0)

  // weighing part of it, then finding one was mouldy, takes trays over from the automatic harvest
  assert.equal((await call(u, 'POST', '/api/harvests', { planting_id: old.id, harvested_on: day(-1), trays: 2, yield_g: 800 })).status, 201)
  assert.equal((await call(u, 'POST', '/api/discards', { planting_id: old.id, trays: 1, reason: 'mould' })).status, 201)
  assert.equal((await call(u, 'POST', '/api/harvests', { planting_id: old.id, harvested_on: day(-1), trays: 2, yield_g: 1 })).status, 409)
  let left = (await harvests(u)).find((h) => h.automatic)
  assert.equal(left.trays, 1)
  assert.equal(Number((await call(u, 'GET', '/api/yield')).yield[0].avg_yield_g_per_tray), 400)
  // typing in the weight makes it an ordinary harvest
  assert.equal((await call(u, 'PATCH', `/api/harvests/${left.id}`, { trays: 2 })).status, 400)
  assert.equal((await call(u, 'PATCH', `/api/harvests/${left.id}`, { yield_g: 100 })).status, 200)
  assert.equal((await harvests(u)).some((h) => h.automatic), false)
  assert.equal(Number((await call(u, 'GET', '/api/yield')).yield[0].avg_yield_g_per_tray), 300)
  // taking the weight off again = not weighed after all; it stays an ordinary harvest
  assert.equal((await call(u, 'PATCH', `/api/harvests/${left.id}`, { yield_g: '' })).status, 200)
  assert.equal((await harvests(u)).find((h) => h.id === left.id).automatic, false)
  assert.equal(Number((await call(u, 'GET', '/api/yield')).yield[0].avg_yield_g_per_tray), 400)
})

test('a harvest weight can be for no trays, one, a few or all of them', async () => {
  const u = await mkUser('weigh')
  const p = (await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-9), trays: 30 })).id
  const log = (x) => call(u, 'POST', '/api/harvests', { planting_id: p, ...x })
  const row = async (id) => { const h = (await harvests(u)).find((x) => x.id === id); return [h.trays, h.weighed_trays, h.yield_g == null ? null : Number(h.yield_g), h.yield_g_per_tray == null ? null : Number(h.yield_g_per_tray)] }
  const avg = async () => Number((await call(u, 'GET', '/api/yield')).yield[0]?.avg_yield_g_per_tray)
  const none = await log({ trays: 5 })
  assert.deepEqual(await row(none.id), [5, null, null, null]); assert.ok(Number.isNaN(await avg()))
  const one = await log({ trays: 10, yield_g: 300, weighed_trays: 1 })
  assert.deepEqual(await row(one.id), [10, 1, 300, 300]); assert.equal(await avg(), 300)                     // not 30
  const few = await log({ trays: 5, yield_g: 600, weighed_trays: 3 })
  assert.deepEqual(await row(few.id), [5, 3, 600, 200]); assert.equal(await avg(), 225)                      // 900 g from 4 trays
  const all = await log({ trays: 4, yield_g: 1300 }), same = await log({ trays: 2, yield_g: 500, weighed_trays: 2 })
  assert.deepEqual(await row(all.id), [4, 4, 1300, 325]); assert.deepEqual(await row(same.id), [2, 2, 500, 250])
  assert.equal(await avg(), 270)                                                                             // 2700 g from 10 trays
  for (const bad of [{ trays: 2, yield_g: 100, weighed_trays: 3 }, { trays: 2, weighed_trays: 1 }, { trays: 2, yield_g: 100, weighed_trays: 0 }, { trays: 2, yield_g: 100, weighed_trays: 1.5 }]) assert.equal((await log(bad)).status, 400, JSON.stringify(bad))

  // corrections
  const fix = (id, x) => call(u, 'PATCH', `/api/harvests/${id}`, x)
  assert.equal((await fix(few.id, { yield_g: 660 })).status, 200); assert.deepEqual(await row(few.id), [5, 3, 660, 220])          // still 3 of 5
  assert.equal((await fix(few.id, { trays: 2 })).status, 400)                                                // fewer trays than were weighed
  assert.equal((await fix(few.id, { weighed_trays: null })).status, 200); assert.deepEqual(await row(few.id), [5, 5, 660, 132])   // it was all of them
  assert.equal((await fix(none.id, { yield_g: 250, weighed_trays: 1 })).status, 200); assert.deepEqual(await row(none.id), [5, 1, 250, 250])
  assert.equal((await fix(none.id, { yield_g: null })).status, 200); assert.deepEqual(await row(none.id), [5, null, null, null])
})

test('trays weighed one by one keep their own weights', async () => {
  const u = await mkUser('each')
  const p = (await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-9), trays: 5 })).id
  const row = async (id) => { const h = (await harvests(u)).find((x) => x.id === id); return [h.weighed_trays, h.yield_g == null ? null : Number(h.yield_g), h.tray_weights] }
  const r = await call(u, 'POST', '/api/harvests', { planting_id: p, trays: 3, tray_weights: [150, 170.5] })
  assert.equal(r.status, 201); assert.deepEqual(await row(r.id), [2, 320.5, [150, 170.5]])
  const fix = (b) => call(u, 'PATCH', `/api/harvests/${r.id}`, b)
  assert.equal((await fix({ trays: 1 })).status, 400)                                                        // fewer trays than have weights
  assert.equal((await fix({ tray_weights: [150, 170, 130] })).status, 200); assert.deepEqual(await row(r.id), [3, 450, [150, 170, 130]])
  assert.equal((await fix({ yield_g: 500, tray_weights: null })).status, 200); assert.deepEqual(await row(r.id), [3, 500, null])   // together after all
  for (const bad of [[], [1, null], [-1], [1, 2, 3], 5]) assert.equal((await call(u, 'POST', '/api/harvests', { planting_id: p, trays: 2, tray_weights: bad })).status, 400, JSON.stringify(bad))
})

test('a part weight over several sowings on one tile is for the trays that were weighed', async () => {
  const u = await mkUser('weigh2')
  const a = (await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-9), trays: 2, notes: 'a' })).id
  const b = (await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-9), trays: 4, notes: 'b' })).id
  const r = await call(u, 'POST', '/api/harvests', { planting_ids: [a, b], trays: 6, yield_g: 1000, weighed_trays: 3 })
  assert.equal(r.status, 201); assert.equal(r.ids.length, 2)
  const hs = (await harvests(u)).sort((x, y) => x.id - y.id)
  assert.deepEqual(hs.map((h) => [h.trays, h.weighed_trays]), [[2, 2], [4, 1]])
  assert.equal(hs.reduce((n, h) => n + Number(h.yield_g), 0), 1000)
  assert.equal(Math.round(Number((await call(u, 'GET', '/api/yield')).yield[0].avg_yield_g_per_tray)), 333)
})

test('an automatic harvest can be undone, and follows a corrected growing time, date or tray count', async () => {
  const u = await mkUser('undo')
  await call(u, 'PUT', `/api/guide/${pea}`, { seed_g_per_tray: 200, days_to_harvest: 5 })
  const p = await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-8), trays: 3 })
  const one = async () => (await plantings(u)).find((x) => x.id === p.id)
  assert.equal((await one()).trays_remaining, 0)
  // it really takes 12 days: the trays go back on the shelf, and PATCH leaves the rest of the guide alone
  await call(u, 'PATCH', `/api/guide/${pea}`, { days_to_harvest: 12 })
  assert.equal((await one()).trays_remaining, 3)
  assert.equal(Number((await call(u, 'GET', '/api/guide')).guide.find((g) => g.crop_id === pea).seed_g_per_tray), 200)
  // corrections to the sowing
  assert.equal((await call(u, 'PATCH', `/api/plantings/${p.id}`, { sown_on: day(-20) })).status, 200)
  assert.equal((await one()).trays_unweighed, 3)
  assert.equal((await call(u, 'PATCH', `/api/plantings/${p.id}`, { trays: 2 })).status, 200)
  assert.equal((await one()).trays_unweighed, 2)
  // deleting the automatic harvest = it is still growing; it stays that way until switched back on
  const h = (await harvests(u))[0]
  assert.equal((await call(u, 'DELETE', `/api/harvests/${h.id}`)).status, 200)
  assert.equal((await one()).trays_remaining, 2); assert.equal((await one()).auto_harvest, false)
  assert.equal((await call(u, 'PATCH', `/api/plantings/${p.id}`, { auto_harvest: true })).status, 200)
  assert.equal((await one()).trays_remaining, 0)
})

test('crops you grow: switched on and off per user; your own crops start switched on', async () => {
  const a = await mkUser('grow1'); const b = await mkUser('grow2')
  const on = async (u) => (await call(u, 'GET', '/api/crops?growing=true')).crops.map((c) => c.id)
  assert.deepEqual(await on(a), [])
  assert.equal((await call(a, 'PUT', `/api/crops/${pea}/growing`, { growing: true })).status, 200)
  assert.equal((await call(a, 'PUT', `/api/crops/${pea}/growing`, { growing: true })).status, 200)
  assert.deepEqual(await on(a), [pea]); assert.deepEqual(await on(b), [])
  const mine = await call(a, 'POST', '/api/crops', { name: 'My Greens', crop_group: 'Mine', category: 'herb' })
  assert.ok((await on(a)).includes(mine.id))
  assert.equal((await call(b, 'PUT', `/api/crops/${mine.id}/growing`, { growing: true })).status, 404)   // someone else's crop
  assert.equal((await call(a, 'PUT', `/api/crops/${pea}/growing`, { growing: false })).status, 200)
  assert.deepEqual(await on(a), [mine.id])
  assert.equal((await call(a, 'GET', '/api/guide')).guide.find((g) => g.crop_id === mine.id).growing, true)
})

test('standing order by hand: delivery day, start date, optional end date, several products', async () => {
  const u = await mkUser('so')
  const cust = (await call(u, 'POST', '/api/customers', { name: 'Cafe', order_pattern: 'random' })).id
  const mk = async (name) => (await call(u, 'POST', '/api/products', { name, default_price: 3, crops: [{ crop_id: pea, grams: 50 }] })).id
  const box = await mk('Box'); const bag = await mk('Bag')
  // the first Tuesday at least a week away, for two weeks
  let first = day(7); while (new Date(first).getUTCDay() !== 2) first = new Date(Date.parse(first) + 86400000).toISOString().slice(0, 10)
  const plus = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10)
  const body = { customer_id: cust, weekday: 2, valid_from: first, valid_to: plus(first, 7), lines: [{ product_id: box, qty: 4 }, { product_id: bag, qty: 2 }] }
  assert.equal((await call(u, 'POST', '/api/standing-orders', body)).status, 409)                                  // random customer: ask first
  assert.equal((await call(u, 'POST', '/api/standing-orders', { ...body, make_regular: true, valid_to: plus(first, -1) })).status, 400)
  assert.equal((await call(u, 'POST', '/api/standing-orders', { ...body, make_regular: true, lines: [] })).status, 400)
  assert.equal((await call(u, 'GET', `/api/customers/${cust}`)).item.order_pattern, 'random')                      // a refused one changes nothing
  const r = await call(u, 'POST', '/api/standing-orders', { ...body, make_regular: true })
  assert.equal(r.status, 201); assert.equal(r.count, 2)
  assert.equal((await call(u, 'GET', `/api/customers/${cust}`)).item.order_pattern, 'mixed')
  assert.equal((await call(u, 'POST', '/api/standing-orders', { ...body, lines: [{ product_id: box, qty: 1 }] })).status, 409)   // already on it
  assert.equal((await call(u, 'POST', '/api/standing-orders', { ...body, valid_from: plus(first, 8), valid_to: '', lines: [{ product_id: box, qty: 1 }] })).status, 201)
  const other = await mkUser('so2')
  assert.equal((await call(other, 'POST', '/api/standing-orders', body)).status, 404)
  // it makes an order on each Tuesday from the start date to the end date
  const g = await call(u, 'POST', '/api/orders/generate', { from: day(0), to: plus(first, 7) })
  assert.deepEqual(g.orders.map((o) => o.delivery_date), [first, plus(first, 7)])
})

test('an order can be given its own order date, and it can be corrected', async () => {
  const u = await mkUser('od')
  const cust = (await call(u, 'POST', '/api/customers', { name: 'Cafe' })).id
  const box = (await call(u, 'POST', '/api/products', { name: 'Box', default_price: 3, crops: [{ crop_id: pea, grams: 50 }] })).id
  const lines = [{ product_id: box, qty_ordered: 1, unit_price: 3 }]
  const bad = await call(u, 'POST', '/api/orders', { customer_id: cust, order_date: day(2), delivery_date: day(1), lines })
  assert.equal(bad.status, 400); assert.match(bad.error, /Order date/)
  const o = await call(u, 'POST', '/api/orders', { customer_id: cust, order_date: day(-5), delivery_date: day(1), lines })
  assert.equal(o.order.order_date, day(-5))
  const e = await call(u, 'PUT', `/api/orders/${o.id}`, { order_date: day(-3), delivery_date: day(2), lines: [{ id: o.order.lines[0].id, qty_ordered: 1 }] })
  assert.equal(e.order.order_date, day(-3))
})

test('seed used falls back to the bag’s own rate before the planting guide', async () => {
  const u = await mkUser('seed')
  await call(u, 'PUT', `/api/guide/${pea}`, { seed_g_per_tray: 100 })
  const b = await call(u, 'POST', '/api/seed-batches', { batch_ref: 'B1', crop_id: pea, crop_name: 'Pea', bought_g: 1000, seed_g_per_tray: 250 })
  await call(u, 'POST', '/api/plantings', { crop_id: pea, sown_on: day(-1), trays: 2, seed_batch_id: b.id })
  const r = (await call(u, 'GET', '/api/seed-batches')).batches[0]
  assert.equal(r.used_g, 500); assert.equal(r.left_g, 500); assert.equal(r.trays_left, 2)
})
