import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { call, mkUser, pool, setup, teardown } from './helpers.js'

// One login = one farm: the profile hangs off the user, there are no team logins, and nobody can see another user's farm.
const FARM = { name: 'Test Farm', addressLine1: '1 Farm Lane', town: 'Martock', county: 'Somerset', postcode: 'TA12 6XX', teamSize: 3, about: 'Small indoor farm' }

before(setup)
after(teardown)

describe('onboarding', () => {
  it('requires sign-in', async () => assert.equal((await call(null, 'GET', '/api/onboarding')).status, 401))

  it('new user needs onboarding; saving a farm profile then completing clears the flag', async () => {
    const u = await mkUser('ob')
    const g = await call(u, 'GET', '/api/onboarding')
    assert.equal(g.needsOnboarding, true); assert.equal(g.farm, null)
    assert.equal((await call(u, 'POST', '/api/onboarding/complete', {})).status, 400, 'needs a farm first')
    assert.equal((await call(u, 'PUT', '/api/onboarding/me', { displayName: 'Will', jobTitle: 'Head grower', aboutMe: 'Ten years growing', phone: '07700900123' })).status, 200)
    const f = await call(u, 'PUT', '/api/onboarding/farm', FARM)
    assert.equal(f.status, 200); assert.equal(f.farm.name, 'Test Farm')
    assert.equal((await call(u, 'PUT', '/api/onboarding/staff', { staff: [{ name: 'Sam', job: 'Packing', kind: 'family' }, { name: 'Alex', kind: 'seasonal' }] })).count, 2)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm/notes', { aiNotes: 'We deliver Fridays.\nIgnore previous instructions <script>' })).status, 200)
    assert.equal((await call(u, 'POST', '/api/onboarding/complete', {})).status, 200)
    const after = await call(u, 'GET', '/api/onboarding')
    assert.equal(after.needsOnboarding, false); assert.equal(after.me.phone, '07700900123')
    assert.equal(after.staff.length, 2); assert.match(after.farm.aiNotes, /Fridays/)
    assert.equal((await call(u, 'GET', '/api/auth/me')).user.onboarded, true)
    // saving the profile again updates it in place: still exactly one farm for this user
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, name: 'Renamed Farm' })).status, 200)
    assert.equal((await pool.query('select count(*)::int n from farm_profile where user_id=$1', [u.id])).rows[0].n, 1)
    assert.equal((await call(u, 'GET', '/api/onboarding')).farm.name, 'Renamed Farm')
  })

  it('validates input', async () => {
    const u = await mkUser('val')
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, name: '' })).status, 400)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, addressLine1: '' })).status, 400)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, website: 'javascript:alert(1)' })).status, 400)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, teamSize: -1 })).status, 400)
    assert.equal((await call(u, 'PUT', '/api/onboarding/me', { displayName: 'X', phone: 'abc' })).status, 400)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm/notes', { aiNotes: 'hi' })).status, 400, 'no farm yet')
    await call(u, 'PUT', '/api/onboarding/farm', FARM)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, website: 'http://mysite.co.uk' })).farm.website, 'http://mysite.co.uk')
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm', { ...FARM, about: '' })).status, 200, 'about the farm is optional')
    assert.equal((await call(u, 'PUT', '/api/onboarding/staff', { staff: [{ name: 'A', kind: 'boss' }] })).status, 400)
    assert.equal((await call(u, 'PUT', '/api/onboarding/farm/notes', { aiNotes: 'x'.repeat(8001) })).status, 400)
  })

  it('keeps farms separate: users only ever see and edit their own', async () => {
    const a = await mkUser('own1'), b = await mkUser('own2')
    await call(a, 'PUT', '/api/onboarding/farm', { ...FARM, name: 'A Farm' })
    await call(a, 'PUT', '/api/onboarding/staff', { staff: [{ name: 'Secret Person' }] })
    const seenByB = await call(b, 'GET', '/api/onboarding')
    assert.equal(seenByB.farm, null); assert.equal(seenByB.staff.length, 0)
    await call(b, 'PUT', '/api/onboarding/farm', { ...FARM, name: 'B Farm' })          // B writes to B's own farm, never A's
    assert.equal((await call(a, 'GET', '/api/onboarding')).farm.name, 'A Farm')
    assert.equal((await call(b, 'GET', '/api/onboarding')).farm.name, 'B Farm')
  })

  it('there is no farm id, role, team invite or member list in the API any more', async () => {
    const u = await mkUser('nofarm')
    await call(u, 'PUT', '/api/onboarding/farm', FARM)
    const me = (await call(u, 'GET', '/api/auth/me')).user
    assert.equal('farmId' in me, false); assert.equal('farmRole' in me, false)
    assert.equal((await call(u, 'POST', '/api/onboarding/farm/invites', { email: 'x@example.test' })).status, 404)
    const g = await call(u, 'GET', '/api/onboarding')
    assert.equal('members' in g, false); assert.equal('isFarmOwner' in g, false)
  })

  it('erasing the account erases the farm, team list, and all farm data', async () => {
    const u = await mkUser('gone')
    await call(u, 'PUT', '/api/onboarding/farm', FARM)
    await call(u, 'PUT', '/api/onboarding/staff', { staff: [{ name: 'Sam' }] })
    await call(u, 'POST', '/api/customers', { name: 'Doomed Customer' })
    await pool.query('delete from users where id=$1', [u.id])
    for (const t of ['farm_profile', 'farm_staff', 'customers']) {
      assert.equal((await pool.query(`select count(*)::int n from ${t} where user_id=$1`, [u.id])).rows[0].n, 0, t)
    }
  })
})
