import { after, before, mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// End-to-end through the HTTP API for everything the front end will call: settings, crops, costs, customers, rota, prices,
// orders, payments, profit, forecast, reminders, experiments.
let u, radish, pea, mix
before(async () => {
  // The shared rota, orders and overdue reminders in this file are dated around this Wednesday.
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T12:00:00Z') })
  await setup()
  u = await mkUser('api')
  radish = await mkCatalogueCrop('api-radish', { name: 'API Radish' })
  pea = await mkCatalogueCrop('api-pea', { name: 'API Pea', category: 'legume' })
  mix = await mkCatalogueCrop('api-mix', { name: 'API Mix', category: 'mix', is_mix: true })
})
after(async () => { mock.timers.reset(); await teardown() })

const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }

test('settings: defaults until saved, partial updates, validation', async () => {
  const d = ok(await call(u, 'GET', '/api/settings')).settings
  assert.equal(d.currency, 'GBP'); assert.equal(d.saved, false); assert.deepEqual(d.delivery_days, [])
  const s = ok(await call(u, 'PUT', '/api/settings', { currency: 'eur', delivery_days: [5, 2, 5], rota_week1_start: '2026-11-02', tray_name: '1020 tray', tray_length_cm: 54, tray_width_cm: 27.5 })).settings
  assert.equal(s.currency, 'EUR'); assert.deepEqual(s.delivery_days, [2, 5]); assert.equal(s.rota_week1_start, '2026-11-02'); assert.equal(s.saved, true)
  assert.equal(ok(await call(u, 'PUT', '/api/settings', { default_unit: 'bag' })).settings.currency, 'EUR')       // partial: rest kept
  for (const bad of [{ currency: 'pounds' }, { delivery_days: [8] }, { timezone: 'Mars/Base' }, { rota_week1_start: '2026-13-40' }, { tray_length_cm: -1 }, {}]) {
    assert.equal((await call(u, 'PUT', '/api/settings', bad)).status, 400, JSON.stringify(bad))
  }
  ok(await call(u, 'PUT', '/api/settings', { currency: 'GBP', default_unit: 'punnet', delivery_days: [], rota_week1_start: null }))
})

test('crops: catalogue plus your own custom crops, mixes, and catalogue crops are read-only', async () => {
  const mine = ok(await call(u, 'POST', '/api/crops', { name: 'My Special Shoot', crop_group: 'Shoots', category: 'shoot', allergens: ['celery'] }), 201)
  ok(await call(u, 'POST', '/api/crops', { name: 'My Special Shoot', crop_group: 'Shoots', category: 'shoot' }), 201)     // same name: slug gets a suffix
  const list = ok(await call(u, 'GET', '/api/crops?custom=true')).crops
  assert.equal(list.length, 2); assert.ok(list.every((c) => c.is_custom))
  assert.ok(ok(await call(u, 'GET', '/api/crops')).crops.some((c) => c.id === radish && !c.is_custom))
  for (const bad of [{ name: 'X', crop_group: 'G', category: 'veg' }, { name: 'X', crop_group: 'G', category: 'herb', allergens: ['kale'] }, { crop_group: 'G', category: 'herb' }]) {
    assert.equal((await call(u, 'POST', '/api/crops', bad)).status, 400)
  }
  ok(await call(u, 'PATCH', `/api/crops/${mine.id}`, { notes: 'tasty' }))
  assert.equal((await call(u, 'PATCH', `/api/crops/${radish}`, { notes: 'x' })).status, 404)              // catalogue crop
  assert.equal((await call(u, 'DELETE', `/api/crops/${radish}`)).status, 404)
  const other = await mkUser('api-other')
  assert.equal((await call(other, 'GET', '/api/crops?custom=true')).crops.length, 0)
  assert.equal((await call(other, 'POST', '/api/plantings', { crop_id: mine.id, sown_on: '2026-11-01', trays: 1 })).status, 400)   // not theirs to use

  // a crop in use cannot be deleted
  ok(await call(u, 'POST', '/api/plantings', { crop_id: mine.id, sown_on: '2026-11-01', trays: 1 }), 201)
  assert.equal((await call(u, 'DELETE', `/api/crops/${mine.id}`)).status, 409)

  // mixes: parts by weight, max 100%
  ok(await call(u, 'PUT', `/api/crops/${mix}/mix`, { components: [{ crop_id: radish, share_pct: 60 }, { crop_id: pea, share_pct: 40 }] }))
  const m = ok(await call(u, 'GET', `/api/crops/${mix}/mix`))
  assert.equal(m.total_pct, 100); assert.equal(m.components.length, 2)
  assert.equal((await call(u, 'PUT', `/api/crops/${mix}/mix`, { components: [{ crop_id: radish, share_pct: 70 }, { crop_id: pea, share_pct: 40 }] })).status, 400)
  assert.equal((await call(u, 'PUT', `/api/crops/${radish}/mix`, { components: [{ crop_id: pea, share_pct: 50 }] })).status, 400)   // radish is not a mix
  assert.equal(ok(await call(u, 'GET', `/api/crops/${mix}/mix`)).components.length, 2)                                      // failed save changed nothing
  assert.equal((await call(other, 'GET', `/api/crops/${mix}/mix`)).components.length, 0)                                    // mix recipes are per user
})

