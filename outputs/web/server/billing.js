import { Router } from 'express'
import { pool } from './db.js'
import { noStore, requireAuth } from './auth/middleware.js'
import { entitlement } from './entitlement.js'
import { PLANS, TOKEN_PACKS } from './plans.js'
import { HttpError } from './auth/validate.js'

// Plans and tokens. Free = account only, paid = app access, tokens = credit for the AI agent.
// Users can only READ their own plan and balance here. Changing them is done by the server (functions below) or an admin.
export const router = Router()
router.use(noStore, requireAuth)

export const tokenBalance = async (userId) => Number((await pool.query('select token_balance($1) as b', [userId])).rows[0].b)

/** Put a user on the paid plan until a date (null = no end date). Call this from a payment webhook once one exists. */
export async function activatePaid(userId, { until = null, provider = 'manual', externalRef = null, note = null } = {}) {
  await pool.query(
    `insert into subscriptions (user_id, plan, status, paid_until, provider, external_ref, note) values ($1,'paid','active',$2,$3,$4,$5)
     on conflict (user_id) do update set plan='paid', status='active', paid_until=excluded.paid_until, provider=excluded.provider,
       external_ref=excluded.external_ref, note=excluded.note`, [userId, until, provider, externalRef, note])
}

/** Back to free (immediately). */
export async function setFree(userId, note = null) {
  await pool.query(
    `insert into subscriptions (user_id, plan, status, paid_until, note) values ($1,'free','active',null,$2)
     on conflict (user_id) do update set plan='free', status='active', paid_until=null, note=excluded.note`, [userId, note])
}

/** Add tokens (a purchase or a grant). Same `ref` twice is ignored, so a retried payment cannot credit twice. Returns the new balance. */
export async function creditTokens(userId, amount, { reason = 'grant', ref = null, note = null } = {}) {
  try {
    await pool.query('insert into token_ledger (user_id, delta, reason, ref, note) values ($1,$2,$3,$4,$5) on conflict do nothing', [userId, amount, reason, ref, note])
  } catch (e) {
    if (e.code === 'MG402') throw new HttpError(400, 'That would take the balance below zero.')
    throw e
  }
  return tokenBalance(userId)
}

/**
 * Spend tokens for one agent request. Throws HttpError 402 when the balance is too low (the balance never goes below zero).
 * `ref` should identify the request: spending the same ref twice charges once.
 */
export async function spendTokens(userId, amount, ref, note = null) {
  try {
    await pool.query("insert into token_ledger (user_id, delta, reason, ref, note) values ($1,$2,'agent_use',$3,$4) on conflict do nothing", [userId, -Math.abs(amount), ref, note])
  } catch (e) {
    if (e.code === 'MG402') throw new HttpError(402, 'Not enough tokens. Buy more to keep using the assistant.', 'tokens_required')
    throw e
  }
  return tokenBalance(userId)
}

router.get('/', async (req, res) => {
  const e = await entitlement(req.auth.userId)
  res.json({ ok: true, plan: e.plan, access: e.entitled, paid_until: e.paid_until, cancelling: e.cancelling, tokens: await tokenBalance(req.auth.userId) })
})
router.get('/plans', (_req, res) => res.json({ ok: true, plans: PLANS, token_packs: TOKEN_PACKS }))
router.get('/tokens', async (req, res) => {
  const { rows } = await pool.query(
    'select id, delta, reason, note, created_at from token_ledger where user_id = $1 order by id desc limit 100', [req.auth.userId])
  res.json({ ok: true, balance: await tokenBalance(req.auth.userId), history: rows })
})
