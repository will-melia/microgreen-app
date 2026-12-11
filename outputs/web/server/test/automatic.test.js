// What the app does by itself: orders from standing orders, deliveries closed off after their day, the seed bag picked when sowing, costs filled in late.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

const day = (n) => { const d = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let pea, radish
before(async () => { await setup(); pea = await mkCatalogueCrop('auto-pea'); radish = await mkCatalogueCrop('auto-radish') })
after(teardown)

/** A customer who gets 4 boxes every week on tomorrow's weekday. */
async function farm(name, { price = 5 } = {}) {
  const u = await mkUser(name)
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe' }), 201).id
  const product = async (n, p) => ok(await call(u, 'POST', '/api/products', { name: n, ...(p == null ? {} : { default_price: p }), crops: [{ crop_id: pea, grams: 50 }] }), 201).id
  const box = await product('Box', price)
  const wd = dow(day(1))
  const put = (body) => call(u, 'PUT', '/api/standing-orders', { customer_id: cust, weekday: wd, cycle: 'every', ...body })
  ok(await put({ lines: [{ product_id: box, qty: 4 }] }))
  const orders = async () => ok(await call(u, 'GET', '/api/orders?lines=true')).orders.sort((a, b) => a.delivery_date.localeCompare(b.delivery_date))
  return { u, cust, box, product, wd, put, orders }
}

test('a standing order is already orders for the next four weeks, and stays in step with it', async () => {
  const { u, cust, box, product, put, orders } = await farm('auto-rota')
  assert.equal(ok(await call(u, 'GET', `/api/customers/${cust}`)).item.order_pattern, 'mixed')         // someone with a standing order is not a random customer any more
  let o = await orders()
  assert.deepEqual(o.map((x) => x.delivery_date), [day(1), day(8), day(15), day(22)])
  assert.ok(o.every((x) => x.status === 'confirmed' && x.source === 'rota' && x.lines[0].qty_ordered === 4 && x.lines[0].unit_price === 5))
  assert.equal((await orders()).length, 4)                                                              // looking again makes nothing new

  // one changed by hand and one invoiced are yours; the rest follow the standing order
  ok(await call(u, 'PUT', `/api/orders/${o[0].id}`, { lines: [{ id: o[0].lines[0].id, qty_ordered: 9 }] }))
  ok(await call(u, 'POST', `/api/orders/${o[1].id}/invoice`))
  const jar = await product('Jar', 2)
  ok(await put({ lines: [{ product_id: box, qty: 6 }, { product_id: jar, qty: 1 }] }))
  o = await orders()
  assert.deepEqual(o.map((x) => x.lines.map((l) => l.qty_ordered)), [[9], [4], [6, 1], [6, 1]])

  // a new price reaches the deliveries still to come, not the ones that are yours
  const { items: [p] } = await call(u, 'GET', `/api/products`)
  ok(await call(u, 'PATCH', `/api/products/${p.id}`, { default_price: 7 }))
  assert.deepEqual((await orders()).map((x) => x.lines.find((l) => l.product_id === box).unit_price), [5, 5, 7, 7])

  // ending it takes the untouched ones away
  ok(await put({ lines: [] }))
  assert.equal((await orders()).length, 2)
  assert.equal(ok(await call(u, 'GET', '/api/rota')).items.filter((r) => !r.valid_to || r.valid_to >= day(0)).length, 0)
})

test('a deleted, cancelled or moved delivery is not made again', async () => {
  const { u, orders } = await farm('auto-skip')
  const [a, b, c] = await orders()
  ok(await call(u, 'DELETE', `/api/orders/${a.id}`))
  ok(await call(u, 'PATCH', `/api/orders/${b.id}`, { status: 'cancelled' }))
  ok(await call(u, 'PUT', `/api/orders/${c.id}`, { delivery_date: day(16), lines: [{ id: c.lines[0].id, qty_ordered: 4 }] }))
  const o = await orders()
  assert.deepEqual(o.map((x) => [x.delivery_date, x.status]), [[day(8), 'cancelled'], [day(16), 'confirmed'], [day(22), 'confirmed']])
})

test('no price: the order waits as a draft and is confirmed by itself once there is one', async () => {
  const { u, box, orders } = await farm('auto-draft', { price: null })
  assert.ok((await orders()).every((o) => o.status === 'draft'))
  ok(await call(u, 'PATCH', `/api/products/${box}`, { default_price: 3 }))
  assert.ok((await orders()).every((o) => o.status === 'confirmed' && o.lines[0].unit_price === 3))
})

test('orders made before this existed: the ones that match are kept in step, the ones that do not are left alone', async () => {
  const { u, box, put, orders } = await farm('auto-old')
  const [a, b] = await orders()
  await as(u).q('update orders set follows_rota = null where id = any($1)', [[a.id, b.id]])
  await as(u).q('update order_lines set qty_ordered = 2 where order_id = $1', [a.id])
  await orders()                                                                                        // the first look works out which is which
  ok(await put({ lines: [{ product_id: box, qty: 5 }] }))
  assert.deepEqual((await orders()).map((o) => o.lines[0].qty_ordered), [2, 5, 5, 5])
})

test('changing a standing order ends the old one yesterday, so past weeks keep what they had', async () => {
  const { u, cust, box, wd, put } = await farm('auto-edit')
  await as(u).q('update customer_rota set valid_from = $2 where customer_id = $1', [cust, day(-30)])
  const rows = async () => ok(await call(u, 'GET', `/api/rota?customer_id=${cust}`)).items.map((r) => [r.qty, r.weekday, r.valid_from, r.valid_to]).sort((x, y) => x[2].localeCompare(y[2]))
  ok(await put({ lines: [{ product_id: box, qty: 4 }] }))                                               // nothing changed
  assert.deepEqual(await rows(), [[4, wd, day(-30), null]])
  ok(await put({ lines: [{ product_id: box, qty: 6 }] }))
  assert.deepEqual(await rows(), [[4, wd, day(-30), day(-1)], [6, wd, day(0), null]])
  ok(await put({ lines: [{ product_id: box, qty: 7 }] }))                                               // changed twice in a day: one row, not three
  assert.deepEqual(await rows(), [[4, wd, day(-30), day(-1)], [7, wd, day(0), null]])
  const other = (wd % 7) + 1
  ok(await put({ weekday: other, was: { weekday: wd, cycle: 'every' }, lines: [{ product_id: box, qty: 7 }] }))
  assert.deepEqual((await rows()).at(-1), [7, other, day(0), null]); assert.equal((await rows()).length, 2)
  assert.equal((await put({ weekday: other, lines: [{ product_id: box, qty: 1 }, { product_id: box, qty: 2 }] })).status, 400)
  const stranger = await mkUser('auto-edit2')
  assert.equal((await call(stranger, 'PUT', '/api/standing-orders', { customer_id: cust, weekday: wd, lines: [] })).status, 404)
})

test('every other week: say the first delivery day, never which week is week 1', async () => {
  const { u, box, put, orders, wd } = await farm('auto-fortnight')
  ok(await put({ was: { weekday: wd, cycle: 'every' }, cycle: 'fortnight', first_on: day(8), lines: [{ product_id: box, qty: 3 }] }))
  assert.deepEqual((await orders()).map((o) => o.delivery_date), [day(8), day(22)])
  ok(await put({ was: { weekday: wd, cycle: 'week1' }, cycle: 'fortnight', first_on: day(1), lines: [{ product_id: box, qty: 3 }] }))
  assert.deepEqual((await orders()).map((o) => o.delivery_date), [day(1), day(15)])
})

test('an order is delivered in full once its day has passed, unless you say it was not', async () => {
  const { u, cust, box } = await farm('auto-deliver')
  const mk = async (n, extra) => ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(n), lines: [{ product_id: box, qty_ordered: 3, unit_price: 5 }], ...extra }), 201).id
  const past = await mk(-2), today = await mk(0), draft = await mk(-2, { status: 'draft' })
  const get = async (id) => ok(await call(u, 'GET', `/api/orders/${id}`)).order
  assert.equal((await get(past)).status, 'delivered'); assert.equal((await get(past)).lines[0].qty_delivered, 3)
  assert.equal((await get(today)).status, 'confirmed'); assert.equal((await get(draft)).status, 'draft')
  ok(await call(u, 'PATCH', `/api/orders/${past}`, { status: 'confirmed' }))
  assert.equal((await get(past)).status, 'confirmed')                                                   // it stays "not delivered"
  ok(await call(u, 'PATCH', `/api/orders/${past}`, { delivery_date: day(-1) }))                          // ...until it has a new day
  assert.equal((await get(past)).status, 'delivered')
})

