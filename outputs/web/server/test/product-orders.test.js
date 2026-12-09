import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

// Orders are for PRODUCTS: a product id, a quantity and a price. The price is the customer's own price if they have one, else the
// product's default price. Rota lines, the forecast, weekly sales and cost snapshots all understand product lines too.
let u, other, radish, pea, mixCrop
let cafe, shop, box, salad, packBox
before(async () => {
  await setup()
  radish = await mkCatalogueCrop('po-radish', { name: 'Po Radish' })
  pea = await mkCatalogueCrop('po-pea', { name: 'Po Pea' })
  mixCrop = await mkCatalogueCrop('po-mix', { name: 'Po Mix', is_mix: true })
  u = await mkUser('product-orders'); other = await mkUser('product-orders-other')

  cafe = ok(await call(u, 'POST', '/api/customers', { name: 'PO Cafe', order_pattern: 'random' }), 201).id
  shop = ok(await call(u, 'POST', '/api/customers', { name: 'PO Shop', order_pattern: 'standing' }), 201).id
  packBox = ok(await call(u, 'POST', '/api/costs/items', { name: 'PO Box', kind: 'consumable', unit: 'each', category: 'packaging' }), 201).id
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: packBox, purchased_on: '2026-01-01', price_paid: 50, pack_size: 100 }), 201)   // 0.50 each
  salad = ok(await call(u, 'POST', '/api/products', {
    name: 'PO Salad box', crops: [{ crop_id: radish, grams: 40 }, { crop_id: pea, grams: 60 }], packaging: [{ item_id: packBox, qty: 1 }],
    default_price: 3.5, customer_prices: [{ customer_id: shop, unit_price: 3 }],
  }), 201).item
  box = ok(await call(u, 'POST', '/api/products', { name: 'PO Unpriced box', crops: [{ crop_id: radish, grams: 50 }] }), 201).item
})
after(teardown)

const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const order = (cust, date, lines, extra = {}) => call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: date, lines, ...extra })

test('product shows its default price and each customer\'s own price', async () => {
  const p = ok(await call(u, 'GET', `/api/products/${salad.id}`)).item
  close(p.default_price, 3.5)
  assert.deepEqual(p.customer_prices.map((c) => [c.customer_id, c.unit_price]), [[shop, 3]])
  assert.equal(ok(await call(u, 'GET', `/api/products/${box.id}`)).item.default_price, null)
  const a = ok(await call(u, 'GET', `/api/products/${salad.id}/price?customer_id=${shop}`)); close(a.price, 3); assert.equal(a.source, 'customer')
  const b = ok(await call(u, 'GET', `/api/products/${salad.id}/price?customer_id=${cafe}`)); close(b.price, 3.5); assert.equal(b.source, 'default')
  const c = ok(await call(u, 'GET', `/api/products/${salad.id}/price`)); close(c.price, 3.5); assert.equal(c.source, 'default')
  assert.equal(ok(await call(u, 'GET', `/api/products/${box.id}/price`)).price, null)
})

