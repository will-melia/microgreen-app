import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { SignJWT, createLocalJWKSet, jwtVerify } from 'jose'

// Tests TRUNCATE auth tables, so they only ever run against a database whose name ends in _test.
process.env.NODE_ENV = 'test'
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://willmelia@localhost:5432/microgreen_test'
assert.match(process.env.DATABASE_URL, /_test$/, 'refusing to run tests against a non-test database')

const { pool } = await import('../db.js')
const { migrate } = await import('../db/migrate.js')
const { createApp } = await import('../app.js')
const { createInvite } = await import('../auth/admin.js')
const { hashToken, signAccessToken } = await import('../auth/tokens.js')
const { jwks, signingKey, kid } = await import('../auth/keys.js')
const { config } = await import('../config.js')
const { outbox } = await import('../auth/mailer.js')

let server, base
const PW = 'correct horse battery staple'

async function call(method, path, { body, token, cookie, origin } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (cookie) headers.cookie = cookie
  if (origin) headers.origin = origin
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' })
  const set = res.headers.getSetCookie().find((c) => c.startsWith(`${config.cookieName}=`))
  const json = await res.json().catch(() => null)
  return { status: res.status, json, cookie: set ? set.split(';')[0] : null, setCookie: set, headers: res.headers }
}

async function makeUser(email, role = 'member', name = 'Test User') {
  const url = await createInvite({ email, role })
  const token = url.split('#invite=')[1]
  const r = await call('POST', '/api/auth/invites/accept', { body: { token, password: PW, displayName: name } })
  assert.equal(r.status, 201, JSON.stringify(r.json))
  return { ...r.json, cookie: r.cookie, id: r.json.user.id }
}

before(async () => {
  await migrate()
  await pool.query('truncate users, audit_log, invites, password_resets, registrations cascade')
  server = createApp().listen(0)
  base = `http://localhost:${server.address().port}`
})
after(async () => { server.close(); await pool.end() })

describe('invites & registration', () => {
  it('refuses sign-up when registration is closed', async () => {
    process.env.OPEN_REGISTRATION = 'false'
    try { assert.equal((await call('POST', '/api/auth/register', { body: { email: 'x@y.com', password: PW, displayName: 'X' } })).status, 403) } finally { delete process.env.OPEN_REGISTRATION }
  })
  it('accepts a valid invite once, hashes the password, never stores raw tokens', async () => {
    const url = await createInvite({ email: 'Owner@Example.com', role: 'owner' })
    const token = url.split('#invite=')[1]
    const r = await call('POST', '/api/auth/invites/accept', { body: { token, password: PW, displayName: 'Will', phone: '07700 900123' } })
    assert.equal(r.status, 201)
    assert.equal(r.json.user.email, 'owner@example.com')
    assert.equal(r.json.user.phone, '07700 900123')
    assert.equal(r.json.user.role, 'owner')
    assert.ok(r.json.accessToken)
    assert.match(r.setCookie, /HttpOnly/i); assert.match(r.setCookie, /SameSite=Strict/i); assert.match(r.setCookie, /Path=\/api\/auth/)
    assert.equal(r.json.refreshToken, undefined, 'web clients must not get the refresh token in JSON')
    const { rows: [u] } = await pool.query("select password_hash from users where email='owner@example.com'")
    assert.match(u.password_hash, /^\$argon2id\$/)
    assert.ok(!u.password_hash.includes(PW))
    const { rows } = await pool.query('select 1 from invites where token_hash=$1', [Buffer.from(token)])
    assert.equal(rows.length, 0)
    assert.equal((await call('POST', '/api/auth/invites/accept', { body: { token, password: PW, displayName: 'Again' } })).status, 400, 'invite is single-use')
  })
  it('rejects weak passwords and bad phone numbers', async () => {
    const token = (await createInvite({ email: 'weak@example.com', role: 'member' })).split('#invite=')[1]
    assert.equal((await call('POST', '/api/auth/invites/accept', { body: { token, password: 'short', displayName: 'A' } })).status, 400)
    assert.equal((await call('POST', '/api/auth/invites/accept', { body: { token, password: PW, displayName: 'A', phone: 'abc' } })).status, 400)
  })
})