test('costs: items, purchases, recipes and per-tray totals follow price changes', async () => {
  const compost = ok(await call(u, 'POST', '/api/costs/items', { name: 'Compost A 50L', kind: 'consumable', unit: 'L', category: 'compost' }), 201).id
  const seed = ok(await call(u, 'POST', '/api/costs/items', { name: 'Radish seed', kind: 'consumable', unit: 'g', category: 'seed' }), 201).id
  assert.equal((await call(u, 'POST', '/api/costs/items', { name: 'Compost A 50L', kind: 'consumable', unit: 'L' })).status, 409)   // duplicate name
  assert.equal((await call(u, 'POST', '/api/costs/items', { name: 'Bad', kind: 'gadget', unit: 'L' })).status, 400)
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: compost, purchased_on: '2026-10-01', price_paid: 8.5, pack_size: 50, supplier: 'Garden Co' }), 201)
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: seed, purchased_on: '2026-10-01', price_paid: 22, pack_size: 1000 }), 201)
  assert.equal((await call(u, 'POST', '/api/costs/purchases', { item_id: seed, purchased_on: '2026-10-01', price_paid: 22, pack_size: 0 })).status, 400)
  ok(await call(u, 'PUT', `/api/guide/${radish}`, { seed_g_per_tray: 30, days_to_harvest: 7 }))
  ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: compost, qty_per_tray: 1.5 }), 201)
  ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: seed, from_planting_guide: true }), 201)
  assert.equal((await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: seed, qty_per_tray: 5, from_planting_guide: true })).status, 400)  // a quantity or the guide, not both
  assert.equal((await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: seed, qty_per_tray: 5 })).status, 409)                        // already in the recipe
  assert.equal((await call(u, 'POST', '/api/costs/recipes', { crop_id: pea, item_id: seed })).status, 400)          // needs a quantity or the guide

  const items = ok(await call(u, 'GET', '/api/costs/items?kind=consumable')).items
  close(items.find((i) => i.id === compost).unit_cost, 0.17)
  const recipe = ok(await call(u, 'GET', `/api/costs/recipes?crop_id=${radish}`)).items
  assert.equal(recipe.length, 2); close(recipe.reduce((a, r) => a + r.cost_per_tray, 0), 0.915)

  ok(await call(u, 'POST', '/api/costs/equipment', { item_id: (await call(u, 'POST', '/api/costs/items', { name: '1020 tray', kind: 'equipment', unit: 'each', category: 'tray' })).id,
    purchased_on: '2026-10-01', quantity: 50, price_each: 2, method: 'per_use', life_uses: 100 }), 201)
  ok(await call(u, 'POST', '/api/costs/overheads', { item_id: (await call(u, 'POST', '/api/costs/items', { name: 'Rent', kind: 'overhead', unit: 'month', category: 'rent' })).id,
    amount: 365, frequency: 'yearly', valid_from: '2026-01-01' }), 201)
  assert.equal((await call(u, 'POST', '/api/costs/overheads', { item_id: compost, valid_from: '2026-01-01' })).status, 400)   // needs amount+frequency or watts etc.

  let t = ok(await call(u, 'GET', '/api/costs/per-tray'))
  close(t.tray_depreciation, 0.02); close(t.overhead_per_day, 1)
  assert.equal(t.overhead_per_tray, null)                                    // nothing sown in the last 28 days: no invented share
  close(t.crops.find((c) => c.crop_id === radish).consumables_per_tray, 0.915)
  assert.equal(t.crops.find((c) => c.crop_id === radish).lines_missing_cost, 0)
  // price rise flows through; a recipe line whose item was never bought makes the total unknown rather than wrong
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: compost, purchased_on: '2026-12-01', price_paid: 10, pack_size: 50 }), 201)
  close(ok(await call(u, 'GET', '/api/costs/per-tray')).crops[0].consumables_per_tray, 1.5 * 0.2 + 0.66)
  ok(await call(u, 'PUT', '/api/costs/settings', { default_unit_cost_method: 'average_recent', average_recent_n: 2 }))
  close(ok(await call(u, 'GET', '/api/costs/per-tray')).crops[0].consumables_per_tray, 1.5 * 0.185 + 0.66)
  assert.equal((await call(u, 'PUT', '/api/costs/settings', { average_recent_n: 0 })).status, 400)
  ok(await call(u, 'PUT', '/api/costs/settings', { default_unit_cost_method: 'latest', average_recent_n: 3 }))
})

