import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, cutWindow, isoDow, sowDayFor } from '../harvestplan.js'

// The sowing plan and the harvest plan must agree on which trays a week's deliveries are cut from. A sowing day that just misses the first cut of
// the week used to put the sowing back a whole week, and trays grown for one week were then counted for the next as well.
const WEEK = [3, 4, 5], PLANT = [1, 2, 7]                       // harvest and deliver Wednesday to Friday; sow Sunday to Tuesday
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
let u
const crops = {}
const plan = async (from, to) => ok(await call(u, 'GET', `/api/forecast?from=${from}&to=${to}`)).items
const row = (items, name, i = 0) => { const r = items.filter((x) => x.crop_id === crops[name])[i]; return r && [r.sow_by, r.trays_needed, r.already_sown, r.trays_to_sow] }

before(async () => {
  await setup()
  u = await mkUser('sowing-week')
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: WEEK, delivery_days: WEEK, planting_days: PLANT }))
  const guide = { pea: [11, 7], radish: [10, 2], onion: [16, 2], borage: [16, 1] }
  for (const [name, [days_to_harvest, sow_day]] of Object.entries(guide)) {
    crops[name] = await mkCatalogueCrop(`sw-${name}`, { name: `Sw ${name}` })
    ok(await call(u, 'PATCH', `/api/guide/${crops[name]}`, { days_to_harvest, sow_day, est_yield_g_per_tray: 100 }))
  }
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'SW Cafe', order_pattern: 'random' }), 201).id
  const p = ok(await call(u, 'POST', '/api/products', { name: 'SW mix', crops: Object.values(crops).map((crop_id) => ({ crop_id, grams: 100 })), default_price: 3 }), 201).id
  // two weeks: 7 trays of every crop, then 5 (Wednesday to Friday)
  for (const [d, qty] of [['2027-05-05', 1], ['2027-05-06', 2], ['2027-05-07', 4], ['2027-05-12', 1], ['2027-05-13', 2], ['2027-05-14', 2]])
    ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: d, lines: [{ product_id: p, qty_ordered: qty }] }), 201)
})
after(teardown)

test('a sowing day that just misses the first cut is not put back a week', async () => {
  const items = await plan('2027-05-05', '2027-05-07')
  assert.deepEqual(row(items, 'pea'), ['2027-04-25', 7, 0, 7])           // Sunday, 11 days: grown Thursday, cut a day early on Wednesday
  assert.deepEqual(row(items, 'onion'), ['2027-04-20', 7, 0, 7])         // Tuesday, 16 days: the same
  assert.deepEqual(row(items, 'radish'), ['2027-04-25', 7, 0, 7])        // Tuesday, 10 days, is two days late: the Sunday before is in time
  assert.deepEqual(row(items, 'borage'), ['2027-04-19', 7, 0, 7])        // Monday, 16 days: grown on Wednesday, as before
})

test('trays grown for one week are not counted for the next', async () => {
  for (const name of ['pea', 'radish'])
    await as(u).q('insert into plantings (user_id, crop_id, sown_on, trays) values ($1, $2, $3, $4)', [u.id, crops[name], '2027-04-26', 12])      // a day late, and 5 too many
  const items = await plan('2027-05-05', '2027-05-14')
  for (const name of ['pea', 'radish']) {
    assert.deepEqual(row(items, name, 0), ['2027-04-25', 7, 7, 0], name)
    assert.deepEqual(row(items, name, 1), ['2027-05-02', 5, 0, 5], name)
  }
})

test('whatever the growing days and sowing day, trays are ready for the week when any sowing day allows it', () => {
  const first = '2027-05-05'
  const covers = (d, days) => { const w = cutWindow(d, addDays(d, days), WEEK); return w.opens_on <= first && w.final_on >= first }
  for (let days = 5; days <= 25; days++) for (const own of [null, 1, 2, 3, 4, 5, 6, 7]) {
    const sowDays = own ? [own] : PLANT, d = sowDayFor(first, days, { cut: WEEK, sowDays, planting: PLANT })
    const possible = Array.from({ length: 8 }, (_, i) => addDays(first, 1 - days - i)).filter((x) => [...sowDays, ...PLANT].includes(isoDow(x)) && covers(x, days))
    assert.equal(covers(d, days), possible.length > 0, `${days} days, sowing day ${own}: ${d}`)
    if (own && possible.some((x) => isoDow(x) === own)) assert.equal(isoDow(d), own, `${days} days keeps its own sowing day`)
  }
})

test('without harvest days, or cutting every day, the sowing day is left alone', () => {
  for (const cut of [[], [1, 2, 3, 4, 5, 6, 7]]) assert.equal(sowDayFor('2027-05-07', 10, { cut, sowDays: [1], planting: PLANT }), '2027-04-26')
})
