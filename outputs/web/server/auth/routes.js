import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { config } from '../config.js'
import { pool, tx } from '../db.js'
import { APP_NAME } from '../../shared/app.js'
import { cancelSubscriptionFor } from '../stripe.js'
import { audit } from './audit.js'
import { sendMail } from './mailer.js'
import { noStore, requireAuth, sameOriginOnly } from './middleware.js'
import { burnTime, hashPassword, needsRehash, passwordProblem, verifyPassword } from './passwords.js'
import {
  clearRefreshCookie, publicUser, revokeAllForUser, revokeFamilyByToken, rotateSession,
  setRefreshCookie, startSession,
} from './sessions.js'
import { hashToken, newOpaqueToken } from './tokens.js'
import { HttpError, isString, normName, normPhone } from './validate.js'
import { normEmail } from './validate.js'

export const router = Router()
router.use(noStore)

const limit = (windowMs, max) => rateLimit({
  windowMs, limit: max, standardHeaders: 'draft-8', legacyHeaders: false,
  skip: () => !config.rateLimit,
  message: { ok: false, error: 'Too many requests. Please try again later.' },
})
const loginLimit = limit(15 * 60_000, 20)
const slowLimit = limit(60 * 60_000, 10)
const refreshLimit = limit(60_000, 60)

const isCli = (b) => b?.client === 'cli'

async function providersFor(userId) {
  const { rows } = await pool.query('select provider from oauth_identities where user_id=$1', [userId])
  return rows.map((r) => r.provider)
}

/** Issue a session and respond. Web: refresh token in an HttpOnly cookie. CLI: in the JSON body. */
export async function respondWithSession(req, res, user, { status = 200 } = {}) {
  const s = await startSession(user, req)
  return sendSession(req, res, user, s, status)
}
async function sendSession(req, res, user, s, status = 200) {
  const body = { ok: true, accessToken: s.accessToken, expiresIn: s.expiresIn, user: publicUser(user, await providersFor(user.id)) }
  if (isCli(req.body)) body.refreshToken = s.refreshToken
  else setRefreshCookie(res, s.refreshToken, s.refreshExpiresAt)
  res.status(status).json(body)
}

// ---------------------------------------------------------------- login
router.post('/login', loginLimit, async (req, res) => {
  const email = normEmail(req.body?.email)
  const pw = req.body?.password
  if (!email || !isString(pw, 1024)) throw new HttpError(400, 'Email and password are required.')

  const { rows: [user] } = await pool.query('select * from users where lower(email)=$1', [email])
  const locked = user?.locked_until && user.locked_until > new Date()
  let ok = false
  if (user?.password_hash && !locked) ok = await verifyPassword(user.password_hash, pw)
  else await burnTime(pw)                                   // same cost whether or not the account exists

  if (!ok || user.status !== 'active') {
    if (user && !locked && user.password_hash && !ok) {
      await pool.query(
        `update users set
           failed_logins = case when failed_logins + 1 >= $2 then 0 else failed_logins + 1 end,
           locked_until  = case when failed_logins + 1 >= $2 then now() + make_interval(secs => $3) else locked_until end
         where id=$1`, [user.id, config.maxFailedLogins, config.lockoutSec])
    }
    await audit(ok ? 'login_blocked' : 'login_failed', { req, userId: user?.id, meta: locked ? { locked: true } : null })
    // One generic message for: unknown email, wrong password, locked, disabled.
    throw new HttpError(401, 'Invalid email or password.')
  }

  const upd = needsRehash(user.password_hash) ? await hashPassword(pw) : user.password_hash
  await pool.query('update users set failed_logins=0, locked_until=null, last_login_at=now(), password_hash=$2 where id=$1', [user.id, upd])
  await audit('login', { req, userId: user.id })
  await respondWithSession(req, res, user)
})

