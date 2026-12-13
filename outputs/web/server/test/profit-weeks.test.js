// Weekly cost and profit, counted the way the farm's tracker did: trays when they come ready, packaging, monthly bills split over the weeks.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
const close = (a, b, eps = 0.001) => assert.ok(Math.abs(a - b) < eps, `${a} is not ${b}`)
let radish
before(async () => { await setup(); radish = await mkCatalogueCrop('weeks-radish') })
after(teardown)

async function farm(name) {
  const u = await mkUser(name)
  const item = async (n, kind, category, price) => {
    const id = ok(await call(u, 'POST', '/api/costs/items', { name: n, kind, unit: 'each', category }), 201).id
    if (price != null) ok(await call(u, 'POST', '/api/costs/purchases', { item_id: id, purchased_on: '2026-01-01', price_paid: price, pack_size: 1 }), 201)
    return id
  }
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: [3, 4, 5] }))                          // the week ends on Friday
  ok(await call(u, 'PUT', `/api/guide/${radish}`, { days_to_harvest: 10 }))
  ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: await item('Compost', 'consumable', 'compost', 2), qty_per_tray: 1 }), 201)
  const bill = async (n, category, amount, frequency) => ok(await call(u, 'POST', '/api/costs/overheads', { item_id: await item(n, 'overhead', category), basis: 'amount', amount, frequency, valid_from: '2026-01-01' }), 201)
  await bill('Electricity', 'electricity', 80, 'monthly')
  await bill('Fuel', 'delivery', 35, 'weekly')
  return { u, item }
}

test('a farm week: trays cost when they come ready, bills are split over the Fridays, packaging counts', async () => {
  const { u, item } = await farm('weeks-one')
  const punnet = await item('Punnet', 'consumable', 'packaging', 0.5)
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: radish, grams: 50 }], packaging: [{ item_id: punnet, qty: 1 }] }), 201).id
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe' }), 201).id
  ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: '2026-03-03', trays: 4 }), 201)          // ready Fri 13 March, never cut
  ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: '2026-03-12', lines: [{ product_id: box, qty_ordered: 6, unit_price: 5 }] }), 201)

  const w = ok(await call(u, 'GET', '/api/profit?period=week&date=2026-03-09'))
  assert.equal(w.from, '2026-03-07'); assert.equal(w.to, '2026-03-13')
  assert.equal(w.trays_ready, 4); close(w.costs.consumables, 8); close(w.costs.packaging, 3)
  close(w.costs.overheads, 80 / 4 + 35)                                    // March 2026 has four Fridays
  close(w.profit, 30 - (8 + 3 + 20 + 35))
  // May 2026 has five Fridays: the same monthly bill, in smaller shares
  close(ok(await call(u, 'GET', '/api/profit?period=week&date=2026-05-04')).costs.overheads, 80 / 5 + 35)
})

test('months are the finished weeks, and weeks before costs are counted show sales only', async () => {
  const { u } = await farm('weeks-two')
  const first = ok(await call(u, 'GET', '/api/profit/weeks?weeks=13'))
  assert.equal(first.counted_from, null)                                   // nothing sown: nothing to count from
  assert.ok(first.weeks.every((w) => w.costs === null && w.profit === null))
  assert.ok(first.weeks.every((w) => new Date(`${w.ends}T00:00:00Z`).getUTCDay() === 5))

  const done = first.weeks.filter((w) => w.complete)
  ok(await call(u, 'PUT', '/api/costs/settings', { counted_from: done.at(-3).ends }))
  const w = ok(await call(u, 'GET', '/api/profit/weeks?weeks=13'))
  assert.equal(w.counted_from, done.at(-3).ends)
  assert.equal(w.weeks.filter((x) => x.complete && x.costs).length, 3)
  for (const m of w.months) {
    const its = w.weeks.filter((x) => x.complete && x.ends.startsWith(m.month))
    assert.equal(m.weeks, its.length)
    if (its.length && its.every((x) => x.costs)) close(m.costs.total, its.reduce((a, x) => a + x.costs.total, 0))
    else assert.equal(m.profit, null)
  }
  assert.equal(ok(await call(u, 'GET', '/api/costs/settings')).settings.counted_from, done.at(-3).ends)
})