test('an order line is a product + quantity + price: customer price beats default, a given price beats both', async () => {
  const o1 = ok(await order(shop, '2026-12-14', [{ product_id: salad.id, qty_ordered: 10 }]), 201).order
  const l1 = o1.lines[0]
  assert.equal(l1.product_id, salad.id); assert.equal(l1.product_name, 'PO Salad box'); assert.equal(l1.name, 'PO Salad box'); assert.equal(l1.crop_id, null)
  close(l1.unit_price, 3); close(l1.line_total, 30); close(o1.lines_total, 30)               // shop has its own price

  const o2 = ok(await order(cafe, '2026-12-14', [{ product_id: salad.id, qty_ordered: 4 }]), 201).order
  close(o2.lines[0].unit_price, 3.5); close(o2.lines_total, 14)                              // cafe has none: default price

  const o3 = ok(await order(cafe, '2026-12-15', [{ product_id: salad.id, qty_ordered: 2, unit_price: 2.25 }]), 201).order
  close(o3.lines[0].unit_price, 2.25)                                                        // typed price wins

  // no price at all is refused, never guessed
  const noPrice = await order(cafe, '2026-12-16', [{ product_id: box.id, qty_ordered: 1 }])
  assert.equal(noPrice.status, 400); assert.match(noPrice.error, /no price/i)
  close(ok(await order(cafe, '2026-12-16', [{ product_id: box.id, qty_ordered: 1, unit_price: 1 }]), 201).order.lines[0].unit_price, 1)

  // adding a line to an existing order uses the same rule
  const added = ok(await call(u, 'POST', `/api/orders/${o1.id}/lines`, { product_id: box.id, qty_ordered: 1, unit_price: 2 }), 201)
  assert.equal((await call(u, 'POST', `/api/orders/${o1.id}/lines`, { product_id: salad.id, qty_ordered: 1 })).status, 409)   // one line per product per order
  assert.equal(added.order.lines.length, 2)
  assert.deepEqual(ok(await call(u, 'GET', `/api/orders?lines=true&customer_id=${shop}`)).orders.find((o) => o.id === o1.id).lines.map((l) => l.name).sort(), ['PO Salad box', 'PO Unpriced box'])
})

test('changing a price later never rewrites an order already placed', async () => {
  const before = ok(await order(cafe, '2026-12-17', [{ product_id: salad.id, qty_ordered: 2 }]), 201).order
  close(before.lines[0].unit_price, 3.5)
  ok(await call(u, 'PATCH', `/api/products/${salad.id}`, { default_price: 5 }))             // today's default row is edited in place
  close(ok(await call(u, 'GET', `/api/products/${salad.id}`)).item.default_price, 5)
  close(ok(await call(u, 'GET', `/api/orders/${before.id}`)).order.lines[0].unit_price, 3.5)   // old line keeps the price charged
  close(ok(await order(cafe, '2026-12-18', [{ product_id: salad.id, qty_ordered: 1 }]), 201).order.lines[0].unit_price, 5)
  ok(await call(u, 'PATCH', `/api/products/${salad.id}`, { default_price: 3.5 }))
})

test('dated price history: an older price still applies to older dates; removing a customer price falls back to the default', async () => {
  const hist = ok(await call(u, 'POST', '/api/products', { name: 'PO History' }), 201).item
  ok(await call(u, 'POST', '/api/product-prices', { product_id: hist.id, unit_price: 2.9, valid_from: '2026-01-01' }), 201)
  ok(await call(u, 'PATCH', `/api/products/${hist.id}`, { default_price: 3.1 }))              // ends the 2.9 row yesterday, starts 3.1 today
  const rows = ok(await call(u, 'GET', `/api/product-prices?product_id=${hist.id}`)).items
  assert.equal(rows.length, 2)
  assert.ok(rows.find((r) => r.unit_price === 2.9).valid_to)
  close(ok(await call(u, 'GET', `/api/products/${hist.id}/price?date=2026-06-01`)).price, 2.9)
  close(ok(await call(u, 'GET', `/api/products/${hist.id}/price`)).price, 3.1)
  // an order delivered back then is charged the price of the day
  close(ok(await order(cafe, '2026-06-01', [{ product_id: hist.id, qty_ordered: 1 }]), 201).order.lines[0].unit_price, 2.9)

  // a customer's price can be changed and removed
  ok(await call(u, 'PATCH', `/api/products/${salad.id}`, { customer_prices: [{ customer_id: shop, unit_price: 2.8 }] }))
  close(ok(await call(u, 'GET', `/api/products/${salad.id}/price?customer_id=${shop}`)).price, 2.8)
  ok(await call(u, 'PATCH', `/api/products/${salad.id}`, { customer_prices: [] }))
  const gone = ok(await call(u, 'GET', `/api/products/${salad.id}/price?customer_id=${shop}`))
  close(gone.price, 3.5); assert.equal(gone.source, 'default')
  ok(await call(u, 'PATCH', `/api/products/${salad.id}`, { customer_prices: [{ customer_id: shop, unit_price: 3 }] }))   // put it back
  assert.equal((await call(u, 'PATCH', `/api/products/${salad.id}`, { customer_prices: [{ customer_id: shop, unit_price: 1 }, { customer_id: shop, unit_price: 2 }] })).status, 400)
  assert.equal((await call(u, 'PATCH', `/api/products/${salad.id}`, { default_price: -1 })).status, 400)
})