// ---------------------------------------------------------------- refresh / logout
router.post('/refresh', refreshLimit, sameOriginOnly, async (req, res) => {
  const raw = req.cookies?.[config.cookieName] || (isCli(req.body) && req.body.refreshToken)
  if (!isString(raw, 256)) throw new HttpError(401, 'No session.')
  const s = await rotateSession(raw, req)
  // another page of this browser rotated the same token a moment ago: its answer carries the new cookie, so leave the cookie alone
  if (s?.raced) return res.status(401).json({ ok: false, retry: true, error: 'Signing in on another page. Try again.' })
  if (!s) {
    clearRefreshCookie(res)
    throw new HttpError(401, 'Session expired. Please sign in again.')
  }
  await sendSession(req, res, s.user, s)
})

router.post('/logout', sameOriginOnly, async (req, res) => {
  const raw = req.cookies?.[config.cookieName] || (isCli(req.body) && req.body.refreshToken)
  if (isString(raw, 256)) await revokeFamilyByToken(raw)
  clearRefreshCookie(res)
  res.json({ ok: true })
})

router.post('/logout-all', requireAuth, async (req, res) => {
  await revokeAllForUser(req.auth.userId)
  await audit('logout_all', { req, userId: req.auth.userId })
  clearRefreshCookie(res)
  res.json({ ok: true })
})

// ---------------------------------------------------------------- invites (the only way to join)
router.post('/invites/accept', slowLimit, async (req, res) => {
  const { token, password, displayName, phone } = req.body || {}
  const name = normName(displayName)
  const ph = phone ? normPhone(phone) : ''
  if (!isString(token, 256)) throw new HttpError(400, 'Invalid or expired invitation.')
  if (!name) throw new HttpError(400, 'Please enter your name.')
  if (ph === null) throw new HttpError(400, 'Please enter a valid phone number.')

  const user = await tx(async (c) => {
    const { rows: [inv] } = await c.query(
      'select * from invites where token_hash=$1 and used_at is null and expires_at > now() for update', [hashToken(token)])
    if (!inv) throw new HttpError(400, 'Invalid or expired invitation.')
    const problem = passwordProblem(password, { email: inv.email })
    if (problem) throw new HttpError(400, problem)
    const { rows: [dupe] } = await c.query('select 1 from users where lower(email)=$1', [inv.email.toLowerCase()])
    if (dupe) throw new HttpError(400, 'Invalid or expired invitation.')
    const { rows: [u] } = await c.query(
      `insert into users (email, email_verified_at, display_name, phone, password_hash, role, last_login_at)
       values ($1, now(), $2, $3, $4, $5, now()) returning *`,
      [inv.email.toLowerCase(), name, ph || null, await hashPassword(password), inv.role])
    await c.query('update invites set used_at=now() where id=$1', [inv.id])
    return u
  })
  await audit('invite_accepted', { req, userId: user.id, meta: { role: user.role } })
  await respondWithSession(req, res, user, { status: 201 })
})

// ---------------------------------------------------------------- self-registration (when OPEN_REGISTRATION=true)
// Always answers 202 with the same message, whether or not the email already has an account.
router.post('/register', slowLimit, async (req, res) => {
  if (!config.openRegistration) throw new HttpError(403, 'Registration is by invitation only.')
  if (!config.emailSignup) throw new HttpError(403, 'Please sign up with Google.')
  const { email: rawEmail, password, displayName, phone } = req.body || {}
  const email = normEmail(rawEmail), name = normName(displayName), ph = phone ? normPhone(phone) : ''
  if (!email) throw new HttpError(400, 'Please enter a valid email address.')
  if (!name) throw new HttpError(400, 'Please enter your name.')
  if (ph === null) throw new HttpError(400, 'Please enter a valid phone number.')
  const problem = passwordProblem(password, { email })
  if (problem) throw new HttpError(400, problem)

  const hash = await hashPassword(password)                  // always hashed: same timing for new and existing emails
  const { rows: [existing] } = await pool.query('select 1 from users where lower(email)=$1', [email])
  if (existing) {
    sendMail({ to: email, subject: `${APP_NAME} sign-up`, text: `Someone tried to register with this email, but it already has an account.\nSign in, or reset your password if you've forgotten it: ${config.appUrl}/\n\nIf this wasn't you, ignore this email.` })
      .catch((e) => console.error('mail failed:', e.message))
  } else {
    const raw = newOpaqueToken()
    await tx(async (c) => {
      await c.query('delete from registrations where lower(email)=$1', [email])      // newest request wins
      await c.query(
        `insert into registrations (email, display_name, phone, password_hash, token_hash, expires_at)
         values ($1,$2,$3,$4,$5, now() + make_interval(secs => $6))`,
        [email, name, ph || null, hash, hashToken(raw), config.verifyTtlSec])
    })
    await audit('registration_requested', { req })
    sendMail({ to: email, subject: `Confirm your ${APP_NAME} account`, text: `Hi ${name},\n\nConfirm your email to finish creating your account (link valid 24 hours):\n${config.appUrl}/#verify=${raw}\n\nIf you didn't sign up, ignore this email.` })
      .catch((e) => console.error('mail failed:', e.message))
  }
  res.status(202).json({ ok: true, message: 'Check your email to finish creating your account.' })
})

