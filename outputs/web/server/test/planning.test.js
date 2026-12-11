// Normal ready dates, what a planned cut fills into the harvest form, demand nothing sown can cover once deliveries move, and orders that must not be
// made or confirmed twice. Every day here is counted from today, so the tests mean the same whenever they run.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { tagger } from '../../src/tags.js'
import { batchState, batchesOn, cutParts, forOrders, plannedTray } from '../../src/planned.js'

const { addDays, todayIso } = await import('../dates.js')
const day = (n) => addDays(todayIso(), n)
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let radish, nasturtium
before(async () => { await setup(); radish = await mkCatalogueCrop('pl-radish'); nasturtium = await mkCatalogueCrop('pl-nasturtium') })
after(teardown)

async function farm(name, { crop = radish, days = 10 } = {}) {
  const u = await mkUser(name)
  await as(u).q('insert into user_settings (user_id, harvest_days) values ($1, $2)', [u.id, [1, 2, 3, 4, 5, 6, 7]])
  ok(await call(u, 'PATCH', `/api/guide/${crop}`, { days_to_harvest: days, est_yield_g_per_tray: 100 }))
  const customer = ok(await call(u, 'POST', '/api/customers', { name: 'Inn' }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: crop, grams: 100 }] }), 201).id
  const sow = async (sown_on, trays) => ok(await call(u, 'POST', '/api/plantings', { crop_id: crop, sown_on, trays }), 201).id
  const order = async (on, qty, extra = {}) => ok(await call(u, 'POST', '/api/orders', { customer_id: customer, delivery_date: on, lines: [{ product_id: box, qty_ordered: qty }], ...extra }), 201)
  const plantings = async () => ok(await call(u, 'GET', '/api/plantings')).plantings
  return { u, customer, box, sow, order, plantings }
}

test('normal ready date is the sow date plus the growing days: across month ends, a new year and the clocks changing', async () => {
  const { sow, plantings, order } = await farm('pl-dates')
  const cases = [['2025-12-28', '2026-01-07'], ['2026-01-25', '2026-02-04'], ['2026-03-27', '2026-04-06'], ['2026-06-25', '2026-07-05'], ['2026-10-23', '2026-11-02']]
  for (const [sown] of cases) await sow(sown, 1)
  const read = async () => (await plantings()).map((p) => [p.sown_on, p.expected_harvest_on]).sort()
  assert.deepEqual(await read(), cases)
  await order(day(2), 3)
  assert.deepEqual(await read(), cases)                                     // orders move cutting and sowing, never a batch's own dates
})

test('a sowing or harvest cannot be written down before it happens', async () => {
  const { u, sow, order } = await farm('pl-future')
  assert.equal((await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: day(3), trays: 1 })).status, 400)
  const id = await sow(day(-12), 2)
  assert.equal((await call(u, 'POST', '/api/harvests', { planting_id: id, trays: 1, harvested_on: day(2) })).status, 400)
  assert.ok(order)
})

test('a planned cut fills in its own day and number, and says how much of it is for orders', async () => {
  const { u, sow, order, plantings } = await farm('pl-form')
  const id = await sow(day(-5), 18)                                         // normally ready in 5 days
  await order(day(5), 1)
  const plan = ok(await call(u, 'GET', `/api/harvest-plan?from=${day(0)}&to=${day(7)}`))
  const on = plan.days.find((d) => d.date === day(5))
  const item = on.items.find((i) => i.crop_id === radish)
  assert.deepEqual([item.suggested, item.available, forOrders(item)], [1, 18, 1])
  assert.deepEqual(cutParts(item).map((p) => [p.planting_id, p.trays, p.ordered]), [[id, 1, 1]])
  const shelf = (await plantings()).map((p) => ({ parts: [p], ids: [p.id], crop_id: p.crop_id, crop_name: p.crop_name }))
  const { g, planned } = plannedTray(shelf, item, on.date)
  assert.deepEqual([planned.day, planned.trays, planned.ordered, g.trays_remaining, g.due], [day(5), 1, 1, 18, day(5)])
})

test('a tray promised to one day is not offered again, and a moved delivery recalculates what cannot be covered', async () => {
  const { u, sow, order } = await farm('pl-short', { crop: nasturtium, days: 18 })
  await sow(day(-10), 1)                                                    // ready in 8 days, last cut 3 days after opening
  await sow(day(-4), 1)                                                     // ready in 14 days
  const second = (await order(day(13), 1)).id
  const uncovered = async () => ok(await call(u, 'GET', `/api/forecast?from=${day(0)}&to=${day(41)}`)).uncovered
  assert.deepEqual(await uncovered(), [])
  ok(await call(u, 'PATCH', `/api/orders/${second}`, { delivery_date: day(12) }))
  let short = await uncovered()
  assert.deepEqual(short.map((s) => [s.cut_on, s.trays_short, s.deliveries]), [[day(12), 1, [day(12)]]])
  assert.deepEqual([short[0].earlier.last_cut_on, short[0].next.ready_on], [day(10), day(14)])
  await order(day(8), 1)
  await order(day(9), 1)                                                    // one tray, two days wanting it
  short = await uncovered()
  assert.deepEqual(short.map((s) => [s.cut_on, s.trays_short]), [[day(9), 1], [day(12), 1]])
})

