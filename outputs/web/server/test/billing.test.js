import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
// helpers first: it points the app at the test database before anything else loads db.js
import { call, mkUser, pool, setup, teardown } from './helpers.js'
import { activatePaid, creditTokens, setFree, spendTokens, tokenBalance } from '../billing.js'
import { signAccessToken } from '../auth/tokens.js'

before(setup)
after(teardown)

test('free: can sign in, onboard and see their plan, but not use the app', async () => {
  const f = await mkUser('free', { plan: 'free' })
  for (const p of ['/api/crops', '/api/plantings', '/api/settings', '/api/customers', '/api/orders', '/api/profit', '/api/forecast']) {
    const r = await call(f, 'GET', p)
    assert.equal(r.status, 402, p); assert.equal(r.code, 'plan_required')
  }
  assert.equal((await call(f, 'POST', '/api/plantings', { crop_id: 1, sown_on: '2026-11-01', trays: 1 })).status, 402)
  assert.equal((await call(f, 'GET', '/api/onboarding')).status, 200)
  assert.equal((await call(f, 'GET', '/api/auth/me')).status, 200)
  const b = await call(f, 'GET', '/api/billing')
  assert.equal(b.plan, 'free'); assert.equal(b.access, false); assert.equal(b.tokens, 0)
  assert.equal((await call(null, 'GET', '/api/billing')).status, 401)
  assert.ok((await call(f, 'GET', '/api/billing/plans')).plans.paid.access)
})

test('paid: full access until the paid period ends; cancelling keeps access to the end date', async () => {
  const u = await mkUser('paid', { plan: 'free' })
  await activatePaid(u.id, { until: new Date(Date.now() + 86400000).toISOString() })
  assert.equal((await call(u, 'GET', '/api/settings')).status, 200)
  let b = await call(u, 'GET', '/api/billing'); assert.equal(b.plan, 'paid'); assert.equal(b.access, true); assert.equal(b.cancelling, false)
  await pool.query("update subscriptions set status='cancelled' where user_id=$1", [u.id])
  b = await call(u, 'GET', '/api/billing'); assert.equal(b.access, true); assert.equal(b.cancelling, true)
  await pool.query("update subscriptions set paid_until = now() - interval '1 minute' where user_id=$1", [u.id])
  assert.equal((await call(u, 'GET', '/api/settings')).status, 402)                       // ended: back to free straight away
  await activatePaid(u.id)                                                                // no end date
  assert.equal((await call(u, 'GET', '/api/settings')).status, 200)
  await setFree(u.id)
  assert.equal((await call(u, 'GET', '/api/settings')).status, 402)
})

test('disabled accounts are cut off at once, even with a valid token; platform owners always have access', async () => {
  const u = await mkUser('dis')
  assert.equal((await call(u, 'GET', '/api/settings')).status, 200)
  await pool.query("update users set status='disabled' where id=$1", [u.id])
  assert.equal((await call(u, 'GET', '/api/settings')).status, 401)
  const { rows: [o] } = await pool.query("insert into users (email, display_name, role) values ($1,'Boss','owner') returning *", [`boss-${Date.now()}@example.test`])
  try { assert.equal((await call({ token: await signAccessToken(o) }, 'GET', '/api/settings')).status, 200) }
  finally { await pool.query('delete from users where id=$1', [o.id]) }
})

test('a user cannot change their own plan or tokens, in the API or the database', async () => {
  const f = await mkUser('selfhelp', { plan: 'free' })
  const { asUser } = await import('../db.js')
  for (const t of ['subscriptions', 'token_ledger']) await assert.rejects(asUser(f.id, (c) => c.query(`select 1 from ${t}`)), /permission denied/)
  await assert.rejects(asUser(f.id, (c) => c.query("insert into subscriptions (user_id, plan) values ($1,'paid')", [f.id])), /permission denied/)
  assert.equal((await call(f, 'PUT', `/api/admin/users/${f.id}/plan`, { plan: 'paid' })).status, 403)       // not an admin
  assert.equal((await call(f, 'POST', `/api/admin/users/${f.id}/tokens`, { amount: 999 })).status, 403)
  assert.equal((await call(f, 'GET', '/api/billing')).plan, 'free')
})

test('tokens: credit, spend, never below zero, same reference never applied twice', async () => {
  const u = await mkUser('tok')
  assert.equal(await creditTokens(u.id, 1000, { reason: 'purchase', ref: 'pay_1' }), 1000)
  assert.equal(await creditTokens(u.id, 1000, { reason: 'purchase', ref: 'pay_1' }), 1000)            // payment webhook retried: ignored
  assert.equal(await spendTokens(u.id, 300, 'req_1'), 700)
  assert.equal(await spendTokens(u.id, 300, 'req_1'), 700)                                             // agent request retried: charged once
  await assert.rejects(spendTokens(u.id, 701, 'req_2'), (e) => e.status === 402 && e.code === 'tokens_required')
  assert.equal(await tokenBalance(u.id), 700)
  await assert.rejects(pool.query("insert into token_ledger (user_id, delta, reason) values ($1,-5000,'adjustment')", [u.id]), /not enough tokens/)   // even a manual row
  // ten simultaneous 100-token spends against a 700 balance: exactly seven succeed, balance ends at 0, never negative
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => spendTokens(u.id, 100, `race_${i}`)))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 7)
  assert.equal(await tokenBalance(u.id), 0)
  const h = await call(u, 'GET', '/api/billing/tokens')
  assert.equal(h.balance, 0); assert.ok(h.history.length >= 9)
})

test('admin can set a plan and grant tokens', async () => {
  const { rows: [a] } = await pool.query("insert into users (email, display_name, role) values ($1,'Admin','admin') returning *", [`adm-${Date.now()}@example.test`])
  const admin = { token: await signAccessToken(a) }
  const u = await mkUser('granted', { plan: 'free' })
  try {
    assert.equal((await call(admin, 'PUT', `/api/admin/users/${u.id}/plan`, { plan: 'paid', until: '2099-01-31' })).status, 200)
    assert.equal((await call(u, 'GET', '/api/settings')).status, 200)
    assert.equal((await call(admin, 'PUT', `/api/admin/users/${u.id}/plan`, { plan: 'gold' })).status, 400)
    assert.equal((await call(admin, 'POST', `/api/admin/users/${u.id}/tokens`, { amount: 500, note: 'welcome' })).balance, 500)
    assert.equal((await call(admin, 'POST', `/api/admin/users/${u.id}/tokens`, { amount: -200 })).balance, 300)
    assert.equal((await call(admin, 'POST', `/api/admin/users/${u.id}/tokens`, { amount: -900 })).status, 400)      // cannot take more than they have
    const row = (await call(admin, 'GET', '/api/admin/users')).users.find((x) => x.id === u.id)
    assert.equal(row.plan, 'paid'); assert.equal(Number(row.tokens), 300)
  } finally { await pool.query('delete from users where id=$1', [a.id]) }
})
