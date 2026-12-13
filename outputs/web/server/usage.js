// What a farm has used of its allowances, for the billing screen and the warnings. A null limit means unlimited.
import { pool } from './db.js'
import { aiUsage } from './ai.js'
import { TRIAL } from '../shared/app.js'

/** -> { trays: {used, limit}, orders: {used, limit}, ai: {used_pence, limit_pence, period: 'week'|'month'|null, resets_on} } */
export async function usageSummary(userId, entitlement) {
  const trial = entitlement?.via === 'trial'
  const { rows: [r] } = await pool.query(
    'select trial_trays_used($1) as trays, (select count(*)::int from trial_orders where user_id = $1 and not history) as orders', [userId])
  return {
    trays: { used: r.trays, limit: trial ? TRIAL.trays : null },
    orders: { used: r.orders, limit: trial ? TRIAL.orders : null },
    ai: await aiUsage(userId),
  }
}