let regular, randomCafe, shop
test('customers, rota, prices and pack weights', async () => {
  regular = ok(await call(u, 'POST', '/api/customers', { name: 'Regular Restaurant', customer_type: 'restaurant', order_pattern: 'standing', terms: 'invoice', payment_days: 14 }), 201).id
  randomCafe = ok(await call(u, 'POST', '/api/customers', { name: 'Random Cafe', customer_type: 'cafe' }), 201).id          // pattern defaults to random
  shop = ok(await call(u, 'POST', '/api/customers', { name: 'Village Shop', customer_type: 'farm_shop', order_pattern: 'standing', terms: 'sale_and_return' }), 201).id
  assert.equal((await call(u, 'POST', '/api/customers', { name: 'Regular Restaurant' })).status, 409)
  assert.equal((await call(u, 'POST', '/api/customers', { name: 'Bad', order_pattern: 'sometimes' })).status, 400)
  assert.equal((await call(u, 'POST', '/api/customers', {})).status, 400)
  assert.equal(ok(await call(u, 'GET', '/api/customers?active=true')).count, 3)
  assert.equal(ok(await call(u, 'GET', '/api/customers?order_pattern=random')).count, 1)

  // random customers (no set amount) cannot have a rota
  const r = await call(u, 'POST', '/api/rota', { customer_id: randomCafe, crop_id: radish, weekday: 5, qty: 3 })
  assert.equal(r.status, 400); assert.match(r.error, /random/)
  ok(await call(u, 'POST', '/api/rota', { customer_id: regular, crop_id: radish, weekday: 5, qty: 12, valid_from: '2026-01-01' }), 201)
  ok(await call(u, 'POST', '/api/rota', { customer_id: regular, crop_id: radish, weekday: 5, cycle: 'week1', qty: 3, valid_from: '2026-01-01' }), 201)
  ok(await call(u, 'POST', '/api/rota', { customer_id: shop, crop_id: radish, weekday: 5, qty: 6, valid_from: '2026-01-01' }), 201)
  assert.equal((await call(u, 'POST', '/api/rota', { customer_id: regular, crop_id: radish, weekday: 9, qty: 1 })).status, 400)
  assert.equal(ok(await call(u, 'GET', `/api/rota?customer_id=${regular}`)).count, 2)
  assert.equal((await call(u, 'PATCH', `/api/customers/${randomCafe}`, { order_pattern: 'standing' })).status, 200)
  ok(await call(u, 'PATCH', `/api/customers/${randomCafe}`, { order_pattern: 'random' }))
  assert.equal((await call(u, 'PATCH', `/api/customers/${regular}`, { order_pattern: 'random' })).status, 400)          // still has live rota lines

  ok(await call(u, 'POST', '/api/pack-weights', { crop_id: radish, unit: 'punnet', grams: 50 }), 201)
  ok(await call(u, 'POST', '/api/pack-weights', { crop_id: mix, grams: 100 }), 201)
  assert.equal((await call(u, 'POST', '/api/pack-weights', { crop_id: radish, grams: 60 })).status, 409)                 // one weight per crop+unit
  assert.equal((await call(u, 'POST', '/api/pack-weights', { crop_id: radish, grams: 0 })).status, 400)
})