test('what people owe leaves out deliveries still to come', async () => {
  const { u, cust, box, orders } = await farm('auto-owed')
  ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(-3), lines: [{ product_id: box, qty_ordered: 2, unit_price: 5 }] }), 201)
  assert.equal(ok(await call(u, 'GET', '/api/receivables')).total_owed, 10)
  const sum = async () => ok(await call(u, 'GET', '/api/customers/summary')).customers[0]
  assert.equal((await sum()).balance_owed, 10); assert.equal((await sum()).orders, 1)
  const next = (await orders()).find((o) => o.delivery_date === day(1))
  ok(await call(u, 'POST', `/api/orders/${next.id}/invoice`))                                            // invoiced early: now it is owed
  assert.equal(ok(await call(u, 'GET', '/api/receivables')).total_owed, 30); assert.equal((await sum()).balance_owed, 30)
  const paid = ok(await call(u, 'POST', `/api/customers/${cust}/payments`, { amount: 10 }), 201).payments
  ok(await call(u, 'DELETE', `/api/order-payments/${paid[0].id}`))                                       // undo: the payment says which rows it made
  assert.equal((await sum()).balance_owed, 30)
})

test('sowing needs only the crop and how many trays: day, seed bag, grams and medium fill themselves in', async () => {
  const u = await mkUser('auto-sow')
  ok(await call(u, 'PUT', `/api/guide/${radish}`, { seed_g_per_tray: 30, medium: 'Coco coir', days_to_harvest: 7 }))
  const bag = async (ref, g, on, extra) => ok(await call(u, 'POST', '/api/seed-batches', { batch_ref: ref, crop_id: radish, crop_name: 'Radish', bought_g: g, purchased_on: on, ...extra }), 201).id
  const old = await bag('OLD', 60, day(-40)), fresh = await bag('NEW', 1000, day(-5))
  await bag('SKIP', 1000, day(-90), { tracking: 'ignored' })
  const bags = async () => Object.fromEntries(ok(await call(u, 'GET', '/api/seed-batches')).batches.map((b) => [b.batch_ref, b.status]))

  const first = ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, trays: 2 }), 201)
  assert.equal(first.seed_batch_id, old); assert.equal(first.started_bag, true)
  const [p] = ok(await call(u, 'GET', '/api/plantings')).plantings
  assert.equal(p.sown_on.slice(0, 10), day(0)); assert.equal(Number(p.seed_g_per_tray), 30); assert.equal(p.medium, 'Coco coir')
  assert.deepEqual(await bags(), { OLD: 'FINISHED', NEW: 'WAITING TO START', SKIP: 'IGNORED' })
  const second = ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, trays: 1 }), 201)         // the old bag is empty: the next one is opened
  assert.equal(second.seed_batch_id, fresh)
  ok(await call(u, 'DELETE', `/api/plantings/${second.id}`))                                             // undone: that bag is unopened again
  assert.equal((await bags()).NEW, 'WAITING TO START')

  const blank = ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, trays: 1, seed_batch_id: null, seed_g_per_tray: null, medium: null }), 201)
  const b = ok(await call(u, 'GET', '/api/plantings')).plantings.find((x) => x.id === blank.id)
  assert.deepEqual([b.seed_batch_id, b.seed_g_per_tray, b.medium], [null, null, null])                   // left blank on purpose
  const h = ok(await call(u, 'POST', '/api/harvests', { planting_id: first.id, trays: 1 }), 201)
  assert.equal(ok(await call(u, 'GET', '/api/harvests')).harvests.find((x) => x.id === h.id).harvested_on.slice(0, 10), day(0))
})

