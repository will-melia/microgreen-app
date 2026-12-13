import { Router } from 'express'
import { config } from '../config.js'
import { pool, tx } from '../db.js'
import { APP_NAME } from '../../shared/app.js'
import { audit } from './audit.js'
import { sendMail } from './mailer.js'
import { noStore, requireRole } from './middleware.js'
import { revokeAllForUser } from './sessions.js'
import { hashToken, newOpaqueToken } from './tokens.js'
import { HttpError, normEmail } from './validate.js'
import { activatePaid, creditTokens, setFree } from '../billing.js'

export const adminRouter = Router()
adminRouter.use(noStore, requireRole('owner', 'admin'))

const ROLES = ['owner', 'admin', 'member']
// Owners manage everyone; admins manage members only.
const canGrant = (actor, role) => actor.role === 'owner' || role === 'member'

export async function createInvite({ email, role, invitedBy }) {
  const raw = newOpaqueToken()
  await tx(async (c) => {
    await c.query('update invites set used_at=now() where lower(email)=$1 and used_at is null', [email])   // supersede older ones
    await c.query(
      `insert into invites (email, role, token_hash, invited_by, expires_at)
       values ($1,$2,$3,$4, now() + make_interval(secs => $5))`,
      [email, role, hashToken(raw), invitedBy ?? null, config.inviteTtlSec])
  })
  return `${config.appOrigin}/#invite=${raw}`          // fragment: not sent to servers or leaked via Referer
}

adminRouter.post('/invites', async (req, res) => {
  const email = normEmail(req.body?.email)
  const role = req.body?.role ?? 'member'
  if (!email) throw new HttpError(400, 'A valid email is required.')
  if (!ROLES.includes(role)) throw new HttpError(400, 'Unknown role.')
  if (!canGrant(req.user, role)) throw new HttpError(403, 'Only an owner can invite admins or owners.')
  const { rows: [existing] } = await pool.query('select 1 from users where lower(email)=$1', [email])
  if (existing) throw new HttpError(409, 'That person already has an account.')
  const inviteUrl = await createInvite({ email, role, invitedBy: req.user.id })
  await audit('invite_created', { req, userId: req.user.id, meta: { role } })
  sendMail({
    to: email, subject: `You have been invited to ${APP_NAME}`,
    text: `${req.user.display_name} invited you. Set up your account within 7 days:\n${inviteUrl}`,
  }).catch((e) => console.error('mail failed:', e.message))
  res.status(201).json({ ok: true, inviteUrl })        // returned too, so it can be shared by hand until email is wired up
})

// Plan and tokens by hand (until payments are wired up): { plan: 'paid'|'free', until: 'YYYY-MM-DD'|null }, { amount, note }
adminRouter.put('/users/:id/plan', async (req, res) => {
  const { plan, until, note } = req.body || {}
  if (!['free', 'paid'].includes(plan)) throw new HttpError(400, "plan must be 'free' or 'paid'.")
  if (until != null && (typeof until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || Number.isNaN(Date.parse(until)))) throw new HttpError(400, 'until must be a date (YYYY-MM-DD) or null.')
  const { rowCount } = await pool.query('select 1 from users where id=$1', [req.params.id])
  if (!rowCount) throw new HttpError(404, 'User not found.')
  if (plan === 'paid') await activatePaid(req.params.id, { until: until ? `${until}T23:59:59Z` : null, note: typeof note === 'string' ? note.slice(0, 500) : null })
  else await setFree(req.params.id, typeof note === 'string' ? note.slice(0, 500) : null)
  await audit('plan_changed', { req, userId: req.user.id, meta: { target: req.params.id, plan, until: until ?? null } })
  res.json({ ok: true })
})

adminRouter.post('/users/:id/tokens', async (req, res) => {
  const amount = Number(req.body?.amount)
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 1e9) throw new HttpError(400, 'amount must be a whole number, not zero.')
  const { rowCount } = await pool.query('select 1 from users where id=$1', [req.params.id])
  if (!rowCount) throw new HttpError(404, 'User not found.')
  const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : null
  const balance = await creditTokens(req.params.id, amount, { reason: amount > 0 ? 'grant' : 'adjustment', note })
  await audit('tokens_changed', { req, userId: req.user.id, meta: { target: req.params.id, amount } })
  res.json({ ok: true, balance })
})

adminRouter.get('/users', async (_req, res) => {
  const { rows } = await pool.query(
    `select u.id, u.email, u.display_name, u.role, u.status, u.last_login_at, u.created_at,
            (u.password_hash is not null) as has_password, coalesce(s.plan, 'free') as plan, s.paid_until, token_balance(u.id) as tokens
       from users u left join subscriptions s on s.user_id = u.id order by u.created_at`)
  res.json({ ok: true, users: rows })
})

adminRouter.patch('/users/:id', async (req, res) => {
  const { role, status } = req.body || {}
  const { rows: [target] } = await pool.query('select * from users where id=$1', [req.params.id])
  if (!target) throw new HttpError(404, 'User not found.')
  if (target.id === req.user.id) throw new HttpError(400, 'You cannot change your own role or status.')
  if (!canGrant(req.user, target.role)) throw new HttpError(403, 'Only an owner can change admins or owners.')
  if (role !== undefined && (!ROLES.includes(role) || !canGrant(req.user, role))) throw new HttpError(403, 'You cannot assign that role.')
  if (status !== undefined && !['active', 'disabled'].includes(status)) throw new HttpError(400, 'Unknown status.')
  if (role === undefined && status === undefined) throw new HttpError(400, 'Nothing to update.')

  const newRole = role ?? target.role
  const newStatus = status ?? target.status
  if (target.role === 'owner' && target.status === 'active' && (newRole !== 'owner' || newStatus !== 'active')) {
    const { rows: [{ n }] } = await pool.query("select count(*)::int n from users where role='owner' and status='active'")
    if (n <= 1) throw new HttpError(409, 'There must be at least one active owner.')
  }
  const { rows: [u] } = await pool.query('update users set role=$2, status=$3, updated_at=now() where id=$1 returning id,email,role,status',
    [target.id, newRole, newStatus])
  if (newStatus === 'disabled' || newRole !== target.role) await revokeAllForUser(target.id)   // force re-login with new rights
  await audit('user_updated', { req, userId: req.user.id, meta: { target: target.id, role: newRole, status: newStatus } })
  res.json({ ok: true, user: u })
})
