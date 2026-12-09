import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, call, close, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'

// Costs are written down when a tray is sown / an order line is added, and later price changes never rewrite them.
let u, cropId, custId, compost
const q = async (sql, p) => (await pool.query(sql, p)).rows
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)

before(async () => {
  await setup()
  cropId = await mkCatalogueCrop('snap-crop')
  u = await mkUser('snap')
  compost = (await q("insert into cost_items (user_id,name,kind,unit,category) values ($1,'Compost','consumable','L','compost') returning id", [u.id]))[0].id
  await q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,$3,10,50)', [u.id, compost, day(-60)])     // 0.20 / L
  await q('insert into recipe_lines (user_id,crop_id,item_id,qty_per_tray) values ($1,$2,$3,2)', [u.id, cropId, compost])                       // 0.40 / tray
  await q("insert into pack_weights (user_id,crop_id,unit,grams) values ($1,$2,'punnet',50)", [u.id, cropId])
  custId = (await q("insert into customers (user_id,name,order_pattern) values ($1,'Snap Cafe','random') returning id", [u.id]))[0].id
  // one harvest so grams per tray is known: 200 g per tray
  const { id: pid } = await call(u, 'POST', '/api/plantings', { crop_id: cropId, sown_on: day(-20), trays: 2 })
  await call(u, 'POST', '/api/harvests', { planting_id: pid, harvested_on: day(-10), trays: 2, yield_g: 400 })
})
after(teardown)

test('a tray logs what it cost on its sowing day, and a later price rise does not change it', async () => {
  const made = await call(u, 'POST', '/api/plantings', { crop_id: cropId, sown_on: day(-5), trays: 3 })
  assert.equal(made.status, 201)
  const find = async () => (await call(u, 'GET', '/api/plantings')).plantings.find((p) => p.id === made.id)
  close((await find()).tray_cost, 0.4)
  close((await find()).total_cost, 1.2)

  await q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,$3,25,50)', [u.id, compost, day(-1)])     // 0.50 / L
  close((await find()).tray_cost, 0.4)                                                    // still what it cost then
  const fresh = await call(u, 'POST', '/api/plantings', { crop_id: cropId, sown_on: day(0), trays: 1 })
  close((await call(u, 'GET', '/api/plantings')).plantings.find((p) => p.id === fresh.id).tray_cost, 1.0)   // a new tray uses the new price

  // the database refuses to rewrite a logged number unless it is deliberate
  await assert.rejects(as(u).q('update plantings set tray_cost = 9 where id = $1', [made.id]), /locked/)
})

test('an order line logs its unit cost; price changes later leave order profit alone', async () => {
  // compost is 0.50/L today (the yesterday purchase): 2 L = 1.00 per tray / 200 g per tray * 50 g punnet = 0.25 per punnet
  const o = await call(u, 'POST', '/api/orders', { customer_id: custId, delivery_date: day(0), lines: [{ crop_id: cropId, qty_ordered: 10, unit: 'punnet', unit_price: 3 }] })
  assert.equal(o.status, 201)
  const line = o.order.lines[0]
  close(line.unit_cost, 0.25)
  assert.ok(line.cost_snapshot.parts.length === 1)
  const before = (await call(u, 'GET', `/api/orders/${o.id}`)).order

  await q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,$3,100,50)', [u.id, compost, day(0)])     // 2.00 / L
  const after = (await call(u, 'GET', `/api/orders/${o.id}`)).order
  close(after.cost, before.cost)
  close(after.profit, before.profit)
  close(after.profit, 30 - 2.5)

  await assert.rejects(as(u).q('update order_lines set unit_cost = 0 where id = $1', [line.id]), /locked/)
})

test('an unpriced line stays empty (never guessed) and can be filled in later', async () => {
  const crop2 = await mkCatalogueCrop('snap-crop-2')
  const o = await call(u, 'POST', '/api/orders', { customer_id: custId, delivery_date: day(0), lines: [{ crop_id: crop2, qty_ordered: 2, unit: 'punnet', unit_price: 3 }] })
  const l = o.order.lines[0]
  assert.equal(l.unit_cost, null)
  assert.ok(l.cost_snapshot.missing.length > 0)
  assert.equal(o.order.unpriced_lines, 1)

  await q('insert into recipe_lines (user_id,crop_id,item_id,qty_per_tray) values ($1,$2,$3,1)', [u.id, crop2, compost])
  await q("insert into pack_weights (user_id,crop_id,unit,grams) values ($1,$2,'punnet',100)", [u.id, crop2])
  const p = await call(u, 'POST', '/api/plantings', { crop_id: crop2, sown_on: day(-12), trays: 1 })
  await call(u, 'POST', '/api/harvests', { planting_id: p.id, harvested_on: day(-6), trays: 1, yield_g: 100 })
  const fixed = await call(u, 'POST', `/api/orders/${o.id}/log-costs`, {})
  assert.notEqual(fixed.order.lines[0].unit_cost, null)
  assert.equal(fixed.order.unpriced_lines, 0)
})

test('profit by customer uses the logged costs and counts unpriced lines', async () => {
  const r = await call(u, 'GET', '/api/sales/customers')
  assert.equal(r.status, 200)
  const mine = r.rows.filter((x) => x.customer_id === custId)
  assert.ok(mine.length >= 1)
  const revenue = mine.reduce((a, x) => a + x.revenue, 0)
  const cost = mine.reduce((a, x) => a + x.cost, 0)
  close(revenue, 30 + 6)
  assert.ok(cost > 0)
  close(mine.reduce((a, x) => a + x.profit, 0), revenue - cost)
})

test('backfill prices old rows using the prices of their own day', async () => {
  const o = (await q("insert into orders (user_id,customer_id,delivery_date,order_date,status) values ($1,$2,$3,$3,'delivered') returning id", [u.id, custId, day(-40)]))[0].id
  await q("insert into order_lines (user_id,order_id,crop_id,qty_ordered,unit,unit_price) values ($1,$2,$3,5,'punnet',3)", [u.id, o, cropId])
  const r = await call(u, 'POST', '/api/snapshots/backfill', {})
  assert.equal(r.status, 200)
  const [l] = await q('select unit_cost::float8 as c, cost_snapshot from order_lines where order_id = $1', [o])
  assert.equal(l.cost_snapshot.basis, 'backfilled')
  assert.equal(l.cost_snapshot.as_of, day(-40))
  assert.ok(l.c != null)
})