test('a line is a product or (older data) a crop, never both and never neither; products in use cannot be deleted', async () => {
  assert.equal((await order(cafe, '2026-12-19', [{ product_id: salad.id, crop_id: radish, qty_ordered: 1, unit_price: 1 }])).status, 400)
  assert.equal((await order(cafe, '2026-12-19', [{ qty_ordered: 1, unit_price: 1 }])).status, 400)
  close(ok(await order(cafe, '2026-12-19', [{ crop_id: radish, qty_ordered: 1, unit_price: 1 }]), 201).order.lines[0].unit_price, 1)   // older crop lines still work
  assert.equal((await call(u, 'DELETE', `/api/products/${salad.id}`)).status, 409)            // orders use it
  const spare = ok(await call(u, 'POST', '/api/products', { name: 'PO Spare', default_price: 1 }), 201).id
  ok(await call(u, 'DELETE', `/api/products/${spare}`))
  // someone else's product cannot be ordered, and nobody else sees prices
  const theirs = ok(await call(other, 'POST', '/api/products', { name: 'Their box', default_price: 9 }), 201).id
  assert.notEqual((await order(cafe, '2026-12-19', [{ product_id: theirs, qty_ordered: 1, unit_price: 1 }])).status, 201)
  assert.equal((await call(other, 'GET', `/api/product-prices?product_id=${salad.id}`)).count, 0)
  assert.equal((await call(other, 'GET', `/api/products/${salad.id}/price`)).status, 404)
})

test('standing orders for a product make orders at the customer\'s price; sales roll up by product', async () => {
  ok(await call(u, 'POST', '/api/rota', { customer_id: shop, product_id: salad.id, weekday: 5, qty: 6 }), 201)     // Fridays
  assert.equal((await call(u, 'POST', '/api/rota', { customer_id: shop, weekday: 5, qty: 1 })).status, 400)          // needs a product or a crop
  const wk = ok(await call(u, 'GET', '/api/rota/week?start=2026-12-21'))
  const fri = wk.days.find((d) => d.weekday === 5)
  assert.equal(fri.lines[0].name, 'PO Salad box'); assert.equal(fri.lines[0].product_id, salad.id)
  const gen = ok(await call(u, 'POST', '/api/orders/generate', { from: '2026-12-25', to: '2026-12-25' }), 201)
  assert.equal(gen.created, 1); assert.equal(gen.orders[0].status, 'confirmed')
  const o = ok(await call(u, 'GET', `/api/orders/${gen.orders[0].id}`)).order
  assert.equal(o.lines[0].product_id, salad.id); close(o.lines[0].unit_price, 3); close(o.lines_total, 18)          // shop's own price

  const weekly = ok(await call(u, 'GET', '/api/sales/weekly?from=2026-12-21&to=2026-12-27'))
  const w = weekly.weeks.find((x) => x.week_start === '2026-12-21')
  const row = w.products.find((p) => p.product_id === salad.id)
  assert.equal(row.items_sold, 6); close(row.revenue, 18); assert.equal(w.crops.length, 0)
})