test('rota week view and generating orders from the rota (no price: draft, never a guessed price)', async () => {
  assert.equal((await call(u, 'POST', '/api/orders/generate', { from: '2026-11-06', to: '2026-11-13' })).status, 400)   // week-1 line but no anchor set yet
  ok(await call(u, 'PUT', '/api/settings', { rota_week1_start: '2026-11-04' }))                                        // any date inside a week 1
  const wk = ok(await call(u, 'GET', '/api/rota/week?start=2026-11-09'))
  assert.equal(wk.start, '2026-11-09'); assert.equal(wk.rota_week, 2)
  assert.equal(wk.days[4].lines.length, 2)                                                                              // Friday: Regular (12) + Shop (6), no week-1 line
  const wk1 = ok(await call(u, 'GET', '/api/rota/week?start=2026-11-02'))
  assert.equal(wk1.rota_week, 1); assert.equal(wk1.days[4].lines.length, 3)

  const g = ok(await call(u, 'POST', '/api/orders/generate', { from: '2026-11-06', to: '2026-11-13' }), 201)
  assert.equal(g.created, 4); assert.equal(g.skipped_existing, 0)                                                       // 2 Fridays x 2 customers
  assert.ok(g.orders.every((o) => o.status === 'draft' && o.missing_prices.length === 1))
  const regWeek1 = (await call(u, 'GET', `/api/orders?customer_id=${regular}&from=2026-11-06&to=2026-11-06`)).orders[0]
  const detail = ok(await call(u, 'GET', `/api/orders/${regWeek1.id}`)).order
  assert.equal(detail.lines.length, 1); assert.equal(detail.lines[0].qty_ordered, 15)                                   // 12 every-week + 3 week-1, one line
  assert.equal(detail.source, 'rota'); assert.equal(detail.lines[0].unit_price, 0)
  const again = ok(await call(u, 'POST', '/api/orders/generate', { from: '2026-11-06', to: '2026-11-13' }), 201)
  assert.equal(again.created, 0); assert.equal(again.skipped_existing, 4)                                              // safe to run twice
  assert.equal((await call(u, 'POST', '/api/orders/generate', { from: '2026-11-13', to: '2026-11-06' })).status, 400)
  assert.equal((await call(u, 'POST', '/api/orders/generate', { from: '2026-01-01', to: '2026-12-31' })).status, 400)

  // add the default price list, clear the drafts, generate again: now confirmed and priced
  ok(await call(u, 'POST', '/api/prices', { crop_id: radish, unit: 'punnet', unit_price: 3, valid_from: '2026-01-01' }), 201)
  ok(await call(u, 'POST', '/api/prices', { customer_id: shop, crop_id: radish, unit: 'punnet', unit_price: 2.5, valid_from: '2026-01-01' }), 201)
  for (const o of (await call(u, 'GET', '/api/orders?source=rota&to=2026-11-13')).orders) ok(await call(u, 'DELETE', `/api/orders/${o.id}`))
  const none = ok(await call(u, 'POST', '/api/orders/generate', { from: '2026-11-06', to: '2026-11-13' }), 201)       // deleted deliveries stay deleted...
  assert.equal(none.created, 0); assert.ok(none.skipped_deleted > 0)
  const g2 = ok(await call(u, 'POST', '/api/orders/generate', { from: '2026-11-06', to: '2026-11-13', include_deleted: true }), 201)   // ...unless asked for
  assert.equal(g2.created, 4); assert.ok(g2.orders.every((o) => o.status === 'confirmed' && o.missing_prices.length === 0))
  const shopOrder = (await call(u, 'GET', `/api/orders?customer_id=${shop}&from=2026-11-06&to=2026-11-06`)).orders[0]
  close(shopOrder.total, 15)                                                                                            // 6 x 2.50: the shop's own price
  close((await call(u, 'GET', `/api/orders?customer_id=${regular}&from=2026-11-13&to=2026-11-13`)).orders[0].total, 36)  // 12 x 3 (week 2: no week-1 line)

  // a cancelled generated order stays cancelled when generating again
  ok(await call(u, 'PATCH', `/api/orders/${shopOrder.id}`, { status: 'cancelled' }))
  assert.equal(ok(await call(u, 'POST', '/api/orders/generate', { from: '2026-11-06', to: '2026-11-06' }), 201).created, 0)
})

