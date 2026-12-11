// Standing orders further ahead than the four weeks that are made into orders: shown (not written), and drafts waiting for a price.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

const day = (n) => { const d = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let pea
before(async () => { await setup(); pea = await mkCatalogueCrop('plan-pea') })
after(teardown)

async function farm(name, { price = 5 } = {}) {
  const u = await mkUser(name)
  const cust = async (n) => ok(await call(u, 'POST', '/api/customers', { name: n }), 201).id
  const box = ok(await call(u, 'POST', '/api/products', { name: 'Box', ...(price == null ? {} : { default_price: price }), crops: [{ crop_id: pea, grams: 50 }] }), 201).id
  const put = (customer_id, d, body) => call(u, 'PUT', '/api/standing-orders', { customer_id, weekday: dow(d), cycle: 'every', ...body })
  // planned between two days, however far ahead (asked 60 days at a time)
  const planned = async (a, b, extra = '') => {
    const out = []
    for (let n = a; n <= b; n += 60) out.push(...ok(await call(u, 'GET', `/api/orders/planned?from=${day(n)}&to=${day(Math.min(n + 59, b))}${extra}`)).planned)
    return out
  }
  const orders = async () => ok(await call(u, 'GET', '/api/orders?lines=true')).orders.sort((x, y) => x.delivery_date.localeCompare(y.delivery_date))
  return { u, cust, box, put, planned, orders }
}

test('planned: every week and every other week, for weeks 5 to 20 ahead, and nothing written', async () => {
  const { u, cust, box, put, planned, orders } = await farm('plan-weeks')
  const a = await cust('Weekly cafe'), b = await cust('Fortnight shop')
  ok(await put(a, day(1), { lines: [{ product_id: box, qty: 4 }] }))
  ok(await call(u, 'PUT', '/api/standing-orders', { customer_id: b, weekday: dow(day(3)), cycle: 'fortnight', first_on: day(3), lines: [{ product_id: box, qty: 2 }] }))
  const real = await orders()
  assert.deepEqual(real.filter((o) => o.customer_id === a).map((o) => o.delivery_date), [day(1), day(8), day(15), day(22)])
  const all = await planned(0, 20 * 7 + 6)
  const wk = all.filter((p) => p.customer_id === a).map((p) => p.delivery_date)
  const wanted = []; for (let n = 1; n <= 20 * 7 + 6; n += 7) if (n >= 28) wanted.push(day(n))
  assert.deepEqual(wk, wanted)                                              // from week 5 on, no gap, none doubled with the real ones
  const fn = all.filter((p) => p.customer_id === b).map((p) => p.delivery_date)
  assert.ok(fn.length >= 8 && fn.every((d, i) => i === 0 || Date.parse(d) - Date.parse(fn[i - 1]) === 14 * 86400000), fn.join())
  assert.ok(fn.every((d) => dow(d) === dow(day(3))))
  const p = all.find((x) => x.customer_id === a)
  assert.deepEqual([p.customer_name, p.lines.length, p.lines[0].name, p.lines[0].qty, p.lines[0].unit_price, p.lines[0].cycle, p.total, p.missing_price], ['Weekly cafe', 1, 'Box', 4, 5, 'every', 20, false])
  assert.deepEqual(p.cycles, ['every'])
  assert.equal((await orders()).length, real.length)                         // looking never writes
  ok(await call(u, 'GET', `/api/orders/planned?from=${day(0)}&to=${day(10)}`))   // "planned" is not read as an order id
  assert.equal((await call(u, 'GET', `/api/orders/planned?from=${day(0)}&to=${day(70)}`)).status, 400)
  assert.equal((await call(u, 'GET', '/api/orders/planned?from=nope&to=nope')).status, 400)
  assert.deepEqual(ok(await call(u, 'GET', `/api/orders/planned?from=${day(-20)}&to=${day(-1)}`)).planned, [])   // the past is not planned
})

test('planned: not for a paused customer, an ended standing order, an end date, or a skipped delivery; a missing price is said', async () => {
  const { u, cust, box, put, planned, orders } = await farm('plan-off')
  const [a, b, c, d] = [await cust('A'), await cust('B'), await cust('C'), await cust('D')]
  for (const x of [a, b, c, d]) ok(await put(x, day(1), { lines: [{ product_id: box, qty: 1 }] }))
  const nope = ok(await call(u, 'POST', '/api/products', { name: 'Nopriced', crops: [{ crop_id: pea, grams: 20 }] }), 201).id
  const e = await cust('E')
  ok(await put(e, day(1), { lines: [{ product_id: nope, qty: 3 }] }))
  await orders()
  ok(await call(u, 'PATCH', `/api/customers/${a}`, { active: false }))
  ok(await put(b, day(1), { lines: [] }))
  ok(await put(c, day(1), { lines: [{ product_id: box, qty: 1 }], ends_on: day(40) }))
  ok(await call(u, 'POST', '/api/orders/generate', { from: day(36), to: day(36), customer_id: d }), 201)
  const made = (await orders()).find((o) => o.customer_id === d && o.delivery_date === day(36))
  ok(await call(u, 'DELETE', `/api/orders/${made.id}`))                       // that one delivery was dropped
  const all = await planned(0, 90)
  assert.equal(all.filter((p) => p.customer_id === a || p.customer_id === b).length, 0)
  assert.ok(all.filter((p) => p.customer_id === c).every((p) => p.delivery_date <= day(40)) && all.some((p) => p.customer_id === c))
  assert.ok(!all.some((p) => p.customer_id === d && p.delivery_date === day(36)) && all.some((p) => p.customer_id === d && p.delivery_date === day(43)))
  const m = all.find((p) => p.customer_id === e)
  assert.deepEqual([m.missing_price, m.lines[0].unit_price, m.total], [true, null, 0])
})

test('generate one beyond the window: edited by hand it survives; untouched it follows the standing order and goes when it ends', async () => {
  const { u, cust, box, put, planned, orders } = await farm('plan-gen')
  const a = await cust('Cafe')
  ok(await put(a, day(1), { lines: [{ product_id: box, qty: 4 }] }))
  await orders()
  const mk = async (n) => { ok(await call(u, 'POST', '/api/orders/generate', { from: day(n), to: day(n), customer_id: a }), 201); return (await orders()).find((o) => o.delivery_date === day(n)) }
  const mine = await mk(36), plain = await mk(43), plain2 = await mk(50)
  ok(await call(u, 'PUT', `/api/orders/${mine.id}`, { lines: [{ id: mine.lines[0].id, qty_ordered: 9 }] }))
  assert.equal((await planned(29, 60)).filter((p) => [day(36), day(43), day(50)].includes(p.delivery_date)).length, 0)   // real now, not shown twice
  ok(await put(a, day(1), { lines: [{ product_id: box, qty: 6 }] }))
  let o = await orders()
  const qty = (id) => o.find((x) => x.id === id)?.lines[0].qty_ordered
  assert.deepEqual([qty(mine.id), qty(plain.id), qty(plain2.id)], [9, 6, 6])
  ok(await put(a, day(1), { lines: [], ends_on: undefined }))
  o = await orders()
  assert.deepEqual([qty(mine.id), qty(plain.id), qty(plain2.id)], [9, undefined, undefined])
})

test('a draft with a price on every line becomes an order, if it is still to come; an old one stays unbilled', async () => {
  const { u, cust, box } = await farm('plan-draft')
  const a = await cust('Shop')
  const mkDraft = async (d) => ok(await call(u, 'POST', '/api/orders', { customer_id: a, delivery_date: d, status: 'draft', lines: [{ product_id: box, qty_ordered: 2, unit_price: 0 }] }), 201).order
  const soon = await mkDraft(day(5)), old = await mkDraft(day(-5)), today = await mkDraft(day(0)), twoLines = await mkDraft(day(6))
  assert.equal(soon.status, 'draft')
  let r = ok(await call(u, 'PUT', `/api/orders/${soon.id}`, { lines: [{ id: soon.lines[0].id, qty_ordered: 2, unit_price: 0 }] }))
  assert.equal(r.order.status, 'draft')                                       // still no price
  r = ok(await call(u, 'PUT', `/api/orders/${soon.id}`, { lines: [{ id: soon.lines[0].id, qty_ordered: 2, unit_price: 3.5 }] }))
  assert.deepEqual([r.order.status, r.order.total], ['confirmed', 7])
  r = ok(await call(u, 'PUT', `/api/orders/${today.id}`, { lines: [{ id: today.lines[0].id, qty_ordered: 2, unit_price: 3 }] }))
  assert.equal(r.order.status, 'confirmed')
  r = ok(await call(u, 'PUT', `/api/orders/${old.id}`, { lines: [{ id: old.lines[0].id, qty_ordered: 2, unit_price: 3 }] }))
  assert.equal(r.order.status, 'draft')
  const other = ok(await call(u, 'POST', '/api/products', { name: 'Jar', crops: [{ crop_id: pea, grams: 10 }] }), 201).id
  r = ok(await call(u, 'PUT', `/api/orders/${twoLines.id}`, { lines: [{ id: twoLines.lines[0].id, qty_ordered: 2, unit_price: 3 }, { product_id: other, qty_ordered: 1, unit_price: 0 }] }))
  assert.equal(r.order.status, 'draft')                                       // one line is still without a price
  assert.equal((await as(u).q('select status from orders where id = $1', [old.id]))[0].status, 'draft')
})

test('a free one-off on a draft does not keep it a draft once the other lines have a price (free is a price for a one-off)', async () => {
  const { u, cust, box } = await farm('plan-draft-oneoff')
  const a = await cust('Deli')
  const d = ok(await call(u, 'POST', '/api/orders', { customer_id: a, delivery_date: day(5), status: 'draft', lines: [{ product_id: box, qty_ordered: 1, unit_price: 0 }] }), 201).order
  let r = ok(await call(u, 'PUT', `/api/orders/${d.id}`, { lines: [{ id: d.lines[0].id, qty_ordered: 1, unit_price: 0 }, { one_off: { name: 'Taster' }, qty_ordered: 1, unit_price: 0 }] }))
  assert.equal(r.order.status, 'draft')                                       // the box still has no price
  const box2 = r.order.lines.find((l) => !l.one_off)
  r = ok(await call(u, 'PUT', `/api/orders/${d.id}`, { lines: [{ id: box2.id, qty_ordered: 1, unit_price: 4 }, ...r.order.lines.filter((l) => l.one_off).map((l) => ({ id: l.id, qty_ordered: 1, unit_price: 0 }))] }))
  assert.equal(r.order.status, 'confirmed')
})
