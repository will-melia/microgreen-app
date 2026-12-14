import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, asUser, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'

// The database itself keeps users apart (row-level security), independent of whether a route remembers its own filter.
// Tables that hold sign-in / account data, not farm data: the app role has no access to these at all.
const AUTH_TABLES = ['users', 'oauth_identities', 'refresh_tokens', 'invites', 'password_resets', 'audit_log', 'registrations', 'subscriptions', 'token_ledger',
  'stripe_customers', 'stripe_checkouts', 'stripe_events', 'legal_acceptances', 'ai_usage', 'trial_orders', 'trial_sowings']

let a, b, shared
const q = async (sql, p) => (await pool.query(sql, p)).rows

before(async () => {
  await setup()
  a = await mkUser('sec-a'); b = await mkUser('sec-b')
  shared = await mkCatalogueCrop('sec-shared')
})
after(teardown)

test('every table with a user_id has row-level security and a policy (add new tables to db/10_security.sql)', async () => {
  const tables = (await q(
    `select c.table_name from information_schema.columns c
       join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
      where c.table_schema = 'public' and c.column_name = 'user_id'`)).map((r) => r.table_name).filter((t) => !AUTH_TABLES.includes(t))
  assert.ok(tables.length >= 20, `found only ${tables.length} data tables`)
  for (const t of [...tables, 'crops']) {
    const [r] = await q('select relrowsecurity as rls from pg_class where oid = $1::regclass', [t])
    assert.equal(r.rls, true, `${t}: row-level security is off`)
    const policies = await q("select 1 from pg_policies where schemaname = 'public' and tablename = $1", [t])
    assert.ok(policies.length > 0, `${t}: no policy`)
  }
})

test('the app role cannot touch accounts, tokens or the audit log', async () => {
  for (const t of AUTH_TABLES) {
    await assert.rejects(as(a).q(`select 1 from ${t} limit 1`), /permission denied/, t)
  }
  await assert.rejects(as(a).q("update users set role = 'owner' where id = $1", [a.id]), /permission denied/)
})

test('a user sees and changes only their own rows, and cannot write rows for someone else', async () => {
  const mine = (await as(a).q('insert into customers (user_id, name) values ($1, $2) returning id', [a.id, 'A Customer']))[0].id
  const theirs = (await as(b).q('insert into customers (user_id, name) values ($1, $2) returning id', [b.id, 'B Customer']))[0].id
  assert.deepEqual((await as(a).q('select id from customers')).map((r) => r.id), [mine])          // no where clause, still only mine
  assert.equal((await as(a).q('select id from customers where id = $1', [theirs])).length, 0)
  assert.equal((await as(a).tx((c) => c.query('update customers set name = $2 where id = $1', [theirs, 'hacked']))).rowCount, 0)
  assert.equal((await as(a).tx((c) => c.query('delete from customers where id = $1', [theirs]))).rowCount, 0)
  assert.equal((await q('select name from customers where id = $1', [theirs]))[0].name, 'B Customer')
  await assert.rejects(as(a).q('insert into customers (user_id, name) values ($1, $2)', [b.id, 'planted']), /row-level security/)
  await assert.rejects(as(a).q('update customers set user_id = $2 where id = $1', [mine, b.id]), /row-level security/)   // cannot give a row away
})

test('with no user set nothing is visible; the role does not leak onto pooled connections', async () => {
  await assert.rejects(async () => asUser('not-a-uuid', async () => {}), /user id/)
  const none = await pool.connect()
  try {
    await none.query('begin')
    await none.query("select set_config('role', 'microgreen_app', true)")
    assert.equal((await none.query('select count(*)::int n from customers')).rows[0].n, 0)     // app.user_id unset: no rows at all
    await none.query('rollback')
  } finally { none.release() }
  await as(a).q('select 1')
  const [who] = await q('select current_user as u, current_setting($1, true) as uid', ['app.user_id'])
  assert.notEqual(who.u, 'microgreen_app')
  assert.ok(!who.uid)                                                                           // transaction-local: gone after commit
})

test('views only ever show the signed-in user\'s rows', async () => {
  const c = (await q('select id from customers where user_id = $1 and name = $2', [a.id, 'A Customer']))[0].id
  const o = (await q("insert into orders (user_id, customer_id, delivery_date) values ($1,$2,current_date) returning id", [a.id, c]))[0].id
  await q('insert into order_lines (user_id, order_id, crop_id, qty_ordered, unit_price) values ($1,$2,$3,2,5)', [a.id, o, shared])
  assert.equal((await as(a).q('select count(*)::int n from order_totals'))[0].n, 1)
  assert.equal((await as(b).q('select count(*)::int n from order_totals'))[0].n, 0)
  assert.equal((await as(b).q('select count(*)::int n from customer_sales where name = $1', ['A Customer']))[0].n, 0)
  assert.equal((await q('select count(*)::int n from order_totals'))[0].n, 0)                    // even the owner role sees nothing without a user
})