test('a cost that was missing is filled in once there is something to work it out from', async () => {
  const { u, cust, box } = await farm('auto-cost')
  const s = ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 2, sown_on: day(-10), seed_g_per_tray: 100 }), 201)
  ok(await call(u, 'POST', '/api/harvests', { planting_id: s.id, harvested_on: day(-1), trays: 2, yield_g: 400 }), 201)
  const id = ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(-1), lines: [{ product_id: box, qty_ordered: 1, unit_price: 5 }] }), 201).id
  const cost = async () => ok(await call(u, 'GET', `/api/orders/${id}`)).order.lines[0].unit_cost
  assert.equal(await cost(), null)
  ok(await call(u, 'POST', '/api/seed-batches', { batch_ref: 'P1', crop_id: pea, crop_name: 'Pea', bought_g: 1000, cost: 10, purchased_on: day(-20), record_purchase: true }), 201)
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { seed_g_per_tray: 100 }))
  assert.equal(await cost(), 0.25)                                                                       // 100 g of seed at 1p = £1 a tray / 200 g x 50 g
  assert.equal(Number(ok(await call(u, 'GET', '/api/plantings')).plantings[0].tray_cost), 1)
})

test('two pages opening at once do the work once', async () => {
  const { u } = await farm('auto-race')
  const all = await Promise.all(['/api/orders', '/api/profit', '/api/forecast', '/api/receivables', '/api/orders', '/api/customers/summary'].map((p) => call(u, 'GET', p)))
  assert.ok(all.every((r) => r.status === 200), all.map((r) => r.error).join())
  assert.equal(ok(await call(u, 'GET', '/api/orders')).count, 4)
})

