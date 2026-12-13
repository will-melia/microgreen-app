import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, call, mkUser, pool, setup, teardown } from './helpers.js'
import { hasAccepted } from '../legal.js'
import { migrate } from '../db/migrate.js'
import { LEGAL_VERSION } from '../../shared/legal.js'

before(setup)
after(teardown)

const PATH = '/api/legal/acceptance'
const rows = async (u) => (await pool.query('select version, accepted_at from legal_acceptances where user_id = $1 order by version', [u.id])).rows

test('signed out: acceptance can be neither read nor recorded', async () => {
  assert.equal((await call(null, 'GET', PATH)).status, 401)
  assert.equal((await call(null, 'POST', PATH, { accept: true })).status, 401)
})

test('a new account has not accepted, and accepting records the current version once', async () => {
  const u = await mkUser('legal-new', { plan: 'trial' })
  const first = await call(u, 'GET', PATH)
  assert.deepEqual([first.status, first.ok, first.version, first.accepted], [200, true, LEGAL_VERSION, false])
  assert.equal(await hasAccepted(u.id), false)

  const done = await call(u, 'POST', PATH, { accept: true })
  assert.deepEqual([done.status, done.accepted, done.version], [200, true, LEGAL_VERSION])
  assert.equal((await call(u, 'GET', PATH)).accepted, true)
  assert.equal(await hasAccepted(u.id), true)

  const [one] = await rows(u)
  assert.equal((await call(u, 'POST', PATH, { accept: true })).status, 200)          // again: same row, first date kept
  assert.deepEqual(await rows(u), [one])
})

test('only a plain accept: true counts', async () => {
  const u = await mkUser('legal-no')
  for (const body of [{}, { accept: false }, { accept: 'true' }, { accept: 1 }, undefined]) {
    assert.equal((await call(u, 'POST', PATH, body)).status, 400, JSON.stringify(body))
  }
  assert.deepEqual(await rows(u), [])
  assert.equal(await hasAccepted(u.id), false)
})

test('an older version does not count, and accepting the new one keeps the old record', async () => {
  const u = await mkUser('legal-old')
  await pool.query("insert into legal_acceptances (user_id, version) values ($1, '2000-01-01')", [u.id])
  assert.equal((await call(u, 'GET', PATH)).accepted, false)
  await call(u, 'POST', PATH, { accept: true })
  assert.deepEqual((await rows(u)).map((r) => r.version), ['2000-01-01', LEGAL_VERSION])
})

test('accounts are separate, and an ended subscription can still accept', async () => {
  const a = await mkUser('legal-a'), b = await mkUser('legal-b', { plan: 'free' })
  await call(a, 'POST', PATH, { accept: true })
  assert.equal((await call(b, 'GET', PATH)).accepted, false)
  assert.equal((await call(b, 'POST', PATH, { accept: true })).status, 200)
})

test('the people who run the app (owner, admin) count as accepted and are never asked', async () => {
  for (const role of ['owner', 'admin']) {
    const u = await mkUser(`legal-${role}`)
    await pool.query('update users set role = $2 where id = $1', [u.id, role])
    assert.equal((await call(u, 'GET', PATH)).accepted, true, role)
    assert.equal(await hasAccepted(u.id), true, role)
    assert.deepEqual(await rows(u), [])
  }
})

test('a disabled or deleted account is refused, and deleting an account removes its acceptance', async () => {
  const u = await mkUser('legal-gone')
  await call(u, 'POST', PATH, { accept: true })
  await pool.query("update users set status = 'disabled' where id = $1", [u.id])
  assert.equal((await call(u, 'GET', PATH)).status, 401)
  assert.equal((await call(u, 'POST', PATH, { accept: true })).status, 401)
  assert.equal(await hasAccepted(u.id), false)
  await pool.query('delete from users where id = $1', [u.id])
  assert.deepEqual(await rows(u), [])
  assert.equal((await call(u, 'GET', PATH)).status, 401)
})

test('the app role cannot reach the table, and migrating again is safe', async () => {
  const u = await mkUser('legal-rls')
  await call(u, 'POST', PATH, { accept: true })
  await migrate()
  await assert.rejects(as(u).q('select 1 from legal_acceptances'), /permission denied/)
  await assert.rejects(as(u).q("insert into legal_acceptances (user_id, version) values ($1, 'x')", [u.id]), /permission denied/)
  assert.equal(await hasAccepted(u.id), true)
})