router.post('/register/verify', slowLimit, async (req, res) => {
  const token = req.body?.token
  if (!isString(token, 256)) throw new HttpError(400, 'Invalid or expired link.')
  const user = await tx(async (c) => {
    const { rows: [r] } = await c.query('select * from registrations where token_hash=$1 and expires_at > now() for update', [hashToken(token)])
    if (!r) throw new HttpError(400, 'Invalid or expired link.')
    const { rows: [dupe] } = await c.query('select 1 from users where lower(email)=$1', [r.email.toLowerCase()])
    if (dupe) throw new HttpError(400, 'Invalid or expired link.')
    const { rows: [u] } = await c.query(
      `insert into users (email, email_verified_at, display_name, phone, password_hash, role, last_login_at)
       values ($1, now(), $2, $3, $4, 'member', now()) returning *`, [r.email.toLowerCase(), r.display_name, r.phone, r.password_hash])
    await c.query('delete from registrations where lower(email)=$1', [r.email.toLowerCase()])
    return u
  })
  await audit('registered', { req, userId: user.id })
  await respondWithSession(req, res, user, { status: 201 })
})

// ---------------------------------------------------------------- password reset
router.post('/password/forgot', slowLimit, async (req, res) => {
  const email = normEmail(req.body?.email)
  if (email) {
    const { rows: [u] } = await pool.query("select * from users where lower(email)=$1 and status='active'", [email])
    if (u) {
      const raw = newOpaqueToken()
      await tx(async (c) => {
        await c.query('update password_resets set used_at=now() where user_id=$1 and used_at is null', [u.id])
        await c.query('insert into password_resets (user_id, token_hash, expires_at) values ($1,$2, now() + make_interval(secs => $3))',
          [u.id, hashToken(raw), config.resetTtlSec])
      })
      await audit('password_reset_requested', { req, userId: u.id })
      // Token goes in the URL fragment: never sent to servers, proxies or Referer headers.
      sendMail({
        to: u.email, subject: `Reset your ${APP_NAME} password`,
        text: `Use this link within 30 minutes to choose a new password:\n${config.appUrl}/#reset=${raw}\n\nIf you didn't ask for this, ignore this email.`,
      }).catch((e) => console.error('mail failed:', e.message))
    }
  }
  res.json({ ok: true, message: 'If that email is registered, a reset link is on its way.' })   // identical either way
})

router.post('/password/reset', slowLimit, async (req, res) => {
  const { token, password } = req.body || {}
  if (!isString(token, 256)) throw new HttpError(400, 'Invalid or expired reset link.')
  const userId = await tx(async (c) => {
    const { rows: [r] } = await c.query(
      'select * from password_resets where token_hash=$1 and used_at is null and expires_at > now() for update', [hashToken(token)])
    if (!r) throw new HttpError(400, 'Invalid or expired reset link.')
    const { rows: [u] } = await c.query('select email from users where id=$1', [r.user_id])
    const problem = passwordProblem(password, { email: u.email })
    if (problem) throw new HttpError(400, problem)
    await c.query('update users set password_hash=$2, failed_logins=0, locked_until=null, updated_at=now() where id=$1',
      [r.user_id, await hashPassword(password)])
    await c.query('update password_resets set used_at=now() where user_id=$1 and used_at is null', [r.user_id])
    await revokeAllForUser(r.user_id, c)                     // a reset signs out every device
    return r.user_id
  })
  await audit('password_reset', { req, userId })
  res.json({ ok: true })
})