test('trays sown a day or two off still count towards the sowing they were for; the sales chart comes in one request', async () => {
  const u = await mkUser('auto-near')
  ok(await call(u, 'PUT', `/api/guide/${pea}`, { days_to_harvest: 7 }))
  const s = ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 1, sown_on: day(-20) }), 201)
  ok(await call(u, 'POST', '/api/harvests', { planting_id: s.id, harvested_on: day(-13), trays: 1, yield_g: 200 }), 201)
  const cust = ok(await call(u, 'POST', '/api/customers', { name: 'Cafe' }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 100 }] }), 201).id
  for (const n of [6, 10]) ok(await call(u, 'POST', '/api/orders', { customer_id: cust, delivery_date: day(n), lines: [{ product_id: box, qty_ordered: 4 }] }), 201)
  const plan = async () => ok(await call(u, 'GET', `/api/forecast?from=${day(0)}&to=${day(20)}`)).items.map((i) => [i.sow_by, i.trays_needed, i.trays_to_sow])
  assert.deepEqual(await plan(), [[day(-1), 2, 2], [day(3), 2, 2]])
  ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 2 }), 201)                            // sown today, one day late
  assert.deepEqual(await plan(), [[day(-1), 2, 0], [day(3), 2, 2]])
  ok(await call(u, 'POST', '/api/plantings', { crop_id: pea, trays: 1 }), 200)                            // one over: it goes to the next sowing, three days on
  assert.deepEqual(await plan(), [[day(-1), 2, 0], [day(3), 2, 1]])

  const w = ok(await call(u, 'GET', '/api/profit/weeks?weeks=4'))
  assert.equal(w.weeks.length, 4); assert.equal(w.weeks.at(-1).to, day(0)); assert.equal(w.month.from, `${day(0).slice(0, 7)}-01`)
})

test('undoing "bought seed" takes the money spent out of the costs too; deleting a bag on its own leaves it in', async () => {
  const u = await mkUser('auto-undo-seed')
  const buy = async (ref) => ok(await call(u, 'POST', '/api/seed-batches', { batch_ref: ref, crop_id: pea, crop_name: 'Pea', bought_g: 1000, cost: 10, purchased_on: day(0), record_purchase: true }), 201).id
  const spent = async () => ok(await call(u, 'GET', '/api/costs/purchases')).items.length
  const a = await buy('U1'), b = await buy('U2')
  assert.equal(await spent(), 2)
  ok(await call(u, 'DELETE', `/api/seed-batches/${a}?purchase=true`))
  assert.equal(await spent(), 1)
  ok(await call(u, 'DELETE', `/api/seed-batches/${b}`))
  assert.equal(await spent(), 1)
})
