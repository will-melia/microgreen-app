import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, close, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'

let userId, otherUserId, cropId
const q = async (sql, p) => (await pool.query(sql, p)).rows           // owner role: for setting data up
const v = (sql, p) => as({ id: userId }).q(sql, p)                    // the user, under row-level security: how views are read
const customer = async (name, pattern, terms = 'invoice', uid = userId) =>
  (await q('insert into customers (user_id,name,order_pattern,terms) values ($1,$2,$3,$4) returning id', [uid, name, pattern, terms]))[0].id
const order = async (cust, source = 'ad_hoc', status = 'confirmed') =>
  (await q('insert into orders (user_id,customer_id,delivery_date,source,status) values ($1,$2,current_date,$3,$4) returning id', [userId, cust, source, status]))[0].id
const line = (ord, qty, price, extra = {}) =>
  q('insert into order_lines (user_id,order_id,crop_id,qty_ordered,qty_delivered,qty_returned,unit_price) values ($1,$2,$3,$4,$5,$6,$7)',
    [userId, ord, cropId, qty, extra.delivered ?? null, extra.returned ?? 0, price])

before(async () => {
  await setup()
  cropId = await mkCatalogueCrop('sales-crop')
  userId = (await mkUser('sales-a')).id
  otherUserId = (await mkUser('sales-b')).id
})
after(teardown)

test('customers: names are unique per user, patterns and terms are constrained', async () => {
  await customer('The Fox Inn', 'standing')
  await assert.rejects(customer('The Fox Inn', 'standing'))
  await customer('The Fox Inn', 'standing', 'invoice', otherUserId)        // another user may reuse the name
  await assert.rejects(customer('Bad Pattern', 'sometimes'))
  await assert.rejects(customer('Bad Terms', 'random', 'on-credit'))
})

test('rota: regular customers get standing lines; random customers cannot', async () => {
  const regular = await customer('Regular Restaurant', 'standing')
  const random = await customer('Random Cafe', 'random')
  const add = (cust, qty = 4, weekday = 5, cycle = 'every') =>
    q('insert into customer_rota (user_id,customer_id,crop_id,weekday,cycle,qty) values ($1,$2,$3,$4,$5,$6)', [userId, cust, cropId, weekday, cycle, qty])

  await add(regular)
  await add(regular, 2, 5, 'week1')                                       // alternate-week line on the same day is fine
  await assert.rejects(add(regular), /unique|duplicate/i)                 // same line twice on the same day is not
  await assert.rejects(add(regular, 0))                                   // no zero-quantity standing orders
  await assert.rejects(add(regular, 4, 8))                                // weekday 1-7 only
  await assert.rejects(add(random), /random/)                             // random customers have no set amount, so no rota
  assert.equal((await q('select count(*)::int n from customer_rota where customer_id=$1', [random]))[0].n, 0)

  // can't be made random while the rota is live; can be once the lines are ended
  await assert.rejects(q("update customers set order_pattern='random' where id=$1", [regular]), /rota/)
  await q("update customer_rota set valid_to = current_date - 1, valid_from = current_date - 30 where customer_id=$1", [regular])
  await q("update customers set order_pattern='random' where id=$1", [regular])
})

test('rota cannot point at another user\'s customer', async () => {
  const theirs = await customer('Their Customer', 'standing', 'invoice', otherUserId)
  await assert.rejects(q('insert into customer_rota (user_id,customer_id,crop_id,weekday,qty) values ($1,$2,$3,5,3)', [userId, theirs, cropId]))
  await assert.rejects(q('insert into orders (user_id,customer_id,delivery_date) values ($1,$2,current_date)', [userId, theirs]))
})

test('orders: random customer places a one-off order with any amount; totals and balance follow', async () => {
  const random = await customer('Walk-in Deli', 'random')
  const o1 = await order(random)
  await line(o1, 7, 3.5)                                                  // 7 this time; no standing amount anywhere
  const o2 = await order(random)
  await line(o2, 2, 3.5)                                                  // 2 next time
  close((await v('select total from order_totals where order_id=$1', [o1]))[0].total, 24.5)
  close((await v('select total from order_totals where order_id=$1', [o2]))[0].total, 7)

  // delivery short-shipped: sold follows delivered, not ordered
  await q('update order_lines set qty_delivered=5 where order_id=$1', [o1])
  close((await v('select total from order_totals where order_id=$1', [o1]))[0].total, 17.5)

  // part paid (in two goes) -> balance owed; a delivery charge adds to the bill; cancelled orders owe nothing
  await q('insert into order_payments (user_id,order_id,paid_on,amount) values ($1,$2,current_date,4)', [userId, o1])
  await q('insert into order_payments (user_id,order_id,paid_on,amount) values ($1,$2,current_date,6)', [userId, o1])
  await q('update orders set delivery_charge=2.5 where id=$1', [o1])
  await q("update orders set status='cancelled' where id=$1", [o2])
  const [s] = await v('select * from customer_sales where customer_id=$1', [random])
  assert.equal(s.orders, 1)
  close(s.total_sold, 20)                                                 // 17.5 of plants + 2.5 delivery
  close(s.balance_owed, 10)                                               // 20 - (4 + 6)
})