describe('phone numbers', () => {
  it('are stored as typed: no country code added, nothing blocked unless clearly not a number', async () => {
    const { normPhone } = await import('../auth/validate.js')
    for (const v of ['07774119353', '07774 119353', '+44 7774 119353', '(415) 555-0132', '01458 250123'])
      assert.equal(normPhone(v), v)
    assert.equal(normPhone('  07774   119353 '), '07774 119353', 'only whitespace is tidied')
    assert.equal(normPhone(''), '')
    for (const v of ['abc', '12', 'call me on 0777411']) assert.equal(normPhone(v), null, v)
  })
})

describe('self-registration', () => {
  const reg = { email: 'New.Person@Example.com', displayName: 'New Person', password: PW, phone: '07700900123' }
  const lastLink = (to) => outbox.filter((m) => m.to === to).at(-1)?.text.match(/#verify=(\S+)/)?.[1]
  it('can be left to Google only with EMAIL_SIGNUP=false', async () => {
    process.env.EMAIL_SIGNUP = 'false'
    try {
      assert.equal((await call('POST', '/api/auth/register', { body: reg })).status, 403)
      const d = (await call('GET', '/api/auth/oauth/providers')).json
      assert.equal(d.registration, true)
      assert.equal(d.emailSignup, false)
    } finally { delete process.env.EMAIL_SIGNUP }
  })

  it('can be closed with OPEN_REGISTRATION=false', async () => {
    process.env.OPEN_REGISTRATION = 'false'
    try { assert.equal((await call('POST', '/api/auth/register', { body: reg })).status, 403) } finally { delete process.env.OPEN_REGISTRATION }
  })
  it('creates no account until the emailed link is used, then signs in as a member', async () => {
        try {
      const r = await call('POST', '/api/auth/register', { body: reg })
      assert.equal(r.status, 202)
      assert.equal((await pool.query("select 1 from users where email='new.person@example.com'")).rowCount, 0, 'not created yet')
      assert.equal((await call('POST', '/api/auth/login', { body: { email: reg.email, password: PW } })).status, 401, 'cannot sign in unverified')
      const token = lastLink('new.person@example.com')
      assert.ok(token, 'verification email sent')
      assert.equal((await pool.query('select 1 from registrations where token_hash=$1', [Buffer.from(token)])).rowCount, 0, 'raw token never stored')
      const v = await call('POST', '/api/auth/register/verify', { body: { token } })
      assert.equal(v.status, 201); assert.equal(v.json.user.role, 'member'); assert.equal(v.json.user.phone, '07700900123')
      assert.equal((await call('POST', '/api/auth/register/verify', { body: { token } })).status, 400, 'single use')
      assert.equal((await call('POST', '/api/auth/login', { body: { email: reg.email, password: PW } })).status, 200)
    } finally { /* open by default */ }
  })
  it('answers identically for an email that already has an account, and does not leak', async () => {
        try {
      await makeUser('taken@example.com')
      const a = await call('POST', '/api/auth/register', { body: { ...reg, email: 'taken@example.com' } })
      const b = await call('POST', '/api/auth/register', { body: { ...reg, email: 'fresh@example.com' } })
      assert.equal(a.status, 202); assert.deepEqual(a.json, b.json)
      assert.equal((await pool.query("select 1 from registrations where email='taken@example.com'")).rowCount, 0)
    } finally { delete process.env.OPEN_REGISTRATION }
  })
  it('rejects weak passwords and expired links', async () => {
        try {
      assert.equal((await call('POST', '/api/auth/register', { body: { ...reg, email: 'w@example.com', password: 'short' } })).status, 400)
      await call('POST', '/api/auth/register', { body: { ...reg, email: 'exp@example.com' } })
      await pool.query("update registrations set expires_at = now() - interval '1 minute' where email='exp@example.com'")
      assert.equal((await call('POST', '/api/auth/register/verify', { body: { token: lastLink('exp@example.com') } })).status, 400)
    } finally { delete process.env.OPEN_REGISTRATION }
  })
})

describe('login, lockout & enumeration', () => {
  it('logs in and gives identical errors for unknown email vs wrong password', async () => {
    await makeUser('a@example.com')
    const ok = await call('POST', '/api/auth/login', { body: { email: 'A@example.com', password: PW } })
    assert.equal(ok.status, 200)
    const wrong = await call('POST', '/api/auth/login', { body: { email: 'a@example.com', password: 'nope-nope-nope-nope' } })
    const unknown = await call('POST', '/api/auth/login', { body: { email: 'ghost@example.com', password: PW } })
    assert.equal(wrong.status, 401); assert.equal(unknown.status, 401)
    assert.deepEqual(wrong.json, unknown.json)
  })
  it('locks the account after repeated failures, even for the right password', async () => {
    await makeUser('lock@example.com')
    for (let i = 0; i < config.maxFailedLogins; i++) {
      await call('POST', '/api/auth/login', { body: { email: 'lock@example.com', password: 'wrong-wrong-wrong' } })
    }
    const r = await call('POST', '/api/auth/login', { body: { email: 'lock@example.com', password: PW } })
    assert.equal(r.status, 401)
    await pool.query("update users set locked_until=null where email='lock@example.com'")
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'lock@example.com', password: PW } })).status, 200)
  })
  it('refuses disabled accounts', async () => {
    const u = await makeUser('dis@example.com')
    await pool.query("update users set status='disabled' where id=$1", [u.id])
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'dis@example.com', password: PW } })).status, 401)
  })
})