test('forecast: a product order becomes grams of each crop in its recipe, mixes are split, empty products are reported', async () => {
  const sow = ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: '2026-06-01', trays: 1 }), 201).id
  ok(await call(u, 'POST', '/api/harvests', { planting_id: sow, harvested_on: '2026-06-08', trays: 1, yield_g: 200 }), 201)
  ok(await call(u, 'PUT', `/api/guide/${radish}`, { days_to_harvest: 7 }))
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 9 }))                    // (no logged yield for pea: grams are known, trays are not)
  const day = '2027-02-04'   // a Thursday: the Friday standing order is not due
  const base = ok(await call(u, 'GET', `/api/forecast?from=${day}&to=${day}`)).items.find((i) => i.crop_id === radish)
  assert.equal(base, undefined)
  ok(await order(cafe, day, [{ product_id: salad.id, qty_ordered: 10 }]), 201)                // 10 x (40 g radish + 60 g pea)
  const f = ok(await call(u, 'GET', `/api/forecast?from=${day}&to=${day}`))
  close(f.items.find((i) => i.crop_id === radish).grams_needed, 400)
  close(f.items.find((i) => i.crop_id === pea).grams_needed, 600)
  assert.equal(f.items.find((i) => i.crop_id === radish).trays_needed, 2)                     // 400 g / 200 g per tray
  assert.deepEqual(f.missing.product_crops, [])

  const empty = ok(await call(u, 'POST', '/api/products', { name: 'PO Empty', default_price: 2 }), 201).item
  ok(await order(cafe, day, [{ product_id: empty.id, qty_ordered: 1 }]), 201)
  const g = ok(await call(u, 'GET', `/api/forecast?from=${day}&to=${day}`))
  assert.ok(g.missing.product_crops.some((m) => m.product_id === empty.id)); assert.equal(g.complete, false)

  // a mix crop inside a product is split by the mix's parts (radish 60 %, pea 40 %)
  const m = ok(await call(u, 'PUT', `/api/crops/${mixCrop}/mix`, { components: [{ crop_id: radish, share_pct: 60 }, { crop_id: pea, share_pct: 40 }] }))
  assert.equal(m.count, 2)
  const mixProduct = ok(await call(u, 'POST', '/api/products', { name: 'PO Mix punnet', crops: [{ crop_id: mixCrop, grams: 100 }], default_price: 4 }), 201).item
  const day2 = '2027-02-11'
  ok(await order(cafe, day2, [{ product_id: mixProduct.id, qty_ordered: 3 }]), 201)           // 300 g of mix = 180 radish + 120 pea
  const h = ok(await call(u, 'GET', `/api/forecast?from=${day2}&to=${day2}`))
  close(h.items.find((i) => i.crop_id === radish).grams_needed, 180); close(h.items.find((i) => i.crop_id === pea).grams_needed, 120)
})

test('cost snapshot of a product line: crop grams x cost per gram + packaging, written down when the line is logged', async () => {
  const compost = ok(await call(u, 'POST', '/api/costs/items', { name: 'PO Compost', kind: 'consumable', unit: 'L', category: 'compost' }), 201).id
  ok(await call(u, 'POST', '/api/costs/purchases', { item_id: compost, purchased_on: '2026-01-01', price_paid: 10, pack_size: 10 }), 201)   // 1 per litre
  ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: compost, qty_per_tray: 2 }), 201)                                // 2 per tray, 200 g per tray -> 0.01 per g
  const p = ok(await call(u, 'POST', '/api/products', { name: 'PO Radish punnet', crops: [{ crop_id: radish, grams: 40 }], packaging: [{ item_id: packBox, qty: 1 }], default_price: 3 }), 201).item
  const o = ok(await order(cafe, '2027-03-01', [{ product_id: p.id, qty_ordered: 5 }]), 201).order
  const l = o.lines[0]
  close(l.unit_cost, 0.4 + 0.5)                                                                // 40 g x 0.01 + one box at 0.50
  close(l.line_cost, 4.5); close(l.line_profit, 15 - 4.5)
  assert.equal(l.cost_snapshot.product_name, 'PO Radish punnet')
  assert.equal(l.cost_snapshot.packaging[0].item, 'PO Box')
  // a product whose crop has no recipe is not given a made-up cost
  const o2 = ok(await order(cafe, '2027-03-01', [{ product_id: salad.id, qty_ordered: 1 }]), 201).order
  assert.equal(o2.lines[0].unit_cost, null); assert.ok(o2.lines[0].cost_snapshot.missing.length > 0); assert.equal(o2.unpriced_lines, 1)
})
