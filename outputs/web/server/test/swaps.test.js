import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'
import { addDays, isoDow, todayIso } from '../harvestplan.js'

// A crop still short after its sowing day: spare trays from the same mixes make it up before anybody is asked to sow late, and nobody is asked
// for a sowing that cannot be ready. Days are set around today: harvest and deliver in 9 and 10 days, sowing day the day before yesterday.
const today = todayIso(), day = (n) => addDays(today, n), SOWN = day(-2)
const dows = (...n) => n.map((x) => isoDow(day(x))).sort()
const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const crops = {}
let n = 0

/** A farm where a tray of everything is 100 g and grows in 11 days. `products` = { name: { crop: grams } }, `orders` = [[day, product, qty]], `sown` = { crop: trays }. */
async function farm({ products, orders, sown = {}, on = SOWN, days = {} }) {
  const u = await mkUser(`swaps-${n += 1}`)
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: dows(9, 10), delivery_days: dows(9, 10), planting_days: dows(-2) }))
  for (const [name, id] of Object.entries(crops)) ok(await call(u, 'PATCH', `/api/guide/${id}`, { days_to_harvest: days[name] ?? 11, est_yield_g_per_tray: 100 }))
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe', order_pattern: 'random' }), 201).id, ids = {}
  for (const [name, parts] of Object.entries(products))
    ids[name] = ok(await call(u, 'POST', '/api/products', { name, default_price: 3, crops: Object.entries(parts).map(([c, grams]) => ({ crop_id: crops[c], grams })) }), 201).id
  for (const [d, p, qty] of orders) ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(d), lines: [{ product_id: ids[p], qty_ordered: qty }] }), 201)
  for (const [c, trays] of Object.entries(sown)) await sow(u, c, trays, on)
  return u
}
const sow = (u, c, trays, on = SOWN) => as(u).q('insert into plantings (user_id, crop_id, sown_on, trays) values ($1, $2, $3, $4)', [u.id, crops[c], on, trays])
const plan = async (u) => ok(await call(u, 'GET', `/api/forecast?from=${today}&to=${day(41)}`))
const row = async (u, c) => { const i = (await plan(u)).items.find((x) => x.crop_id === crops[c]); return [i.trays_to_sow, i.swap?.trays ?? 0, ...(i.swap?.with ?? []).map((s) => `${s.grams} ${s.crop_name}`)] }

const MIX = { mix: { pea: 100, sun: 100 } }, NINE = [[9, 'mix', 4], [10, 'mix', 5]]      // 9 trays of each
before(async () => {
  await setup()
  for (const c of ['pea', 'sun', 'radish']) crops[c] = await mkCatalogueCrop(`swp-${c}`, { name: `Swp ${c}` })
})
after(teardown)

test('spare trays of a crop in the same mix are used before more is sown', async () => {
  const u = await farm({ products: MIX, orders: NINE, sown: { pea: 7, sun: 11 } })
  assert.deepEqual(await row(u, 'pea'), [0, 2, '200 Swp sun'])
  assert.deepEqual(await row(u, 'sun'), [0, 0])
  assert.ok(!ok(await call(u, 'GET', '/api/reminders?days=7')).sow.length)                 // the reminders agree
})

test('without spare trays the late sowing is still asked for', async () => {
  assert.deepEqual(await row(await farm({ products: MIX, orders: NINE, sown: { pea: 7, sun: 9 } }), 'pea'), [2, 0])
})

test('at most a third is swapped, and the rest is still sown', async () => {
  assert.deepEqual(await row(await farm({ products: MIX, orders: NINE, sown: { pea: 5, sun: 20 } }), 'pea'), [1, 3, '300 Swp sun'])
})

test('a crop sold on its own is never replaced', async () => {
  const u = await farm({ products: { peas: { pea: 100 }, suns: { sun: 100 } }, orders: [[10, 'peas', 9], [10, 'suns', 1]], sown: { pea: 7, sun: 20 } })
  assert.deepEqual(await row(u, 'pea'), [2, 0])
})

test('the same spare trays are not used twice', async () => {
  const u = await farm({ products: { mix: { pea: 100, sun: 100, radish: 100 } }, orders: NINE, sown: { pea: 7, radish: 7, sun: 12 } })      // 4 short, 3 spare
  const a = await row(u, 'pea'), b = await row(u, 'radish')
  assert.deepEqual([a[0] + b[0], a[1] + b[1]], [1, 3])
})

test('spare trays of another week do not count', async () => {
  const u = await farm({ products: MIX, orders: NINE, sown: { pea: 7, sun: 9 } })
  await sow(u, 'sun', 5, day(-9))                                                            // ready the week before
  assert.deepEqual(await row(u, 'pea'), [2, 0])
})

test('a sowing that still has its day to come is left as planned', async () => {
  const u = await farm({ products: MIX, orders: [[16, 'mix', 9]] })                          // sowing day in 5 days
  await sow(u, 'sun', 20, day(0))
  assert.deepEqual(await row(u, 'pea'), [9, 0])
})

test('a number you set yourself stands', async () => {
  const u = await farm({ products: MIX, orders: NINE, sown: { pea: 7, sun: 11 } })
  const i = (await plan(u)).items.find((x) => x.crop_id === crops.pea)
  ok(await call(u, 'POST', '/api/sow-changes', { changes: [{ crop_id: crops.pea, days: i.plan_days, trays: 9 }] }))
  assert.deepEqual(await row(u, 'pea'), [2, 0])
})

test('nobody is asked for a sowing that cannot be ready, and the orders it leaves short are still listed', async () => {
  const u = await farm({ products: { peas: { pea: 100 } }, orders: [[9, 'peas', 3]] })        // sown today it is cut in 10 days at the soonest
  const f = await plan(u), i = f.items[0]
  assert.deepEqual([i.trays_to_sow, i.too_late_trays], [0, 3])
  assert.deepEqual(f.uncovered.map((x) => [x.crop_id, x.trays_short]), [[crops.pea, 3]])
})

test('an order spare trays make up is not listed as one nothing can cover', async () => {
  const u = await farm({ products: MIX, orders: [[9, 'mix', 9]], sown: { pea: 7, sun: 11 } })
  const f = await plan(u)
  assert.deepEqual(await row(u, 'pea'), [0, 2, '200 Swp sun'])
  assert.deepEqual(f.uncovered, [])
})

test('a sowing missed altogether is not half covered: its spare goes to the crop that can still be put right', async () => {
  const u = await farm({ products: { mix: { pea: 100, sun: 100, radish: 100 } }, orders: NINE, sown: { pea: 7, sun: 11 }, days: { radish: 16 } })   // radish: none sown, too late now
  assert.deepEqual(await row(u, 'radish'), [0, 0])
  assert.deepEqual(await row(u, 'pea'), [0, 2, '200 Swp sun'])
})

test('the closest fit is offered first, and the other crops that would do are named', async () => {
  const u = await farm({ products: { mix: { pea: 100, sun: 100, radish: 100 } }, orders: NINE, sown: { pea: 7, sun: 11, radish: 15 } })
  assert.deepEqual(await row(u, 'pea'), [0, 2, '200 Swp sun'])
  assert.deepEqual((await plan(u)).items.find((x) => x.crop_id === crops.pea).swap.or.map((x) => x.crop_name), ['Swp radish'])
})