describe('access tokens (JWT)', () => {
  it('protects routes and verifies against the published JWKS', async () => {
    assert.equal((await call('GET', '/api/auth/me')).status, 401)
    const u = await makeUser('jwt@example.com')
    assert.equal((await call('GET', '/api/auth/me', { token: u.accessToken })).status, 200)
    const { payload, protectedHeader } = await jwtVerify(u.accessToken, createLocalJWKSet((await call('GET', '/.well-known/jwks.json')).json))
    assert.equal(payload.sub, u.id); assert.equal(protectedHeader.alg, 'EdDSA')
    assert.ok(payload.exp - payload.iat <= 600)
    assert.equal(JSON.stringify(jwks).includes('"d"'), false, 'JWKS must never contain the private key')
  })
  it('rejects tampered, unsigned, expired, wrong-audience and wrong-type tokens', async () => {
    const u = await makeUser('jwt2@example.com')
    const [h, p, s] = u.accessToken.split('.')
    const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), role: 'owner' })).toString('base64url')
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${p}.`
    const mk = (claims, typ = 'at+jwt', aud = config.audience, exp = '5m') =>
      new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA', kid, typ }).setSubject(u.id).setIssuer(config.issuer)
        .setAudience(aud).setIssuedAt().setExpirationTime(exp).setJti('x').sign(signingKey)
    const bad = [`${h}.${forgedPayload}.${s}`, none, await mk({}, 'at+jwt', config.audience, Math.floor(Date.now() / 1000) - 60),
      await mk({}, 'at+jwt', 'someone-else'), await mk({}, 'oauth-state+jwt')]
    for (const t of bad) assert.equal((await call('GET', '/api/auth/me', { token: t })).status, 401)
    assert.equal((await call('GET', '/api/auth/me', { token: await mk({}) })).status, 200, 'control: a correct token passes')
  })
})

describe('refresh tokens', () => {
  it('rotates on use, and re-use of an old token revokes the whole session', async () => {
    const u = await makeUser('rot@example.com')
    const r1 = await call('POST', '/api/auth/refresh', { cookie: u.cookie })
    assert.equal(r1.status, 200); assert.notEqual(r1.cookie, u.cookie)
    await pool.query("update refresh_tokens set used_at = now() - interval '1 minute' where used_at is not null")   // leave the grace window
    const replay = await call('POST', '/api/auth/refresh', { cookie: u.cookie })     // attacker replays the stolen, already-used token
    assert.equal(replay.status, 401)
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: r1.cookie })).status, 401, 'legit descendant is revoked too')
    const { rows } = await pool.query("select 1 from audit_log where event='refresh_reuse_detected' and user_id=$1", [u.id])
    assert.equal(rows.length, 1)
  })
  it('tolerates a concurrent tab inside the grace window without killing the session', async () => {
    const u = await makeUser('grace@example.com')
    const r1 = await call('POST', '/api/auth/refresh', { cookie: u.cookie })
    const late = await call('POST', '/api/auth/refresh', { cookie: u.cookie })
    assert.equal(late.status, 401)
    assert.equal(late.json.retry, true)
    assert.ok(!late.cookie, 'the new cookie from the other page is not wiped')
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: r1.cookie })).status, 200)
  })
  it('refuses cross-origin cookie use (CSRF)', async () => {
    const u = await makeUser('csrf@example.com')
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: u.cookie, origin: 'https://evil.example' })).status, 403)
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: u.cookie, origin: config.appOrigin })).status, 200)
  })
  it('logout kills the session; logout-all kills every device', async () => {
    const u = await makeUser('out@example.com')
    await call('POST', '/api/auth/logout', { cookie: u.cookie })
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: u.cookie })).status, 401)
    const a = await call('POST', '/api/auth/login', { body: { email: 'out@example.com', password: PW } })
    const b = await call('POST', '/api/auth/login', { body: { email: 'out@example.com', password: PW } })
    await call('POST', '/api/auth/logout-all', { token: a.json.accessToken })
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: b.cookie })).status, 401)
  })
  it('CLI clients get the refresh token in the body and no cookie', async () => {
    await makeUser('cli@example.com')
    const r = await call('POST', '/api/auth/login', { body: { email: 'cli@example.com', password: PW, client: 'cli' } })
    assert.ok(r.json.refreshToken); assert.equal(r.cookie, null)
    const n = await call('POST', '/api/auth/refresh', { body: { client: 'cli', refreshToken: r.json.refreshToken } })
    assert.equal(n.status, 200); assert.ok(n.json.refreshToken && n.json.refreshToken !== r.json.refreshToken)
  })
  it('stores only hashes of refresh tokens', async () => {
    const u = await makeUser('hash@example.com')
    const raw = u.cookie.split('=')[1]
    const { rows } = await pool.query('select 1 from refresh_tokens where token_hash=$1', [hashToken(raw)])
    assert.equal(rows.length, 1)
  })
})

describe('password reset & change', () => {
  it('answers identically for known and unknown emails', async () => {
    await makeUser('known@example.com')
    const a = await call('POST', '/api/auth/password/forgot', { body: { email: 'known@example.com' } })
    const b = await call('POST', '/api/auth/password/forgot', { body: { email: 'nobody@example.com' } })
    assert.equal(a.status, 200); assert.deepEqual(a.json, b.json)
  })
  it('resets once, signs out all devices, and the new password works', async () => {
    const u = await makeUser('reset@example.com')
    const raw = 'test-reset-token-' + Date.now()
    await pool.query("insert into password_resets (user_id, token_hash, expires_at) values ($1,$2, now() + interval '5 minutes')", [u.id, hashToken(raw)])
    const NEW = 'another long passphrase here'
    assert.equal((await call('POST', '/api/auth/password/reset', { body: { token: raw, password: NEW } })).status, 200)
    assert.equal((await call('POST', '/api/auth/password/reset', { body: { token: raw, password: NEW } })).status, 400, 'single use')
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: u.cookie })).status, 401, 'old sessions revoked')
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'reset@example.com', password: PW } })).status, 401)
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'reset@example.com', password: NEW } })).status, 200)
  })
  it('rejects expired reset tokens', async () => {
    const u = await makeUser('expired@example.com')
    await pool.query("insert into password_resets (user_id, token_hash, expires_at) values ($1,$2, now() - interval '1 minute')", [u.id, hashToken('old')])
    assert.equal((await call('POST', '/api/auth/password/reset', { body: { token: 'old', password: PW + '!' } })).status, 400)
  })
  it('change needs the current password and ends other sessions', async () => {
    const u = await makeUser('chg@example.com')
    const other = await call('POST', '/api/auth/login', { body: { email: 'chg@example.com', password: PW } })
    const NEW = 'a brand new long passphrase'
    assert.equal((await call('POST', '/api/auth/password/change', { token: u.accessToken, body: { currentPassword: 'wrong', newPassword: NEW } })).status, 403)
    const ok = await call('POST', '/api/auth/password/change', { token: u.accessToken, body: { currentPassword: PW, newPassword: NEW } })
    assert.equal(ok.status, 200)
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: other.cookie })).status, 401)
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: ok.cookie })).status, 200)
  })
})

describe('roles & admin', () => {
  it('members cannot use admin routes; admins can invite members but not admins', async () => {
    const m = await makeUser('member@example.com', 'member')
    const a = await makeUser('admin@example.com', 'admin')
    const o = await makeUser('boss@example.com', 'owner')
    assert.equal((await call('GET', '/api/admin/users', { token: m.accessToken })).status, 403)
    assert.equal((await call('POST', '/api/admin/invites', { token: a.accessToken, body: { email: 'n1@example.com', role: 'member' } })).status, 201)
    assert.equal((await call('POST', '/api/admin/invites', { token: a.accessToken, body: { email: 'n2@example.com', role: 'admin' } })).status, 403)
    assert.equal((await call('POST', '/api/admin/invites', { token: o.accessToken, body: { email: 'n3@example.com', role: 'admin' } })).status, 201)
  })
  it('disabling a user takes effect immediately on admin routes and kills their refresh tokens', async () => {
    const o = await makeUser('own2@example.com', 'owner')
    const a = await makeUser('adm2@example.com', 'admin')
    const r = await call('PATCH', `/api/admin/users/${a.id}`, { token: o.accessToken, body: { status: 'disabled' } })
    assert.equal(r.status, 200)
    assert.equal((await call('GET', '/api/admin/users', { token: a.accessToken })).status, 401, 'old access token no longer works on admin routes')
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: a.cookie })).status, 401)
  })
  it('protects the last owner and self-edits', async () => {
    await pool.query("update users set role='member' where role='owner'")
    const o = await makeUser('solo@example.com', 'owner')
    assert.equal((await call('PATCH', `/api/admin/users/${o.id}`, { token: o.accessToken, body: { role: 'member' } })).status, 400)
    assert.equal((await call('DELETE', '/api/auth/me', { token: o.accessToken, body: { confirmEmail: 'solo@example.com', password: PW } })).status, 409)
  })
})

describe('profile & erasure', () => {
  it('updates and clears optional phone; deletes account on confirmation', async () => {
    const u = await makeUser('me@example.com')
    const p = await call('PATCH', '/api/auth/me', { token: u.accessToken, body: { phone: '+447700900999' } })
    assert.equal(p.json.user.phone, '+447700900999')
    assert.equal((await call('PATCH', '/api/auth/me', { token: u.accessToken, body: { phone: '' } })).json.user.phone, null)
    assert.equal((await call('DELETE', '/api/auth/me', { token: u.accessToken, body: { confirmEmail: 'me@example.com', password: 'wrong' } })).status, 403)
    assert.equal((await call('DELETE', '/api/auth/me', { token: u.accessToken, body: { confirmEmail: 'me@example.com', password: PW } })).status, 200)
    assert.equal((await pool.query("select 1 from users where email='me@example.com'")).rowCount, 0)
    assert.equal((await call('POST', '/api/auth/refresh', { cookie: u.cookie })).status, 401)
  })
})

describe('hardening', () => {
  it('sets security headers, no-store on auth, and hides internals on errors', async () => {
    const r = await call('POST', '/api/auth/login', { body: { email: 'x@y.com', password: 'whatever-whatever' } })
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.ok(r.headers.get('content-security-policy')); assert.equal(r.headers.get('x-powered-by'), null)
    const bad = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' })
    assert.equal(bad.status, 400)
  })
})
