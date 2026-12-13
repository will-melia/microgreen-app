import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { config } from './config.js'
import { pool } from './db.js'
import { noStore, requireAuth } from './auth/middleware.js'
import { entitlement } from './entitlement.js'
import { hasAccepted } from './legal.js'
import { PLANS, TOKEN_PACKS } from './plans.js'
import { StripeError, checkoutAvailable, portalUrl, reconcile, startCheckout, stripeConfig, stripeReady } from './stripe.js'
import { usageSummary } from './usage.js'
import { HttpError } from './auth/validate.js'
import { PRICE_GBP_MONTH } from '../shared/app.js'

// Plans and tokens. A new account is on the free trial, paid = a subscription, free = one that has ended. Tokens = AI credit.
// Users cannot write their own plan or balance here: Stripe's events (stripe.js), the functions below or an admin do that.
export const router = Router()
router.use(noStore, requireAuth)

export const tokenBalance = async (userId) => Number((await pool.query('select token_balance($1) as b', [userId])).rows[0].b)

/** Put a user on the paid plan until a date (null = no end date): a grant by hand. Card payments go through stripe.js. */
export async function activatePaid(userId, { until = null, provider = 'manual', externalRef = null, note = null } = {}) {
  await pool.query(
    `insert into subscriptions (user_id, plan, status, paid_until, provider, external_ref, note) values ($1,'paid','active',$2,$3,$4,$5)
     on conflict (user_id) do update set plan='paid', status='active', paid_until=excluded.paid_until, provider=excluded.provider,
       external_ref=excluded.external_ref, note=excluded.note`, [userId, until, provider, externalRef, note])
}

/** Back to free (immediately). Marked 'manual', so an old Stripe payment cannot bring the access back. */
export async function setFree(userId, note = null) {
  await pool.query(
    `insert into subscriptions (user_id, plan, status, paid_until, note) values ($1,'free','active',null,$2)
     on conflict (user_id) do update set plan='free', status='active', paid_until=null, provider='manual', note=excluded.note`, [userId, note])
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

// Each of these can ask Stripe something, so one account cannot hammer them.
const stripeLimit = rateLimit({
  windowMs: 60_000, limit: 40, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => req.auth.userId,
  skip: (req) => !config.rateLimit || (req.method === 'GET' && !req.query.refresh),
  message: { ok: false, error: 'Too many tries. Wait a minute and try again.' },
})

/** Stripe's own words stay in the server log; the screen gets something a grower can act on. */
async function withStripe(fn) {
  try { return await fn() } catch (e) {
    if (!(e instanceof StripeError)) throw e
    console.error('stripe:', e.status, e.stripeCode, e.message)
    throw new HttpError(502, 'We could not reach the payment company. Please try again in a minute.', 'stripe_unavailable')
  }
}

async function account(userId) {
  const { rows: [u] } = await pool.query("select id, email, role from users where id = $1 and status = 'active'", [userId])
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  return u
}

// ?refresh=1 asks Stripe first: the page uses it after Checkout or the portal, in case the event has not arrived yet.
router.get('/', stripeLimit, async (req, res) => {
  const { userId } = req.auth
  if (req.query.refresh && stripeReady()) await reconcile(userId).catch((e) => console.error('billing refresh failed:', e.message))
  const e = await entitlement(userId)
  const { rows: [r] } = await pool.query(
    `select s.provider, s.status, c.customer_id, c.paid_through from users u
       left join subscriptions s on s.user_id = u.id
       left join stripe_customers c on c.user_id = u.id and c.livemode = $2
      where u.id = $1`, [userId, stripeConfig().livemode])
  const provider = e.via === 'staff' ? null : r?.provider ?? null
  res.json({
    ok: true, plan: e.plan, via: e.via, access: e.entitled,
    // the date paid for, without the day's leeway a renewing subscription is given (stripe.js)
    paid_until: provider === 'stripe' && e.via === 'subscription' && r.paid_through ? r.paid_through : e.paid_until,
    cancelling: e.cancelling, provider,
    // still true once the seven days have run out: the card needs fixing, not a second subscription
    past_due: e.past_due || (provider === 'stripe' && r.status === 'past_due'),
    price_gbp: PRICE_GBP_MONTH,
    checkout_available: checkoutAvailable(),
    can_manage: stripeReady() && Boolean(r?.customer_id),
    usage: await usageSummary(userId, e),
    tokens: await tokenBalance(userId),
  })
})

router.post('/checkout', stripeLimit, async (req, res) => {
  const user = await account(req.auth.userId)
  if (!checkoutAvailable()) throw new HttpError(503, 'Payments are not switched on yet.', 'payments_off')
  if (user.role !== 'member') throw new HttpError(409, 'This account runs the app, so there is nothing to pay.', 'not_needed')
  const { rows: [grant] } = await pool.query(
    `select paid_until from subscriptions where user_id = $1 and provider <> 'stripe' and plan = 'paid'
        and (paid_until > now() or (paid_until is null and status = 'active'))`, [user.id])
  if (grant) throw new HttpError(409, 'Your access has already been set up, so there is nothing to pay now.', 'not_needed')
  if (!(await hasAccepted(user.id))) throw new HttpError(409, 'Please accept the terms before you subscribe.', 'terms_required')
  res.json({ ok: true, url: await withStripe(() => startCheckout(user)) })
})

router.post('/portal', stripeLimit, async (req, res) => {
  const user = await account(req.auth.userId)
  if (!stripeReady()) throw new HttpError(503, 'Payments are not switched on yet.', 'payments_off')
  res.json({ ok: true, url: await withStripe(() => portalUrl(user.id)) })
})

router.get('/plans', (_req, res) => res.json({ ok: true, plans: PLANS, token_packs: TOKEN_PACKS }))
router.get('/tokens', async (req, res) => {
  const { rows } = await pool.query(
    'select id, delta, reason, note, created_at from token_ledger where user_id = $1 order by id desc limit 100', [req.auth.userId])
  res.json({ ok: true, balance: await tokenBalance(req.auth.userId), history: rows })
})
