import { pool } from './db.js'
import { GRACE_DAYS } from '../shared/app.js'

/**
 * Can this user use the app right now? Read from the database on every call, so disabling an account or ending a plan
 * takes effect at once rather than when the access token expires.
 *   trial : no subscription row at all. Full app, within the trial's limits (shared/app.js, db/29_trial.sql).
 *   paid  : plan 'paid' and (paid_until in the future, or no end date and still active).
 *           A failed renewal ('past_due') keeps access for GRACE_DAYS after the paid period.
 *   free  : has had a subscription row and is not paid up (ended, or set free by an admin). Billing and export only.
 * Platform owners/admins (the people running the app) always have access.
 * A subscription row must only be written once money has really arrived (or by an admin): writing one ends the trial.
 */
export async function entitlement(userId) {
  const { rows: [r] } = await pool.query(
    `select u.role, u.status as user_status, s.user_id is not null as has_sub, s.plan, s.status as sub_status, s.paid_until
       from users u left join subscriptions s on s.user_id = u.id where u.id = $1`, [userId])
  const none = { active: false, entitled: false, plan: 'free', via: null, paid_until: null, cancelling: false, past_due: false }
  if (!r || r.user_status !== 'active') return none
  const open = { ...none, active: true, entitled: true }
  if (r.role === 'owner' || r.role === 'admin') return { ...open, plan: 'paid', via: 'staff' }
  if (!r.has_sub) return { ...open, plan: 'trial', via: 'trial' }
  const until = r.paid_until ? new Date(r.paid_until) : null
  const paid = r.plan === 'paid' && (until ? until > new Date() : r.sub_status === 'active')
  const grace = !paid && r.plan === 'paid' && r.sub_status === 'past_due' && until && until.getTime() + GRACE_DAYS * 86400_000 > Date.now()
  if (!paid && !grace) return { ...none, active: true }
  return { ...open, plan: 'paid', via: paid ? 'subscription' : 'grace', paid_until: r.paid_until, cancelling: r.sub_status === 'cancelled', past_due: r.sub_status === 'past_due' }
}