test('orders: one-off orders for random customers, price lookup, delivery with returns, payments, receivables', async () => {
  const noPrice = await call(u, 'POST', '/api/orders', { customer_id: randomCafe, delivery_date: '2026-11-20', lines: [{ crop_id: pea, qty_ordered: 4 }] })
  assert.equal(noPrice.status, 400); assert.match(noPrice.error, /no price/i)
  assert.equal((await call(u, 'POST', '/api/orders', { customer_id: randomCafe, delivery_date: '2026-11-20', lines: [] })).status, 400)
  const o = ok(await call(u, 'POST', '/api/orders', {
    customer_id: randomCafe, delivery_date: '2026-11-20', delivery_charge: 2,
    lines: [{ crop_id: radish, qty_ordered: 7 }, { crop_id: pea, qty_ordered: 2, unit_price: 4.5 }] }), 201).order    // radish priced from the list, pea by hand
  assert.equal(o.source, 'ad_hoc'); assert.equal(o.status, 'confirmed')
  close(o.lines.find((l) => l.crop_id === radish).unit_price, 3); close(o.total, 7 * 3 + 2 * 4.5 + 2)
  assert.equal((await call(u, 'POST', `/api/orders/${o.id}/lines`, { crop_id: pea, qty_ordered: 1, unit_price: 1 })).status, 409)   // one line per crop

  // delivered short, some come back (sale or return) -> total follows what sold
  const radishLine = o.lines.find((l) => l.crop_id === radish)
  const d = ok(await call(u, 'POST', `/api/orders/${o.id}/deliver`, { lines: [{ id: radishLine.id, qty_delivered: 6, qty_returned: 1 }] })).order
  assert.equal(d.status, 'delivered')
  assert.equal(d.lines.find((l) => l.crop_id === pea).qty_delivered, 2)                                               // unmentioned lines: in full
  close(d.total, 5 * 3 + 9 + 2)
  assert.equal((await call(u, 'PATCH', `/api/order-lines/${radishLine.id}`, { qty_returned: 9 })).status, 400)       // cannot return more than delivered

  // payments in several goes
  const p1 = ok(await call(u, 'POST', `/api/orders/${o.id}/payments`, { amount: 10, paid_on: '2026-11-25', method: 'cash' }), 201)
  close(p1.order.balance_owed, 16)
  assert.equal((await call(u, 'POST', `/api/orders/${o.id}/payments`, { amount: -5 })).status, 400)
  const rec = ok(await call(u, 'GET', '/api/receivables'))
  const mine = rec.items.find((r) => r.id === o.id)
  close(mine.balance_owed, 16); assert.ok(mine.days_overdue >= 0)
  assert.ok(rec.items.every((r) => r.balance_owed > 0))
  const p2 = ok(await call(u, 'POST', `/api/orders/${o.id}/payments`, { amount: 16 }), 201)
  close(p2.order.balance_owed, 0)
  ok(await call(u, 'DELETE', `/api/order-payments/${p1.id}`))
  close(ok(await call(u, 'GET', `/api/orders/${o.id}`)).order.balance_owed, 10)

  const sum = (await call(u, 'GET', '/api/customers/summary')).customers.find((c) => c.customer_id === randomCafe)
  assert.equal(sum.orders, 1); close(sum.balance_owed, 10)
  assert.equal(ok(await call(u, 'GET', '/api/orders?unpaid=true')).orders.some((x) => x.id === o.id), true)
  assert.equal((await call(u, 'PATCH', `/api/orders/${o.id}`, { delivery_date: '2020-01-01' })).status, 400)          // before the order date
  assert.equal((await call(u, 'PATCH', `/api/orders/${o.id}`, { status: 'lost' })).status, 400)
})

