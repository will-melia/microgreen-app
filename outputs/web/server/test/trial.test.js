import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, pool, setup, teardown, url } from './helpers.js'

const { HISTORY_ORDERS_FREE, PAID_AI_PENCE_PER_MONTH, TRIAL } = await import('../../shared/app.js')
const { aiUsage, reserveAi, settleAi } = await import('../ai.js')
const { bringUpToDate } = await import('../automatic.js')
const { asUser } = await import('../db.js')
const { usageSummary } = await import('../usage.js')
const { entitlement } = await import('../entitlement.js')

let crop
before(async () => { await setup(); crop = await mkCatalogueCrop('trial') })
after(teardown)

const one = async (sql, p) => (await pool.query(sql, p)).rows[0]
const today = async () => (await one("select (now() at time zone 'Europe/London')::date::text as d")).d
const sow = (u, trays, on) => call(u, 'POST', '/api/plantings', { crop_id: crop, trays, sown_on: on })
const customer = async (u) => (await one("insert into customers (user_id, name) values ($1, 'Cafe') returning id", [u.id])).id
const order = async (u, c, { daysAgo = 0, status = 'confirmed' } = {}) => (await one(
  'insert into orders (user_id, customer_id, order_date, delivery_date, status) values ($1,$2, current_date - $3::int, current_date - $3::int, $4) returning id',
  [u.id, c, daysAgo, status])).id
const deliver = (id) => pool.query("update orders set status = 'delivered' where id = $1", [id])
const used = async (u) => usageSummary(u.id, await entitlement(u.id))

test('the limits in the database match shared/app.js', async () => {
  const r = await one('select trial_max_trays() as trays, trial_max_orders() as orders, trial_free_history() as history')
  assert.deepEqual(r, { trays: TRIAL.trays, orders: TRIAL.orders, history: HISTORY_ORDERS_FREE })
})

test('a new account is on trial and can use the app; an ended one cannot, but can still download its data', async () => {
  const u = await mkUser('new', { plan: 'trial' })
  assert.equal((await call(u, 'GET', '/api/settings')).status, 200)
  const gone = await mkUser('gone', { plan: 'free' })
  assert.equal((await call(gone, 'GET', '/api/settings')).status, 402)
  const r = await fetch(url() + '/api/export', { headers: { authorization: `Bearer ${gone.token}` } })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'application/zip')
  assert.equal((await fetch(url() + '/api/export')).status, 401)
})