test('Home shows the new Friday bar only from the first scheduled harvest', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-05T12:00Z') })
  const { u } = await farm('home-window')
  const { signAccessToken } = await import('../auth/tokens.js')
  const latest = async () => {
    // Moving the clock ahead by days expires the original test session.
    u.token = await signAccessToken({ id: u.id, role: 'member' })
    const { weeks } = ok(await call(u, 'GET', '/api/profit/weeks?weeks=8&home=1'))
    assert.equal(weeks.length, 8)
    return weeks.at(-1).ends
  }
  assert.equal(await latest(), '2026-12-04')
  t.mock.timers.setTime(Date.parse('2026-12-08T23:59Z'))
  assert.equal(await latest(), '2026-12-04')
  t.mock.timers.setTime(Date.parse('2026-12-09T00:00Z'))
  assert.equal(await latest(), '2026-12-11')
  ok(await call(u, 'POST', '/api/day-moves', { kind: 'harvest', moves: [{ from: '2026-12-09', to: '2026-12-11' }] }))
  assert.equal(await latest(), '2026-12-04')
  t.mock.timers.setTime(Date.parse('2026-12-10T00:00Z'))
  assert.equal(await latest(), '2026-12-11')
})

test('Money opens Monday–Sunday sales on the first cut and retains older sales across views', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T23:59Z') })
  const { u } = await farm('money-window')
  const customer_id = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe' }), 201).id
  for (const [delivery_date, unit_price] of [['2022-01-03', 7], ['2026-12-06', 9], ['2026-12-07', 11], ['2026-12-09', 13], ['2026-12-11', 15]]) {
    ok(await call(u, 'POST', '/api/orders', { customer_id, delivery_date, lines: [{ crop_id: radish, qty_ordered: 1, unit_price }] }), 201)
  }
  const report = async (path) => ok(await call(u, 'GET', '/api/' + path + '?money=1'))
  const check = async (current, first) => {
    const r = await report('profit/weeks')
    assert.equal(r.first_harvest, first)
    assert.equal(r.weeks[0].revenue, 7)
    assert.equal(r.weeks.at(-2).revenue, 9)
    assert.equal(r.weeks.at(-1).week_start, '2026-12-07')
    assert.equal(r.weeks.at(-1).ends, '2026-12-13')
    assert.equal(r.weeks.at(-1).revenue, current)
    assert.equal((await report('sales/customers')).rows.reduce((a, w) => a + w.revenue, 0), 16 + current)
    assert.equal((await report('sales/weekly')).total_revenue, 16 + current)
  }
  await check(0, '2026-12-09')
  ok(await call(u, 'PUT', '/api/costs/settings', { counted_from: '2026-12-07' }))
  t.mock.timers.setTime(Date.parse('2026-12-09T00:01Z'))
  await check(24, '2026-12-09')
  ok(await call(u, 'POST', '/api/day-moves', { kind: 'harvest', moves: [{ from: '2026-12-09', to: '2026-12-11' }] }))
  await check(0, '2026-12-10')
})

test('Money ranges include whole weeks across year boundaries and short months', async () => {
  const { moneyRangeStart } = await import('../../src/lib.js')
  const start = (range) => moneyRangeStart('2026-12-12', range)
  assert.equal(start('1'), '2026-11-09')
  assert.equal(start('3'), '2026-09-07')
  assert.equal(start('6'), '2026-06-08')
  assert.equal(start('12'), '2025-12-08')
  assert.ok(start('all') < '2022-01-03')
  assert.equal(moneyRangeStart('2021-03-31', '1'), '2021-03-01')
})
