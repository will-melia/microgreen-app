import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { SignJWT, createRemoteJWKSet, jwtVerify } from 'jose'
import { config } from '../config.js'
import { pool, tx } from '../db.js'
import { audit } from './audit.js'
import { publicKey, signingKey, kid } from './keys.js'
import { noStore } from './middleware.js'
import { setRefreshCookie, startSession } from './sessions.js'
import { hashToken } from './tokens.js'
import { normName } from './validate.js'

// Google sign-in via OpenID Connect authorization-code flow + PKCE + state + nonce.
// A Google account can sign in if it already has an account here (matched by Google's verified email),
// holds a pending invitation, or OPEN_REGISTRATION=true (then a member account is created).
export const oauthRouter = Router()
oauthRouter.use(noStore)

const G = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  jwks: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
  issuers: ['https://accounts.google.com', 'accounts.google.com'],
}
const redirectUri = () => `${config.appUrl}/api/auth/oauth/google/callback`
const stateCookie = { httpOnly: true, secure: config.prod, sameSite: 'lax', path: `${config.basePath}/api/auth/oauth` }   // Lax: must survive the redirect back from Google
const b64 = (buf) => Buffer.from(buf).toString('base64url')
const fail = (res, code) => res.redirect(`${config.appUrl}/#auth_error=${code}`)

export const googleEnabled = () => !!(config.google.clientId && config.google.clientSecret)

oauthRouter.get('/providers', (_req, res) => res.json({ ok: true, google: googleEnabled(), registration: config.openRegistration, emailSignup: config.emailSignup }))

oauthRouter.get('/google/start', async (_req, res) => {
  if (!googleEnabled()) return fail(res, 'oauth_disabled')
  const state = b64(randomBytes(24)), nonce = b64(randomBytes(24)), verifier = b64(randomBytes(32))
  const jar = await new SignJWT({ state, nonce, verifier })
    .setProtectedHeader({ alg: 'EdDSA', kid, typ: 'oauth-state+jwt' }).setIssuedAt().setExpirationTime('10m').sign(signingKey)
  res.cookie('mg_oauth', jar, { ...stateCookie, maxAge: 10 * 60_000 })
  const q = new URLSearchParams({
    client_id: config.google.clientId, redirect_uri: redirectUri(), response_type: 'code',
    scope: 'openid email profile', state, nonce, prompt: 'select_account',
    code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
  })
  res.redirect(`${G.auth}?${q}`)
})

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

oauthRouter.get('/google/callback', async (req, res) => {
  res.clearCookie('mg_oauth', stateCookie)
  if (!googleEnabled()) return fail(res, 'oauth_disabled')
  try {
    if (req.query.error) return fail(res, 'oauth_denied')
    const { payload: saved } = await jwtVerify(req.cookies?.mg_oauth ?? '', publicKey, { algorithms: ['EdDSA'], typ: 'oauth-state+jwt' })
    if (!same(String(req.query.state ?? ''), saved.state) || typeof req.query.code !== 'string') return fail(res, 'oauth_state')

    const tr = await fetch(G.token, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code', code: req.query.code, redirect_uri: redirectUri(),
        client_id: config.google.clientId, client_secret: config.google.clientSecret, code_verifier: saved.verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!tr.ok) return fail(res, 'oauth_exchange')
    const { id_token } = await tr.json()
    const { payload: id } = await jwtVerify(id_token, G.jwks, { issuer: G.issuers, audience: config.google.clientId })
    if (!same(id.nonce, saved.nonce)) return fail(res, 'oauth_state')
    if (id.email_verified !== true || typeof id.email !== 'string') return fail(res, 'oauth_unverified_email')

    const email = id.email.toLowerCase()
    const user = await tx(async (c) => {
      const byIdentity = await c.query(
        'select u.* from oauth_identities o join users u on u.id=o.user_id where o.provider=$1 and o.subject=$2', ['google', id.sub])
      if (byIdentity.rows[0]) return byIdentity.rows[0]
      let { rows: [u] } = await c.query('select * from users where lower(email)=$1', [email])
      if (!u) {
        const { rows: [inv] } = await c.query(
          'select * from invites where lower(email)=$1 and used_at is null and expires_at > now() order by created_at desc limit 1 for update', [email])
        if (!inv && !config.openRegistration) return null         // not invited, sign-up closed
        ;({ rows: [u] } = await c.query(
          `insert into users (email, email_verified_at, display_name, role, last_login_at)
           values ($1, now(), $2, $3, now()) returning *`,
          [email, normName(id.name) ?? email.split('@')[0], inv?.role ?? 'member']))
        if (inv) await c.query('update invites set used_at=now() where id=$1', [inv.id])
      }
      await c.query('insert into oauth_identities (provider, subject, user_id) values ($1,$2,$3) on conflict do nothing', ['google', id.sub, u.id])
      return u
    })
    if (!user || user.status !== 'active') {
      await audit('oauth_login_refused', { req, userId: user?.id, meta: { provider: 'google' } })
      return fail(res, 'not_invited')
    }
    await pool.query('update users set last_login_at=now() where id=$1', [user.id])
    await audit('login', { req, userId: user.id, meta: { provider: 'google' } })
    const s = await startSession(user, req)
    setRefreshCookie(res, s.refreshToken, s.refreshExpiresAt)
    res.redirect(`${config.appUrl}/`)                         // SPA picks the session up via POST /refresh
  } catch (e) {
    console.error('oauth callback:', e.message)
    fail(res, 'oauth_error')
  }
})