test('the download holds only your own records', async () => {
  const a = await mkUser('exp-a', { plan: 'trial' }), b = await mkUser('exp-b', { plan: 'trial' })
  await pool.query("insert into customers (user_id, name) values ($1, 'Mine Only'), ($2, 'Somebody Else')", [a.id, b.id])
  await pool.query("insert into customers (user_id, name) values ($1, '=HYPERLINK(1)')", [a.id])
  const r = await fetch(url() + '/api/export', { headers: { authorization: `Bearer ${a.token}` } })
  const zip = Buffer.from(await r.arrayBuffer()).toString('utf8')          // stored, not compressed
  assert.match(zip, /Mine Only/)
  assert.doesNotMatch(zip, /Somebody Else/)
  assert.match(zip, /'=HYPERLINK/)
})

test('trial trays: exactly the limit, never over, and corrections give them back', async () => {
  const u = await mkUser('trays', { plan: 'trial' }), d = await today()
  assert.equal((await sow(u, TRIAL.trays - 1, d)).status, 201)
  const over = await sow(u, 2, d)
  assert.equal(over.status, 402)
  assert.equal(over.code, 'trial_limit')
  assert.match(over.error, /1 left/)
  assert.ok([200, 201].includes((await sow(u, 1, d)).status))
  assert.equal((await used(u)).trays.used, TRIAL.trays)
  await pool.query('update plantings set trays = trays - 10 where user_id = $1', [u.id])
  assert.equal((await used(u)).trays.used, TRIAL.trays - 10)
})

test('trays already growing when you join use nothing', async () => {
  const u = await mkUser('opening', { plan: 'trial' })
  const before = (await one("select (current_date - 6)::text as d")).d
  assert.equal((await sow(u, 400, before)).status, 201)
  assert.equal((await used(u)).trays.used, 0)
})

const age = (u) => pool.query("update trial_sowings set logged_at = logged_at - interval '25 hours' where user_id = $1", [u.id])
const joinedDaysAgo = (u, n) => pool.query("update users set created_at = now() - make_interval(days => $2) where id = $1", [u.id, n])
const daysAgo = async (n) => (await one('select (current_date - $1::int)::text as d', [n])).d

test('deleting or cutting old sowings does not hand trays back; a fresh mistake does', async () => {
  const u = await mkUser('kept', { plan: 'trial' }), d = await today()
  const first = await sow(u, 200, d)
  await age(u)
  assert.equal((await call(u, 'PATCH', `/api/plantings/${first.id}`, { trays: 10 })).status, 200)
  assert.equal((await used(u)).trays.used, 200)
  assert.equal((await call(u, 'DELETE', `/api/plantings/${first.id}`)).status, 200)
  assert.equal((await used(u)).trays.used, 200)
  assert.equal((await sow(u, 101, d)).code, 'trial_limit')

  const slip = await sow(u, 100, d)                                  // logged just now, so it can be undone
  assert.equal((await used(u)).trays.used, 300)
  assert.equal((await call(u, 'DELETE', `/api/plantings/${slip.id}`)).status, 200)
  assert.equal((await used(u)).trays.used, 200)
})

test('adding to an old sowing and taking it off again only gives back the new trays', async () => {
  const u = await mkUser('topup', { plan: 'trial' }), d = await today()
  const first = await sow(u, 40, d)
  await age(u)
  await sow(u, 5, d)                                                 // the same sowing: joins the row
  await call(u, 'PATCH', `/api/plantings/${first.id}`, { trays: 1 })
  assert.equal((await used(u)).trays.used, 40)
})

test('dating a sowing before sign-up only counts as already growing in the first week', async () => {
  const late = await mkUser('late', { plan: 'trial' })
  await joinedDaysAgo(late, 10)
  assert.equal((await sow(late, 40, await daysAgo(15))).status, 201)
  assert.equal((await used(late)).trays.used, 40)
  assert.equal((await sow(late, 261, await daysAgo(15))).code, 'trial_limit')

  const early = await mkUser('redated', { plan: 'trial' })
  const growing = await sow(early, 400, await daysAgo(3))
  assert.equal((await used(early)).trays.used, 0)
  const moved = await call(early, 'PATCH', `/api/plantings/${growing.id}`, { sown_on: await today() })
  assert.equal(moved.code, 'trial_limit')                            // 400 new trays is over the trial
})

test('trial orders: counted once at delivery or invoice, the one over the limit is refused', async () => {
  const u = await mkUser('orders', { plan: 'trial' }), c = await customer(u)
  for (let i = 0; i < TRIAL.orders; i++) await deliver(await order(u, c))
  const extra = await order(u, c)
  assert.equal((await used(u)).orders.used, TRIAL.orders)
  await assert.rejects(deliver(extra), { code: 'MG403' })
  await assert.rejects(pool.query("update orders set invoice_ref = 'X1' where id = $1", [extra]), { code: 'MG403' })
  // an order already counted can be invoiced, and confirmed again and delivered again, for nothing
  const first = (await one('select order_id as id from trial_orders where user_id = $1 limit 1', [u.id])).id
  await pool.query("update orders set invoice_ref = 'X2' where id = $1", [first])
  await pool.query("update orders set status = 'confirmed' where id = $1", [first])
  await deliver(first)
  assert.equal((await used(u)).orders.used, TRIAL.orders)
})

test('older records brought in use their own allowance, and automatic delivery waits at the limit', async () => {
  const u = await mkUser('auto', { plan: 'trial' }), c = await customer(u)
  for (let i = 0; i < 3; i++) await deliver(await order(u, c, { daysAgo: 20 }))
  assert.equal((await used(u)).orders.used, 0)
  for (let i = 0; i < TRIAL.orders - 1; i++) await deliver(await order(u, c))
  // as if they joined a month ago, so yesterday's orders are live ones and not records brought in
  await pool.query('update users set created_at = now() - interval \'30 days\' where id = $1', [u.id])
  const waiting = [await order(u, c, { daysAgo: 1 }), await order(u, c, { daysAgo: 1 })]
  await asUser(u.id, (db) => bringUpToDate(db, u.id))
  const { rows } = await pool.query('select status from orders where id = any($1) order by id', [waiting])
  assert.deepEqual(rows.map((r) => r.status), ['delivered', 'confirmed'])
})

test('paid farms have no tray or order limit', async () => {
  const u = await mkUser('paid')
  assert.equal((await sow(u, TRIAL.trays + 20, await today())).status, 201)
  assert.equal((await used(u)).trays.limit, null)
})

test('AI allowance: £1 a week on trial, refused when full, and nothing more taken', async () => {
  const u = await mkUser('ai', { plan: 'trial' })
  const id = await reserveAi(u.id, 'chat', 0.01)
  await settleAi(id, 1.2)                                        // $1.20 = 96p at the fixed rate
  assert.equal((await aiUsage(u.id)).used_pence, 96)
  assert.equal((await aiUsage(u.id)).limit_pence, TRIAL.aiPencePerWeek)
  await assert.rejects(reserveAi(u.id, 'chat', 0.10), { code: 'ai_limit', status: 402 })
  await reserveAi(u.id, 'chat', 0.04)                            // the last few pence
  // last week's use does not count
  await pool.query("update ai_usage set at = at - interval '8 days' where user_id = $1", [u.id])
  assert.equal((await aiUsage(u.id)).used_pence, 0)
})

test('AI allowance: calls made at the same moment cannot all slip under the limit', async () => {
  const u = await mkUser('ai-race', { plan: 'trial' })
  const out = await Promise.allSettled(Array.from({ length: 10 }, () => reserveAi(u.id, 'forecast', 0.25)))
  assert.equal(out.filter((r) => r.status === 'fulfilled').length, 5)        // 5 x 20p = £1
})

test('AI allowance: paid is by the month, and the owner has none', async () => {
  const paid = await mkUser('ai-paid')
  assert.deepEqual([(await aiUsage(paid.id)).limit_pence, (await aiUsage(paid.id)).period], [PAID_AI_PENCE_PER_MONTH, 'month'])
  const boss = await mkUser('ai-boss', { plan: 'trial' })
  await pool.query("update users set role = 'owner' where id = $1", [boss.id])
  assert.equal((await aiUsage(boss.id)).limit_pence, null)
  await reserveAi(boss.id, 'chat', 100)
})

test('deleting an account with sowings and counted orders works', async () => {
  const u = await mkUser('delete', { plan: 'trial' }), c = await customer(u)
  await sow(u, 3, await today())
  await deliver(await order(u, c))
  await pool.query('delete from users where id = $1', [u.id])
  assert.equal((await one('select count(*)::int as n from trial_orders where user_id = $1', [u.id])).n, 0)
  assert.equal((await one('select count(*)::int as n from trial_sowings where user_id = $1', [u.id])).n, 0)
})