test('profit: sales minus costs for a period, with failed trays and equipment included', async () => {
  const p = ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: '2026-11-01', trays: 4 }), 201)
  ok(await call(u, 'POST', '/api/discards', { planting_id: p.id, discarded_on: '2026-11-07', trays: 1, reason: 'mould' }), 201)
  ok(await call(u, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: '2026-11-08', trays: 3, yield_g: 600 }), 201)
  const mk = async (name, kind, unit, category) => (await call(u, 'POST', '/api/costs/items', { name, kind, unit, category })).id
  ok(await call(u, 'POST', '/api/costs/equipment', { item_id: await mk('Big light', 'equipment', 'each', 'light'), purchased_on: '2026-01-01', price_each: 730, method: 'straight_line', life_years: 2 }), 201)
  ok(await call(u, 'POST', '/api/costs/equipment', { item_id: await mk('Scissors', 'equipment', 'each', 'tool'), purchased_on: '2026-11-03', price_each: 6, method: 'expense_now' }), 201)
  ok(await call(u, 'POST', '/api/orders', { customer_id: regular, delivery_date: '2026-11-05', delivery_charge: 5, lines: [{ crop_id: radish, qty_ordered: 10, unit_price: 3 }] }), 201)
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: (await call(u, 'GET', '/api/costs/items')).items.find((i) => i.name === 'Compost A 50L').id, purchased_on: '2026-11-30', price_paid: 100, pack_size: 50 }), 201)   // later price rise must not change November

  // Nov 1-10. Revenue = every confirmed/delivered order delivering in the window: the 35 added above plus the generated rota orders.
  const r = ok(await call(u, 'GET', '/api/profit?from=2026-11-01&to=2026-11-10'))
  assert.equal(r.days, 10)
  const nov = (await call(u, 'GET', '/api/orders?from=2026-11-01&to=2026-11-10')).orders.filter((o) => ['confirmed', 'delivered'].includes(o.status))
  close(r.revenue, nov.reduce((a, o) => a + o.total, 0)); assert.ok(r.revenue >= 35)
  close(r.costs.consumables, 4 * 0.915, 0.2)                               // 4 trays (3 harvested + 1 discarded) x (1.5 L compost + 30 g seed), priced as at the day
  close(r.costs.consumables_wasted, 0.915, 0.1)
  close(r.costs.tray_depreciation, 4 * 0.02)
  close(r.costs.overheads, 10)                                             // rent 365/yr = 1/day x 10 days
  close(r.costs.equipment_depreciation, 10)                                // 730 over 2 years = 1/day x 10 days
  close(r.costs.equipment_expensed, 6)
  assert.equal(r.trays_harvested, 3); assert.equal(r.trays_discarded, 1)
  close(r.profit, r.revenue - r.costs.total)
  assert.equal(r.recipe_lines_missing_cost, 0)
  // a different period only picks up its own days
  const oneDay = ok(await call(u, 'GET', '/api/profit?period=day&date=2026-11-08'))
  assert.equal(oneDay.from, '2026-11-08'); close(oneDay.costs.overheads, 1); assert.equal(oneDay.trays_harvested, 3)
  const month = ok(await call(u, 'GET', '/api/profit?period=month&date=2026-11-15'))
  assert.equal(month.from, '2026-11-01'); assert.equal(month.to, '2026-11-30'); assert.equal(month.days, 30)
  assert.equal(ok(await call(u, 'GET', '/api/profit?period=week&date=2026-11-12')).from, '2026-11-09')
  assert.equal(ok(await call(u, 'GET', '/api/profit?period=year&date=2026-11-12')).to, '2026-12-31')
  assert.ok(ok(await call(u, 'GET', '/api/profit?period=all')).days >= 1)
  assert.equal((await call(u, 'GET', '/api/profit?from=2026-11-10&to=2026-11-01')).status, 400)
  assert.equal((await call(u, 'GET', '/api/profit?period=decade')).status, 400)
  // price rise on 30 Nov: November costs stay as they were, so the period before it is unchanged
  close(ok(await call(u, 'GET', '/api/profit?from=2026-11-01&to=2026-11-10')).costs.consumables, r.costs.consumables)
  close(ok(await call(u, 'GET', '/api/profit?from=2026-12-01&to=2026-12-02')).costs.consumables, 0)
})