test('importing the same order again finds it, and leaves a correction as it is', async () => {
  const { u, order } = await farm('pl-import')
  const first = await order(day(1), 2, { import_ref: 'shop:77' })
  ok(await call(u, 'PATCH', `/api/orders/${first.id}`, { delivery_date: day(2) }))
  const again = ok(await call(u, 'POST', '/api/orders', { customer_id: first.order.customer_id, delivery_date: day(1), import_ref: 'shop:77', lines: first.order.lines.map((l) => ({ product_id: l.product_id, qty_ordered: 9 })) }))
  assert.deepEqual([again.existing, again.id, again.order.delivery_date, again.order.lines[0].qty_ordered], [true, first.id, day(2), 2])
  assert.equal(ok(await call(u, 'GET', '/api/orders')).count, 1)
})

test('an estimate stays a draft when edited; confirming it makes it an ordinary order', async () => {
  const { u, order } = await farm('pl-estimate')
  const o = (await order(day(3), 2, { status: 'draft' })).order
  await as(u).q('update orders set is_estimate = true, auto_deliver = false where id = $1', [o.id])
  const saved = ok(await call(u, 'PUT', `/api/orders/${o.id}`, { lines: [{ id: o.lines[0].id, qty_ordered: 4 }] })).order
  assert.deepEqual([saved.status, saved.is_estimate], ['draft', true])
  const sure = ok(await call(u, 'PATCH', `/api/orders/${o.id}`, { status: 'confirmed' })).order
  assert.deepEqual([sure.status, sure.is_estimate], ['confirmed', false])
  const [row] = await as(u).q('select auto_deliver from orders where id = $1', [o.id])
  assert.equal(row.auto_deliver, true)
})

test('a loss to check is listed with its question until somebody answers, and the record stays', async () => {
  const { u, sow } = await farm('pl-loss')
  const id = await sow(day(-20), 3)
  const loss = ok(await call(u, 'POST', '/api/discards', { planting_id: id, trays: 3 }), 201).id
  await as(u).q("update discards set check_note = 'The sheet still shows them' where id = $1", [loss])
  const one = async () => ok(await call(u, 'GET', '/api/discards')).discards[0]
  assert.deepEqual([(await one()).check_note, (await one()).checked_on], ['The sheet still shows them', null])
  ok(await call(u, 'POST', `/api/discards/${loss}/checked`, {}))
  assert.deepEqual([(await one()).trays, (await one()).checked_on], [3, day(0)])
})

test('each batch says whether it is ready on the day, and what has gone by then', () => {
  const row = (sown, due, opens_on, planned) => ({ crop_id: 1, sown, due, planned, trays_remaining: 1, parts: [{ opens_on }] })
  const shelf = [
    row('2026-12-01', '2026-12-19', '2026-12-18', []),
    row('2026-11-23', '2026-12-11', '2026-12-10', [{ day: '2026-12-11', trays: 1 }]),
  ]
  const say = (day) => batchesOn(shelf, 1, day).map((b) => batchState(b, day, '2026-12-11'))
  assert.deepEqual(say('2026-12-11').map((s) => s.label), ['Ready today', 'Not ready until Sat 19 Dec'])
  assert.deepEqual(say('2026-12-17').map((s) => s.tone), ['gone', 'wait'])
  assert.equal(say('2026-12-18')[1].label, 'Can cut early, ready Sat 19 Dec')
})

test('a batch is tagged for the week it is ready; a second sowing of a crop for that week gets its own colour', () => {
  const sowings = [{ crop_id: 1, sown: '2026-12-01', due: '2026-12-14' }, { crop_id: 1, sown: '2026-12-04', due: '2026-12-17' }]
  const tag = tagger(sowings)
  assert.equal(tag(1, '2026-12-01', '2026-12-14').colour, 'Yellow')
  assert.equal(tag(1, '2026-12-04', '2026-12-17').colour, 'Purple')
  assert.equal(tag(2, '2026-12-04', '2026-12-17').colour, 'Yellow')        // another crop, one sowing that week
  assert.equal(tag(2, '2026-12-11', '2026-12-21').words, '21–27 Dec')
})

test('tag colours work by themselves: a colour a week, a second one for a second planting of a crop, and a new tray joins in', () => {
  // one batch of each crop a week, ready on Thursdays: the week sets the colour, whatever the crop
  const weeks = ['2026-12-10', '2026-12-17', '2026-12-24', '2026-12-31', '2027-01-07', '2027-01-14', '2027-01-21']
  const sowings = weeks.flatMap((due, i) => [1, 2].map((crop_id) => ({ crop_id, sown: addDays(due, -16), due })))
  const tag = tagger(sowings)
  assert.deepEqual(weeks.map((due) => tag(1, addDays(due, -16), due).colour), ['Orange', 'Yellow', 'Green', 'Blue', 'Pink', 'Orange', 'Yellow'])      // five colours, round and round
  assert.deepEqual(weeks.map((due) => tag(2, addDays(due, -16), due).colour), weeks.map((due) => tag(1, addDays(due, -16), due).colour))
  // a second batch of one crop for the same week, sown on a different day: the later one gets a second colour, the other crop is untouched
  const more = [...sowings, { crop_id: 1, sown: '2026-12-04', due: '2026-12-17' }]
  const again = tagger(more)
  assert.equal(again(1, '2026-12-01', '2026-12-17').colour, 'Yellow')
  assert.equal(again(1, '2026-12-04', '2026-12-17').colour, 'Purple')
  assert.equal(again(2, '2026-12-01', '2026-12-17').colour, 'Yellow')
  // a tray sown a day after the first is the same sowing, so the same colour
  assert.equal(tagger([...sowings, { crop_id: 1, sown: '2026-12-02', due: '2026-12-17' }])(1, '2026-12-02', '2026-12-17').colour, 'Yellow')
})