test('sale and return: returns reduce sales; cannot return more than delivered', async () => {
  const shop = await customer('Village Shop', 'standing', 'sale_and_return')
  const o = await order(shop, 'rota', 'delivered')
  await line(o, 10, 3, { delivered: 10, returned: 4 })
  close((await v('select total from order_totals where order_id=$1', [o]))[0].total, 18)
  assert.equal((await q('select qty_sold from order_lines where order_id=$1', [o]))[0].qty_sold, 6)
  await assert.rejects(q('update order_lines set qty_returned=11 where order_id=$1', [o]))
  await assert.rejects(line(await order(shop), 3, 3, { returned: 4 }))
})

test('order lines: one per crop per order; deleting a customer removes their rota and orders', async () => {
  const c = await customer('Temp Customer', 'mixed')
  const o = await order(c)
  await line(o, 1, 2)
  await assert.rejects(line(o, 1, 2))
  await q('insert into customer_rota (user_id,customer_id,crop_id,weekday,qty) values ($1,$2,$3,3,2)', [userId, c, cropId])
  await q('delete from customers where id=$1', [c])
  assert.equal((await q('select count(*)::int n from orders where customer_id=$1', [c]))[0].n, 0)
  assert.equal((await q('select count(*)::int n from customer_rota where customer_id=$1', [c]))[0].n, 0)
  assert.equal((await q('select count(*)::int n from order_lines where order_id=$1', [o]))[0].n, 0)
})

test('prices: a customer\'s own price beats the default list; the latest valid price wins', async () => {
  const c = await customer('Pricey Place', 'standing')
  const ins = (cust, price, from, to = null) =>
    q('insert into prices (user_id,customer_id,crop_id,unit,unit_price,valid_from,valid_to) values ($1,$2,$3,\'punnet\',$4,$5,$6)', [userId, cust, cropId, price, from, to])
  await ins(null, 3, '2026-01-01')                                        // default list
  const price = async (cust, d) => (await v('select price_for($1,$2,\'punnet\',$3::date) as p', [cust, cropId, d]))[0].p
  close(await price(c, '2026-06-01'), 3)
  await ins(c, 2.5, '2026-03-01')                                         // this customer's own price
  close(await price(c, '2026-06-01'), 2.5)
  close(await price(c, '2026-02-01'), 3)                                  // before theirs started
  await ins(null, 3.4, '2026-05-01')                                      // default price rise; the customer keeps theirs
  close(await price(c, '2026-06-01'), 2.5)
  close(await price(await customer('Other Customer', 'standing'), '2026-06-01'), 3.4)
  await assert.rejects(ins(null, 5, '2026-05-01'))                        // same price row twice
  assert.equal((await v('select price_for($1,$2,\'bag\',$3::date) as p', [c, cropId, '2026-06-01']))[0].p, null)   // nothing guessed for another unit
})

test('rota_due: right weekday, validity window, alternate weeks from the user\'s anchor, active customers only', async () => {
  await q("insert into user_settings (user_id, rota_week1_start) values ($1, '2026-11-02') on conflict (user_id) do update set rota_week1_start='2026-11-02'", [userId])
  const c = await customer('Rota Cafe', 'standing')
  const add = (weekday, cycle, qty, from = '2026-01-01', to = null) =>
    q('insert into customer_rota (user_id,customer_id,crop_id,weekday,cycle,qty,valid_from,valid_to) values ($1,$2,$3,$4,$5,$6,$7,$8)', [userId, c, cropId, weekday, cycle, qty, from, to])
  await add(5, 'every', 2)
  await add(5, 'week1', 3)
  await add(5, 'week2', 7)
  const due = async (d) => (await v('select qty from rota_due($1::date) where customer_id=$2 order by qty', [d, c])).map((r) => r.qty)
  assert.deepEqual(await due('2026-11-06'), [2, 3])                       // Friday of week 1 (the week of the anchor, 2 Nov)
  assert.deepEqual(await due('2026-11-13'), [2, 7])                       // week 2
  assert.deepEqual(await due('2026-11-20'), [2, 3])                       // week 1 again
  assert.deepEqual(await due('2026-10-30'), [2, 7])                       // before the anchor the weeks keep alternating
  assert.deepEqual(await due('2026-11-07'), [])                           // Saturday: nothing
  await q("update customer_rota set valid_to='2026-11-10' where customer_id=$1", [c])
  assert.deepEqual(await due('2026-11-13'), [])                           // rota ended
  await q('update customer_rota set valid_to=null where customer_id=$1', [c])
  await q('update customers set active=false where id=$1', [c])
  assert.deepEqual(await due('2026-11-06'), [])                           // stopped buying
})
