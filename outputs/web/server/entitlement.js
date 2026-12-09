import { pool } from './db.js'

/**
 * Can this user use the app right now? Read from the database on every call, so disabling an account or ending a plan
 * takes effect at once rather than when the access token expires.
 *   free  : no subscription row, a free row, or a paid period that has ended  -> account only, no app access
 *   paid  : plan 'paid' and (paid_until in the future, or no end date and still active)
 * Platform owners/admins (the people running the app) always have access.
 */
export async function entitlement(userId) {
  const { rows: [r] } = await pool.query(
    `select u.role, u.status as user_status, s.plan, s.status as sub_status, s.paid_until
       from users u left join subscriptions s on s.user_id = u.id where u.id = $1`, [userId])
  if (!r || r.user_status !== 'active') return { active: false, entitled: false, plan: 'free', via: null, paid_until: null, cancelling: false }
  const staff = r.role === 'owner' || r.role === 'admin'
  const paid = r.plan === 'paid' && (r.paid_until ? new Date(r.paid_until) > new Date() : r.sub_status === 'active')
  return {
    active: true, entitled: staff || paid, plan: staff || paid ? 'paid' : 'free',
    via: staff ? 'staff' : paid ? 'subscription' : null,
    paid_until: paid ? r.paid_until : null, cancelling: paid && r.sub_status === 'cancelled',
  }
}
