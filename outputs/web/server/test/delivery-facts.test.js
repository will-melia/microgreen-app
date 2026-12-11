// Delivery day against accounting day, imports applied twice, one-off route changes, totals that cannot be complete, and which products are on offer.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { as, call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

const day = (n) => { const d = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
const { applyDeliveryNotes } = await import('../deliverynotes.js')
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('facts-pea') })
after(teardown)

async function farm(name) {
  const u = await mkUser(name)
  const customer = async (n) => ok(await call(u, 'POST', '/api/customers', { name: n }), 201).id
  const product = async (n, body = {}) => ok(await call(u, 'POST', '/api/products', { name: n, crops: [{ crop_id: pea, grams: 100 }], ...body }), 201).id
  const apply = (...steps) => as(u).tx((c) => applyDeliveryNotes(c, u.id, steps))
  const orders = () => as(u).q(
    `select o.id, c.name as who, o.delivery_date::text as day, o.booked_on::text as booked, o.invoiced_on::text as invoiced, o.status,
            o.is_estimate, o.date_verified, o.moved_from::text as moved_from, o.import_ref
       from orders o join customers c on c.id = o.customer_id order by o.delivery_date, c.name, o.id`)
  /** A sale as it arrives from the accounts: one money total, no items, dated the day it was booked. */
  const imported = async (customerId, row, on, money) => {
    const total = (await as(u).q("select id from products where name = 'Total'"))[0]?.id ?? await product('Total', { crops: [], active: false })
    return ok(await call(u, 'POST', '/api/orders', { customer_id: customerId, delivery_date: on, status: 'delivered', invoiced_on: on, invoice_ref: `INV-${row}`,
      notes: `Accounts row ${row} | accounting date only`, lines: [{ product_id: total, qty_ordered: 1, unit: 'receipt', unit_price: money }] }), 201).order.id
  }
  return { u, customer, product, apply, orders, imported }
}
const ADOPT = { do: 'adopt_imports', match: 'Accounts row ([0-9]+)', prefix: 'accounts:', booked_only: 'accounting date only' }
const results = (report) => [...new Set(report.map((r) => r.result))].sort()

test('an imported sale gets its real delivery day and items; the invoice date and money stay, and applying twice changes nothing', async () => {
  const { u, customer, product, apply, orders, imported } = await farm('facts-import')
  const inn = await customer('Inn'), shop = await customer('Shop')
  await product('Herb box')
  const id = await imported(inn, 11, day(-1), 10)
  await imported(shop, 12, day(-1), 22)
  const steps = [ADOPT, { do: 'delivery', ref: 'accounts:11', customer: 'Inn', date: day(-2), items: [{ product: 'Herb box', qty: 1 }] }]
  assert.deepEqual(results(await apply(...steps)), ['changed'])

  const [a, b] = await orders()
  assert.deepEqual([a.who, a.day, a.booked, a.invoiced, a.date_verified, a.moved_from], ['Inn', day(-2), day(-1), day(-1), true, null])
  assert.deepEqual([b.who, b.day, b.date_verified], ['Shop', day(-1), false])          // only the accounting date is known, and it says so
  const [totals] = await as(u).q('select total::float8 as total, sales_date::text as sold from order_totals where order_id = $1', [id])
  close(totals.total, 10)
  assert.equal(totals.sold, day(-1))                                                   // sales reports keep the accounting date
  const [sales] = await as(u).q('select last_delivery::text as last from customer_sales where customer_id = $1', [inn])
  assert.equal(sales.last, day(-1))

  assert.deepEqual(results(await apply(...steps)), ['already'])
  assert.equal((await orders()).length, 2)
  await assert.rejects(as(u).q('update orders set import_ref = $1 where customer_id = $2', ['accounts:11', shop]))   // one order per source row

  await as(u).q('update orders set delivery_date = $2 where id = $1', [id, day(0)])      // corrected by hand afterwards
  const again = await apply(...steps)
  assert.ok(again.some((r) => r.result === 'kept'), JSON.stringify(again))
  assert.equal((await orders()).find((o) => o.id === id).day, day(0))
})

test('packing says when its totals are incomplete or estimated, and still adds up what is known', async () => {
  const { u, customer, product, apply, imported } = await farm('facts-pack')
  const a = await customer('Known'), b = await customer('Guessed'), c = await customer('Total only')
  await product('Box')
  await imported(a, 1, day(0), 4); await imported(b, 2, day(0), 8); await imported(c, 3, day(0), 9)
  await apply(ADOPT,
    { do: 'delivery', ref: 'accounts:1', customer: 'Known', date: day(0), items: [{ product: 'Box', qty: 2 }] },
    { do: 'delivery', ref: 'accounts:2', customer: 'Guessed', date: day(0), items: [{ product: 'Box', qty: 3 }], estimate: true })
  const [d] = ok(await call(u, 'GET', `/api/packing?from=${day(0)}&to=${day(0)}`)).days
  assert.deepEqual([d.complete, d.missing, d.estimates], [false, ['Total only'], ['Guessed']])
  close(d.crops[0].grams, 500)
  assert.deepEqual(d.orders.map((o) => [o.customer, o.is_estimate, o.date_verified]),
    [['Guessed', true, false], ['Known', false, true], ['Total only', false, false]])
})