test('crops: everyone reads the catalogue, custom crops are private, and rows cannot use someone else\'s crop', async () => {
  const mineCrop = (await as(a).q("insert into crops (user_id, slug, name, crop_group, category) values ($1,'sec-a-crop','A Crop','Test','herb') returning id", [a.id]))[0].id
  assert.ok((await as(b).q('select id from crops where id = $1', [shared])).length === 1)       // catalogue visible to all
  assert.equal((await as(b).q('select id from crops where id = $1', [mineCrop])).length, 0)     // A's custom crop invisible to B
  await assert.rejects(as(a).q("insert into crops (user_id, slug, name, crop_group, category) values (null,'sec-sneaky','Sneaky','Test','herb')"), /row-level security/)  // cannot add to the catalogue
  assert.equal((await as(a).tx((c) => c.query("update crops set name = 'renamed' where id = $1", [shared]))).rowCount, 0)       // cannot edit the catalogue
  assert.equal((await as(a).tx((c) => c.query('delete from crops where id = $1', [shared]))).rowCount, 0)
  // B cannot plant, price, or order A's custom crop, even though the foreign key alone would allow it
  await assert.rejects(as(b).q("insert into plantings (user_id, crop_id, sown_on, trays) values ($1,$2,current_date,1)", [b.id, mineCrop]), /row-level security/)
  await assert.rejects(as(b).q("insert into prices (user_id, crop_id, unit_price) values ($1,$2,3)", [b.id, mineCrop]), /row-level security/)
  await as(b).q("insert into plantings (user_id, crop_id, sown_on, trays) values ($1,$2,current_date,1)", [b.id, shared])   // the catalogue crop is fine
  await as(a).q("insert into plantings (user_id, crop_id, sown_on, trays) values ($1,$2,current_date,1)", [a.id, mineCrop])
})

test('cross-user links are refused by composite foreign keys too (the owner role included)', async () => {
  const theirs = (await q('select id from customers where user_id = $1', [b.id]))[0].id
  await assert.rejects(q('insert into orders (user_id, customer_id, delivery_date) values ($1,$2,current_date)', [a.id, theirs]), /foreign key/)
  const theirPlanting = (await q('select id from plantings where user_id = $1', [b.id]))[0].id
  await assert.rejects(q("insert into harvests (user_id, planting_id, harvested_on, trays, yield_g) values ($1,$2,current_date,1,5)", [a.id, theirPlanting]), /foreign key/)
  await assert.rejects(q("insert into discards (user_id, planting_id, trays) values ($1,$2,1)", [a.id, theirPlanting]), /foreign key|null value/)
})

test('API: a user cannot read, change or delete another user\'s data through any route', async () => {
  const { call } = await import('./helpers.js')
  const x = await mkUser('api-x'), y = await mkUser('api-y')
  const cust = await call(x, 'POST', '/api/customers', { name: 'X Only' })
  assert.equal(cust.status, 201)
  const ord = await call(x, 'POST', '/api/orders', { customer_id: cust.id, delivery_date: '2026-12-20', lines: [{ crop_id: shared, qty_ordered: 1, unit_price: 2 }] })
  assert.equal(ord.status, 201)
  const price = await call(x, 'POST', '/api/prices', { crop_id: shared, unit_price: 3 })
  assert.equal(price.status, 201)
  for (const p of ['/api/customers', '/api/orders', '/api/prices', '/api/rota', '/api/pack-weights', '/api/costs/items', '/api/costs/purchases',
                   '/api/costs/recipes', '/api/costs/equipment', '/api/costs/overheads', '/api/experiments', '/api/discards', '/api/plantings']) {
    const r = await call(y, 'GET', p)
    assert.equal(r.status, 200, p)
    assert.equal((r.items ?? r.orders ?? r.discards ?? r.plantings).length, 0, `${p} leaked`)
  }
  assert.equal((await call(y, 'GET', `/api/customers/${cust.id}`)).status, 404)
  assert.equal((await call(y, 'PATCH', `/api/customers/${cust.id}`, { name: 'taken' })).status, 404)
  assert.equal((await call(y, 'DELETE', `/api/customers/${cust.id}`)).status, 404)
  assert.equal((await call(y, 'GET', `/api/orders/${ord.id}`)).status, 404)
  assert.equal((await call(y, 'POST', `/api/orders/${ord.id}/payments`, { amount: 1 })).status, 404)
  assert.equal((await call(y, 'DELETE', `/api/prices/${price.id}`)).status, 404)
  assert.equal((await call(y, 'POST', '/api/orders', { customer_id: cust.id, delivery_date: '2026-12-20', lines: [{ crop_id: shared, qty_ordered: 1, unit_price: 2 }] })).status, 400)
  assert.equal((await call(y, 'GET', '/api/customers/summary')).customers.length, 0)
  assert.equal((await call(y, 'GET', '/api/receivables')).count, 0)
  assert.equal((await call(x, 'GET', `/api/customers/${cust.id}`)).item.name, 'X Only')
})