// ---------------------------------------------------------------- current user
router.get('/me', requireAuth, async (req, res) => {
  const { rows: [u] } = await pool.query("select * from users where id=$1 and status='active'", [req.auth.userId])
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  res.json({ ok: true, user: publicUser(u, await providersFor(u.id)) })
})

router.patch('/me', requireAuth, async (req, res) => {
  const sets = []; const vals = [req.auth.userId]
  if ('displayName' in req.body) {
    const n = normName(req.body.displayName)
    if (!n) throw new HttpError(400, 'Please enter a valid name.')
    vals.push(n); sets.push(`display_name=$${vals.length}`)
  }
  if ('phone' in req.body) {
    const p = normPhone(req.body.phone)
    if (p === null) throw new HttpError(400, 'Please enter a valid phone number.')
    vals.push(p || null); sets.push(`phone=$${vals.length}`)
  }
  if (!sets.length) throw new HttpError(400, 'Nothing to update.')
  const { rows: [u] } = await pool.query(
    `update users set ${sets.join(', ')}, updated_at=now() where id=$1 and status='active' returning *`, vals)
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  await audit('profile_updated', { req, userId: u.id, meta: { fields: Object.keys(req.body) } })
  res.json({ ok: true, user: publicUser(u, await providersFor(u.id)) })
})

router.post('/password/change', requireAuth, loginLimit, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {}
  const { rows: [u] } = await pool.query("select * from users where id=$1 and status='active'", [req.auth.userId])
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  if (u.password_hash && !(isString(currentPassword, 1024) && await verifyPassword(u.password_hash, currentPassword))) {
    await audit('password_change_failed', { req, userId: u.id })
    throw new HttpError(403, 'Current password is incorrect.')
  }
  const problem = passwordProblem(newPassword, { email: u.email })
  if (problem) throw new HttpError(400, problem)
  await tx(async (c) => {
    await c.query('update users set password_hash=$2, updated_at=now() where id=$1', [u.id, await hashPassword(newPassword)])
    await revokeAllForUser(u.id, c)                          // sign out everywhere else…
  })
  await audit('password_changed', { req, userId: u.id })
  await respondWithSession(req, res, u)                      // …and keep this device signed in
})

// Right to erasure: removes the account and its sessions/identities. Audit rows keep only the opaque user id.
router.delete('/me', requireAuth, loginLimit, async (req, res) => {
  const { rows: [u] } = await pool.query("select * from users where id=$1 and status='active'", [req.auth.userId])
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  if (normEmail(req.body?.confirmEmail) !== u.email.toLowerCase()) throw new HttpError(400, 'Type your email address to confirm.')
  if (u.password_hash && !(isString(req.body?.password, 1024) && await verifyPassword(u.password_hash, req.body.password))) {
    throw new HttpError(403, 'Password is incorrect.')
  }
  if (u.role === 'owner') {
    const { rows: [{ n }] } = await pool.query("select count(*)::int n from users where role='owner' and status='active'")
    if (n <= 1) throw new HttpError(409, 'You are the only owner. Promote someone else first.')
  }
  // stop any subscription first: once the account is gone nothing could find it to stop it
  await cancelSubscriptionFor(u.id).catch((e) => {
    console.error('account deletion: could not cancel the subscription:', e.message)
    throw new HttpError(502, 'Your subscription could not be cancelled, so nothing was deleted. Try again in a moment.')
  })
  await pool.query('delete from users where id=$1', [u.id])      // cascades to the farm profile and every table of this user's data
  await audit('account_deleted', { req, userId: u.id })
  clearRefreshCookie(res)
  res.json({ ok: true })
})
