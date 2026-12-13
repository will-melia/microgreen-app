// What the assistant and forecast are allowed to spend. Every call to the model reserves its likely cost first and then
// records what it really cost, so calls running at the same time cannot all slip under the limit.
//   trial: TRIAL.aiPencePerWeek, from Monday        paid: PAID_AI_PENCE_PER_MONTH, from the 1st        staff: no limit
import { pool, tx } from './db.js'
import { entitlement } from './entitlement.js'
import { HttpError } from './auth/validate.js'
import { PAID_AI_PENCE_PER_MONTH, TRIAL } from '../shared/app.js'

// OpenRouter bills in dollars. A deliberately cautious fixed rate, so a limit in pounds is never overspent by the exchange rate.
const gbpPerUsd = () => Number(process.env.AI_GBP_PER_USD) || 0.8
const pence = (usd) => usd * gbpPerUsd() * 100

async function allowance(userId) {
  const e = await entitlement(userId)
  if (e.via === 'staff') return { limit: null, period: null }
  if (e.via === 'trial') return { limit: TRIAL.aiPencePerWeek, period: 'week' }
  return { limit: e.entitled ? PAID_AI_PENCE_PER_MONTH : 0, period: 'month' }
}

const SINCE = `date_trunc($2, now() at time zone 'Europe/London') at time zone 'Europe/London'`
const spent = async (c, userId, period) => pence((await c.query(
  `select coalesce(sum(usd), 0)::float8 as usd from ai_usage where user_id = $1 and at >= ${SINCE}`, [userId, period])).rows[0].usd)

export async function aiUsage(userId) {
  const { limit, period } = await allowance(userId)
  if (limit === null) return { used_pence: 0, limit_pence: null, period: null, resets_on: null }
  const { rows: [r] } = await pool.query(`select (date_trunc($1, now() at time zone 'Europe/London') + ('1 ' || $1)::interval)::date::text as d`, [period])
  return { used_pence: Math.min(limit, Math.round(await spent(pool, userId, period))), limit_pence: limit, period, resets_on: r.d }
}

const used = ({ limit, period }) => new HttpError(402, period === 'week'
  ? `You have used this week's free AI allowance. It starts again on Monday, or upgrade for more.`
  : `You have used this month's AI allowance. It starts again on the 1st. Everything else keeps working.`, 'ai_limit')

/** Is there room for a call of about this many dollars? */
export async function aiLeft(userId, estimateUsd = 0.01) {
  const a = await allowance(userId)
  return a.limit === null || (await spent(pool, userId, a.period)) + pence(estimateUsd) <= a.limit
}

/** Hold the likely cost of one call. Throws 402 'ai_limit' when there is no room. -> an id for settleAi. */
export async function reserveAi(userId, kind, estimateUsd = 0.01) {
  const a = await allowance(userId)
  return tx(async (c) => {
    await c.query('select pg_advisory_xact_lock(hashtextextended($1, 731))', [userId])
    if (a.limit !== null && (await spent(c, userId, a.period)) + pence(estimateUsd) > a.limit) throw used(a)
    const { rows: [r] } = await c.query('insert into ai_usage (user_id, kind, usd) values ($1,$2,$3) returning id', [userId, kind, estimateUsd])
    return r.id
  })
}

/** What the call really cost. Pass 0 when nothing was charged; pass nothing when unknown, and the estimate stands. */
export async function settleAi(id, usd) {
  if (typeof usd === 'number' && usd >= 0) await pool.query('update ai_usage set usd = $2 where id = $1', [id, usd])
}