test('forecast and reminders: orders -> grams -> trays -> sow date; gaps are reported, not guessed', async () => {
  // user_crop_stats now holds 200 g/tray for radish (600 g from 3 trays); guide says 7 days
  const f0 = ok(await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-12-11'))
  const r0 = f0.items.find((i) => i.crop_id === radish)
  assert.equal(r0.sow_by, '2026-12-04'); assert.equal(r0.days_to_harvest, 7); close(r0.yield_g_per_tray, 200)
  // Friday 11 Dec: Regular 12 + Shop 6 = 18 punnets x 50 g = 900 g -> 5 trays (4.5 rounded up); week 2 of the rota, no week-1 line
  const wk = ok(await call(u, 'GET', '/api/rota/week?start=2026-12-07'))
  close(r0.grams_needed, 900); assert.equal(r0.trays_needed, 5); assert.equal(r0.trays_to_sow, 5)
  assert.ok(wk.rota_week === 1 || wk.rota_week === 2)

  // a one-off order adds to the same sow date; a mix is split by its parts (radish 60%, pea 40% - pea has no yield data)
  ok(await call(u, 'POST', '/api/orders', { customer_id: randomCafe, delivery_date: '2026-12-11', lines: [{ crop_id: radish, qty_ordered: 4, unit_price: 3 }, { crop_id: mix, qty_ordered: 2, unit_price: 5 }] }), 201)
  const f1 = ok(await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-12-11'))
  const r1 = f1.items.find((i) => i.crop_id === radish)
  close(r1.grams_needed, 900 + 200 + 120); assert.equal(r1.trays_needed, Math.ceil(1220 / 200))                       // 4x50 + 2 mixes x 100 g x 60%
  assert.ok(f1.missing.days_to_harvest.some((m) => m.crop_id === pea)); assert.equal(f1.complete, false)               // pea: no days to harvest known yet
  assert.equal(f1.items.find((i) => i.crop_id === pea), undefined)
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 9 }))
  const f1b = ok(await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-12-11'))
  assert.ok(f1b.missing.yield.some((m) => m.crop_id === pea))                                                           // ...then: no logged yield yet
  const peaItem = f1b.items.find((i) => i.crop_id === pea)
  close(peaItem.grams_needed, 80); assert.equal(peaItem.trays_needed, null); assert.equal(peaItem.trays_to_sow, null)

  // trays already sown on the sow date are subtracted
  ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: '2026-12-04', trays: 2 }), 201)
  assert.equal(ok(await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-12-11')).items.find((i) => i.crop_id === radish).trays_to_sow, r1.trays_needed - 2)

  // a unit with no pack weight is listed as missing, not turned into grams
  ok(await call(u, 'POST', '/api/orders', { customer_id: randomCafe, delivery_date: '2026-12-11', lines: [{ crop_id: radish, qty_ordered: 1, unit: 'tub', unit_price: 9 }] }), 201)
  assert.ok(ok(await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-12-11')).missing.pack_weights.some((m) => m.unit === 'tub'))
  assert.equal((await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-01-01')).status, 400)

  // harvest days / planting days move the dates back to a day you actually work
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: [4], planting_days: [1] }))                                  // harvest Thursdays, sow Mondays
  const f2 = ok(await call(u, 'GET', '/api/forecast?from=2026-12-11&to=2026-12-11')).items.find((i) => i.crop_id === radish)
  assert.equal(f2.deliveries[0].harvest_by, '2026-12-10'); assert.equal(f2.sow_by, '2026-11-30')                       // Thu 10 Dec - 7 = Thu 3 Dec -> Mon 30 Nov
  ok(await call(u, 'PUT', '/api/settings', { harvest_days: [], planting_days: [] }))

  const rem = ok(await call(u, 'GET', '/api/reminders?days=7'))
  for (const k of ['sow', 'harvest', 'deliveries', 'unpaid']) assert.ok(Array.isArray(rem[k]), k)
  assert.ok(rem.sow.some((s) => s.crop_id === radish && s.overdue))                                                      // 4 Dec was before today (9 Dec 2026)
  assert.equal((await call(u, 'GET', '/api/reminders?days=0')).status, 400)
})

test('experiments: arms of a test, with results per variant', async () => {
  const e = ok(await call(u, 'POST', '/api/experiments', { title: 'Seed rate', variable: 'grams per tray', hypothesis: 'More seed, more yield', crop_id: radish, status: 'running', started_on: '2026-11-01' }), 201)
  ok(await call(u, 'POST', '/api/experiment-trays', { experiment_id: e.id, variant: 'control 30 g', trays: 2, yield_g: 400 }), 201)
  ok(await call(u, 'POST', '/api/experiment-trays', { experiment_id: e.id, variant: 'control 30 g', trays: 2, yield_g: 440 }), 201)
  ok(await call(u, 'POST', '/api/experiment-trays', { experiment_id: e.id, variant: '40 g', trays: 4, yield_g: 1000 }), 201)
  ok(await call(u, 'POST', '/api/experiment-trays', { experiment_id: e.id, variant: '40 g', trays: 1 }), 201)            // not harvested yet
  const res = ok(await call(u, 'GET', `/api/experiments/${e.id}/results`))
  const ctl = res.variants.find((v) => v.variant === 'control 30 g'); const hi = res.variants.find((v) => v.variant === '40 g')
  assert.equal(ctl.trays, 4); close(ctl.yield_g_per_tray, 210)
  assert.equal(hi.trays, 5); close(hi.yield_g_per_tray, 250)                                                             // only harvested trays count towards the average
  assert.equal((await call(u, 'POST', '/api/experiments', { title: 'x', variable: 'y', status: 'maybe' })).status, 400)
  assert.equal((await call(u, 'POST', '/api/experiments', { title: 'x', variable: 'y', started_on: '2026-11-10', ended_on: '2026-11-01' })).status, 400)
  ok(await call(u, 'PATCH', `/api/experiments/${e.id}`, { status: 'finished', conclusion: '40 g wins' }))
  assert.equal(ok(await call(u, 'GET', '/api/experiments?status=finished')).count, 1)
  const other = await mkUser('exp-other')
  assert.equal((await call(other, 'GET', `/api/experiments/${e.id}/results`)).status, 404)
  assert.equal((await call(other, 'POST', '/api/experiment-trays', { experiment_id: e.id, variant: 'sneak', trays: 1 })).status, 400)
})
