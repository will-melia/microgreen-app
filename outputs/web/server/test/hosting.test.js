import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { pool, setup, teardown, url } from './helpers.js'
import { productionProblems } from '../preflight.js'

const { dailyJobs } = await import('../jobs.js')
before(setup)
after(teardown)

test('the database keeps farm time, whatever the host is set to', async () => {
  assert.equal((await pool.query('show timezone')).rows[0].TimeZone, 'Europe/London')
})

test('a hosted copy will not start without what it needs', () => {
  assert.ok(productionProblems({}).length >= 5)
  const all = { DATABASE_URL: 'x', AUTH_JWT_PRIVATE_KEY: 'x', RESEND_API_KEY: 'x', MAIL_FROM: 'x', APP_ORIGIN: 'https://app.example' }
  assert.deepEqual(productionProblems(all), [])
  assert.match(productionProblems({ ...all, APP_ORIGIN: 'http://app.example' })[0], /https/)
})

test('health says the database is there, and the logo reader is allowed by the page rules', async () => {
  const r = await fetch(url() + '/api/health')
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-security-policy'), /img-src 'self' data: blob:/)
})

test('the daily job deletes security records older than 90 days and keeps newer ones', async () => {
  const add = async (age) => (await pool.query("insert into audit_log (event, at) values ('hosting_test', now() - $1::interval) returning id", [age])).rows[0].id
  const old = await add('91 days'), recent = await add('89 days')
  await dailyJobs()
  const { rows } = await pool.query('select id from audit_log where id = any($1)', [[old, recent]])
  assert.deepEqual(rows.map((r) => r.id), [recent])
  await pool.query('delete from audit_log where id = $1', [recent])
})