test('a standing delivery moved for once, a paused route and a dated order agree everywhere and are not made twice', async () => {
  const { u, customer, product, apply, orders } = await farm('facts-route')
  const cafe = await customer('Cafe'), home = await customer('Home'), gift = await customer('Gift')
  const box = await product('Box', { default_price: 5 })
  const usual = day(9), instead = day(7), far = day(37)
  for (const x of [cafe, home]) ok(await call(u, 'PUT', '/api/standing-orders', { customer_id: x, weekday: dow(usual), cycle: 'every', lines: [{ product_id: box, qty: 2 }] }))
  ok(await call(u, 'GET', '/api/orders'))
  const steps = [
    { do: 'move', customer: 'Cafe', from: usual, to: instead, estimate: true },
    { do: 'pause', from: usual, except: ['Cafe'] },
    { do: 'pause', from: far, only: ['Home'] },
    { do: 'order', ref: 'web:1', customer: 'Gift', date: usual, items: [{ product: 'Christmas box', qty: 1, create: true, price: 0 }], auto_deliver: false },
  ]
  assert.deepEqual(results(await apply(...steps)), ['changed'])
  assert.deepEqual(results(await apply(...steps)), ['already'])
  ok(await call(u, 'GET', '/api/orders'))                                               // the automatic step brings nothing back

  const on = async (d) => (await orders()).filter((o) => o.day === d && o.status !== 'cancelled').map((o) => [o.who, o.status, o.is_estimate])
  assert.deepEqual(await on(instead), [['Cafe', 'draft', true]])
  assert.deepEqual(await on(usual), [['Gift', 'confirmed', false]])
  assert.equal((await orders()).find((o) => o.who === 'Cafe' && o.day === instead).moved_from, usual)
  const planned = ok(await call(u, 'GET', `/api/orders/planned?from=${far}&to=${far}`)).planned.map((p) => p.customer_name)
  assert.deepEqual(planned, ['Cafe'])

  const packed = ok(await call(u, 'GET', `/api/packing?from=${instead}&to=${usual}`)).days
  assert.deepEqual(packed.map((d) => [d.date, d.orders.map((o) => o.customer), d.complete]), [[instead, ['Cafe'], true], [usual, ['Gift'], false]])
  assert.deepEqual(packed[1].unknown, ['Christmas box'])                                // nobody has said what goes in it

  const cafeOrder = (await orders()).find((o) => o.who === 'Cafe' && o.day === instead)
  await as(u).q("update orders set status = 'confirmed' where id = $1", [cafeOrder.id])
  assert.equal((await orders()).find((o) => o.id === cafeOrder.id).is_estimate, false)
  assert.ok((await apply(steps[0])).every((r) => r.result === 'already'))
  assert.equal((await orders()).find((o) => o.id === cafeOrder.id).status, 'confirmed')
  assert.ok(gift)
})

test('a note that cannot be matched changes nothing and says why', async () => {
  const { customer, apply, orders } = await farm('facts-miss')
  await customer('Real')
  const report = await apply(
    { do: 'order', ref: 'x:1', customer: 'Real', date: day(3), items: [{ product: 'No such thing', qty: 1 }] },
    { do: 'move', customer: 'Nobody', from: day(3), to: day(2) })
  assert.deepEqual(results(report), ['problem'])
  assert.deepEqual(await orders(), [])
})

test('products: customer prices without a default are not a problem; a coming order with no price is named', async () => {
  const { u, customer, product, apply } = await farm('facts-products')
  const other = await mkUser('facts-other')
  const a = await customer('Arms'), b = await customer('Bistro')
  const mix = await product('Mix', { customer_prices: [{ customer_id: a, unit_price: 3.5 }] })
  const spare = await product('Spare')
  const variant = await product('Variant', { only_for: a, customer_prices: [{ customer_id: a, unit_price: 16 }] })
  const get = async (id) => ok(await call(u, 'GET', '/api/products')).items.find((p) => p.id === id)

  let p = await get(mix)
  assert.deepEqual([p.default_price, p.customer_prices.length, p.unpriced], [null, 1, []])
  ok(await call(u, 'POST', '/api/orders', { customer_id: a, delivery_date: day(2), lines: [{ product_id: mix, qty_ordered: 2 }] }), 201)
  ok(await call(u, 'PUT', '/api/standing-orders', { customer_id: b, weekday: dow(day(3)), cycle: 'every', lines: [{ product_id: mix, qty: 1 }] }))
  ok(await call(u, 'GET', '/api/orders'))
  p = await get(mix)
  assert.deepEqual(p.unpriced, ['Bistro'])
  assert.ok(p.used.orders >= 2 && p.used.coming >= 2 && p.used.standing === 1, JSON.stringify(p.used))

  p = await get(variant)
  assert.deepEqual([p.only_for, p.only_for_name, p.used.orders], [a, 'Arms', 0])
  const theirs = ok(await call(other, 'POST', '/api/customers', { name: 'Theirs' }), 201).id
  assert.equal((await call(u, 'PATCH', `/api/products/${variant}`, { only_for: theirs })).status, 400)

  const report = await apply({ do: 'product', name: 'Mix' }, { do: 'product', name: 'Spare' })
  assert.deepEqual(report.map((r) => r.result), ['kept', 'changed'])                    // in use stays; unused goes off the list, still on sale
  assert.deepEqual([(await get(spare)).shelved, (await get(spare)).active], [true, true])
  ok(await call(u, 'PATCH', `/api/products/${spare}`, { shelved: false }))
  assert.equal((await apply({ do: 'product', name: 'Spare' }))[0].result, 'kept')       // put back by hand: stays

  ok(await call(u, 'PATCH', `/api/products/${variant}`, { active: false }))             // archived, listed, and can come back
  assert.equal((await get(variant)).active, false)
  ok(await call(u, 'PATCH', `/api/products/${variant}`, { active: true }))
  assert.equal((await get(variant)).active, true)
  assert.equal((await call(u, 'DELETE', `/api/products/${mix}`)).status, 409)           // referenced, so kept
})
