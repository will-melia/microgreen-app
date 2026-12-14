// Everything that talks to Stripe: the API, Checkout and the portal, what a farm's subscription means for its access,
// cancelling, and the reconcile command. No Stripe SDK: the REST API with fetch (form-encoded), pinned to one version.
//   npm run stripe:reconcile -- <email or user id> | --all
//   npm run stripe:review                      (refunds, disputes and anything else to look at)
//   npm run stripe:review -- --done evt_123
import { createHmac, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { config } from './config.js'
import { pool, tx } from './db.js'
import { HttpError } from './auth/validate.js'

export const API_VERSION = '2026-11-18.endive'

/** The events the webhook endpoint needs. */
export const WEBHOOK_EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired',
  'invoice.paid', 'invoice.payment_failed', 'invoice.payment_action_required',
  'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.paused', 'customer.subscription.resumed',
  'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed',
]

// Stripe takes a renewal payment about an hour after the old period ends. A subscription that is set to renew therefore
// keeps access this long past the paid date, or every farm would be locked out for that hour each month.
export const RENEWAL_LEEWAY_MS = 24 * 3600_000

const LIVE = new Set(['active', 'past_due', 'unpaid', 'trialing', 'paused'])     // subscriptions that can still charge
const OVER = new Set(['canceled', 'incomplete_expired'])

// ---- settings (read each time, so tests can change them) ----------------------------------------------------------------

export function stripeConfig() {
  const key = process.env.STRIPE_SECRET_KEY || ''
  return {
    key,
    base: (process.env.STRIPE_API_URL || 'https://api.stripe.com').replace(/\/$/, ''),
    priceId: process.env.STRIPE_PRICE_ID || '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
    portalConfig: process.env.STRIPE_PORTAL_CONFIG_ID || '',
    livemode: /^(sk|rk)_live_/.test(key),
  }
}
/** A key is set. Tests also need a fake to talk to: they never reach Stripe, whatever is in .env. */
export const stripeReady = () => Boolean(process.env.STRIPE_SECRET_KEY) && !(config.test && !process.env.STRIPE_API_URL)
/** New subscriptions can be started. STRIPE_CHECKOUT=off pauses them; the portal and webhooks carry on. */
export const checkoutAvailable = () => stripeReady() && Boolean(process.env.STRIPE_PRICE_ID) && process.env.STRIPE_CHECKOUT !== 'off'
  && (!config.prod || Boolean(process.env.STRIPE_WEBHOOK_SECRET))             // never sell what could not be kept up to date

// ---- the API ------------------------------------------------------------------------------------------------------------

export class StripeError extends Error {
  constructor(status, code, message) { super(message); this.name = 'StripeError'; this.status = status; this.stripeCode = code }
}
const missing = (e) => e instanceof StripeError && e.stripeCode === 'resource_missing'

function encode(value, name, out) {
  if (value === undefined || value === null) return out
  if (typeof value === 'object') for (const [k, v] of Object.entries(value)) encode(v, name ? `${name}[${k}]` : k, out)
  else out.append(name, String(value))
  return out
}

export async function stripeApi(method, path, params, { idempotencyKey } = {}) {
  if (!stripeReady()) throw new HttpError(503, 'Payments are not switched on yet.', 'payments_off')
  const { key, base } = stripeConfig()
  const form = encode(params ?? {}, '', new URLSearchParams()).toString()
  const post = method === 'POST'
  let res
  try {
    res = await fetch(`${base}${path}${!post && form ? `?${form}` : ''}`, {
      method,
      body: post ? form : undefined,
      headers: {
        authorization: `Bearer ${key}`, 'stripe-version': API_VERSION,
        ...(post ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    })
  } catch (e) {
    throw new StripeError(0, 'network', `Stripe could not be reached (${e.name}).`)
  }
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new StripeError(res.status, data?.error?.code, data?.error?.message || `Stripe responded ${res.status}.`)
  return data
}

async function listAll(path, params) {
  const all = []
  for (let after, page = 0; page < 10; page++) {
    const r = await stripeApi('GET', path, { ...params, limit: 100, starting_after: after })
    all.push(...r.data)
    if (!r.has_more || !r.data.length) break
    after = r.data.at(-1).id
  }
  return all
}

// ---- what a farm has at Stripe ------------------------------------------------------------------------------------------

/** Every change for one farm queues here (until the transaction ends), so two events cannot overwrite each other. */
const lockFarm = (c, userId) => c.query('select pg_advisory_xact_lock(hashtextextended($1::text, 7301))', [userId])

async function customerOf(c, userId) {
  const { rows: [r] } = await c.query('select customer_id from stripe_customers where user_id = $1 and livemode = $2', [userId, stripeConfig().livemode])
  return r?.customer_id ?? null
}

/** The farm's customer id, made the first time. One that Stripe no longer has is replaced. */
async function ensureCustomer(c, user) {
  const had = await customerOf(c, user.id)
  if (had) {
    try {
      if (!(await stripeApi('GET', `/v1/customers/${had}`)).deleted) return had
    } catch (e) { if (!missing(e)) throw e }
    await c.query('delete from stripe_customers where customer_id = $1', [had])
  }
  const { livemode } = stripeConfig()
  const made = await stripeApi('POST', '/v1/customers', { email: user.email, metadata: { microgreen_user_id: user.id } },
    { idempotencyKey: `customer-${user.id}-${livemode ? 'live' : 'test'}${had ? `-after-${had}` : ''}` })
  await c.query('insert into stripe_customers (user_id, livemode, customer_id) values ($1,$2,$3)', [user.id, livemode, made.id])
  return made.id
}

/** The end of the period this invoice paid for (seconds), 0 if it did not pay for one of these subscriptions. */
function paidEnd(invoice, ids) {
  if (invoice.status !== 'paid' || !(invoice.amount_paid > 0)) return { end: 0, subscription: null }
  let end = 0, subscription = null
  for (const line of invoice.lines?.data ?? []) {
    const sub = line.parent?.subscription_item_details?.subscription ?? invoice.parent?.subscription_details?.subscription
    if (ids.has(sub) && line.period?.end > end) { end = line.period.end; subscription = sub }
  }
  return { end, subscription }
}

/**
 * Make the app agree with Stripe for one farm. It reads what Stripe says NOW, so a late or repeated event cannot put an old
 * state back. Only money really paid creates a subscription row (which ends the free trial), the paid date never moves
 * backwards, and staff and manual grants are left alone. Runs inside the caller's transaction.
 * -> { change: 'updated'|'unchanged'|'unpaid'|'kept_manual'|'staff'|'no_customer', live, incomplete, status?, paid_through?, review: [] }
 */
export async function syncFarm(c, userId) {
  await lockFarm(c, userId)
  const out = { change: 'no_customer', live: false, incomplete: false, review: [] }
  const { rows: [user] } = await c.query('select role from users where id = $1', [userId])
  const customer = user && await customerOf(c, userId)
  if (!customer) return out
  const { priceId, livemode } = stripeConfig()

  let subs
  try {
    subs = await listAll('/v1/subscriptions', { customer, status: 'all' })
  } catch (e) {
    if (!missing(e)) throw e
    return { ...out, change: 'unpaid', review: [`Stripe no longer has the customer ${customer}.`] }
  }
  // Ours: made by this app's Checkout for this farm, or on the app's price.
  subs = subs.filter((s) => s.metadata?.microgreen_user_id === userId || s.items?.data?.some((i) => i.price?.id === priceId))
    .sort((a, b) => b.created - a.created)
  const live = subs.filter((s) => LIVE.has(s.status))
  out.live = live.length > 0
  out.incomplete = subs.some((s) => s.status === 'incomplete')
  if (live.length > 1) out.review.push(`${live.length} live subscriptions for one farm (${live.map((s) => s.id).join(', ')}): the farm may be charged twice.`)
  if (user.role !== 'member') {
    if (out.live) out.review.push('A staff account has a live subscription and is being charged.')
    return { ...out, change: 'staff' }
  }

  const ids = new Set(subs.map((s) => s.id))
  const invoices = ids.size ? (await stripeApi('GET', '/v1/invoices', { customer, status: 'paid', limit: 100 })).data : []
  const paid = new Set()
  let end = 0, paidAt = 0
  for (const inv of invoices) {
    const p = paidEnd(inv, ids)
    if (!p.end) continue
    paid.add(p.subscription)
    end = Math.max(end, p.end)
    paidAt = Math.max(paidAt, inv.status_transitions?.paid_at ?? inv.created ?? 0)
  }
  const sub = live.find((s) => paid.has(s.id)) ?? subs.find((s) => paid.has(s.id))
  if (!sub) return { ...out, change: 'unpaid' }                                          // nothing paid: the trial stands

  const { rows: [{ paid_through: through }] } = await c.query(
    'update stripe_customers set paid_through = greatest(paid_through, to_timestamp($3)) where user_id = $1 and livemode = $2 returning paid_through',
    [userId, livemode, end])
  const status = sub.status === 'past_due' || sub.status === 'unpaid' ? 'past_due'
    : OVER.has(sub.status) || sub.status === 'paused' || sub.cancel_at_period_end || sub.cancel_at ? 'cancelled' : 'active'
  const until = status === 'active' ? new Date(through.getTime() + RENEWAL_LEEWAY_MS) : through
  Object.assign(out, { status, paid_through: through })

  const current = async () => (await c.query('select * from subscriptions where user_id = $1 for update', [userId])).rows[0]
  let row = await current()
  if (!row) {
    const made = await c.query(
      `insert into subscriptions (user_id, plan, status, paid_until, provider, external_ref) values ($1,'paid',$2,$3,'stripe',$4)
       on conflict (user_id) do nothing`, [userId, status, until, sub.id])
    if (made.rowCount) return { ...out, change: 'updated' }
    row = await current()
  }
  if (row.provider !== 'stripe') {
    // Given by hand. Stripe takes over only when it gives more: a longer date than the grant, or a payment made after an
    // admin ended the access. An old payment never undoes what an admin did.
    const openEnded = row.plan === 'paid' && !row.paid_until && row.status === 'active'
    const gives = openEnded ? false
      : row.plan === 'paid' && row.paid_until ? through > row.paid_until
        : paidAt > Math.floor(row.updated_at.getTime() / 1000)
    if (!gives) return { ...out, change: 'kept_manual' }
  } else if (row.plan === 'paid' && row.status === status && row.paid_until?.getTime() === until.getTime() && row.external_ref === sub.id) {
    return { ...out, change: 'unchanged' }
  }
  await c.query("update subscriptions set plan = 'paid', status = $2, paid_until = $3, provider = 'stripe', external_ref = $4 where user_id = $1",
    [userId, status, until, sub.id])
  return { ...out, change: 'updated' }
}

/** Bring unfinished checkout visits up to date. */
async function settleCheckouts(c, userId) {
  const { rows } = await c.query("select id, session_id from stripe_checkouts where user_id = $1 and livemode = $2 and status = 'open'",
    [userId, stripeConfig().livemode])
  for (const a of rows) {
    let s
    try { s = await stripeApi('GET', `/v1/checkout/sessions/${a.session_id}`) } catch (e) { if (!missing(e)) throw e; s = { status: 'expired' } }
    if (s.status !== 'open') await c.query('update stripe_checkouts set status = $2, subscription_id = $3 where id = $1', [a.id, s.status, s.subscription ?? null])
  }
}

/** Read Stripe and put the farm right. Safe to run at any time, as often as liked. */
export const reconcile = (userId) => tx(async (c) => {
  await lockFarm(c, userId)
  await settleCheckouts(c, userId)
  return syncFarm(c, userId)
})

export async function reconcileAll() {
  const { rows } = await pool.query(
    `select c.user_id, u.email from stripe_customers c join users u on u.id = c.user_id where c.livemode = $1 order by u.email`, [stripeConfig().livemode])
  const results = []
  for (const r of rows) {
    try { results.push({ ...r, ...await reconcile(r.user_id) }) } catch (e) { results.push({ ...r, change: 'failed', error: e.message, review: [] }) }
  }
  return results
}

// ---- Checkout, the portal and cancelling --------------------------------------------------------------------------------

const conflict = (message, code) => new HttpError(409, message, code)
const expireSession = async (id) => {
  try { await stripeApi('POST', `/v1/checkout/sessions/${id}/expire`) } catch (e) { if (!(e instanceof StripeError && e.status === 400) && !missing(e)) throw e }   // already finished
}

/** -> the Stripe Checkout address for this farm. A double press, or coming back to try again, gets the same session. */
export async function startCheckout(user) {
  const { priceId, livemode } = stripeConfig()

  // First: is there already something that would charge twice? If not, save the attempt before Stripe is asked for it.
  const first = await tx(async (c) => {
    await lockFarm(c, user.id)
    const customer = await ensureCustomer(c, user)
    const now = await syncFarm(c, user.id)                          // also repairs a payment whose event never arrived
    const open = async () => (await c.query(
      `select *, created_at < now() - interval '23 hours' as stale from stripe_checkouts
        where user_id = $1 and livemode = $2 and status in ('creating','open')`, [user.id, livemode])).rows[0]
    const close = (id, status) => c.query('update stripe_checkouts set status = $2 where id = $1', [id, status])
    let attempt = await open()
    if (now.live) {
      if (attempt?.session_id) { await expireSession(attempt.session_id); await close(attempt.id, 'expired') }
      return { refuse: conflict('You already have a subscription. Use Manage billing to change it.', 'already_subscribed') }
    }
    if (attempt?.status === 'open') {
      const s = await stripeApi('GET', `/v1/checkout/sessions/${attempt.session_id}`)
      if (s.status === 'open' && attempt.price_id === priceId) return { url: s.url ?? attempt.url }
      if (s.status === 'open') await expireSession(s.id)             // the price has changed since
      await close(attempt.id, s.status === 'complete' ? 'complete' : 'expired')
      attempt = null
    }
    if (now.incomplete) return { refuse: conflict('A payment is still being processed. Try again shortly.', 'payment_pending') }
    if (attempt && (attempt.stale || attempt.price_id !== priceId)) { await close(attempt.id, 'failed'); attempt = null }
    attempt ??= (await c.query('insert into stripe_checkouts (user_id, livemode, price_id) values ($1,$2,$3) returning id', [user.id, livemode, priceId])).rows[0]
    return { attempt: attempt.id, customer }
  })
  if (first.refuse) throw first.refuse
  if (first.url) return first.url

  const made = await tx(async (c) => {
    await lockFarm(c, user.id)
    const { rows: [a] } = await c.query('select * from stripe_checkouts where id = $1', [first.attempt])
    if (a?.status === 'open') return { url: a.url }                   // the other press of the button got there first
    if (a?.status !== 'creating') return { error: conflict('Please try that again.', 'retry') }
    try {
      const s = await stripeApi('POST', '/v1/checkout/sessions', {
        mode: 'subscription',
        customer: first.customer,
        client_reference_id: user.id,
        metadata: { microgreen_user_id: user.id },
        subscription_data: { metadata: { microgreen_user_id: user.id } },
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${config.appOrigin}/setup/billing?checkout=success`,
        cancel_url: `${config.appOrigin}/setup/billing?checkout=cancelled`,
      }, { idempotencyKey: `checkout-${a.id}` })
      await c.query("update stripe_checkouts set status = 'open', session_id = $2, url = $3 where id = $1", [a.id, s.id, s.url])
      return { url: s.url }
    } catch (e) {
      // Refused outright: this attempt is finished (Stripe would replay the refusal). Anything else: try the same one again.
      if (!(e instanceof StripeError && e.status >= 400 && e.status < 500 && ![409, 429].includes(e.status))) throw e
      await c.query("update stripe_checkouts set status = 'failed' where id = $1", [a.id])
      return { error: e }
    }
  })
  if (made.error) throw made.error
  return made.url
}

export async function portalUrl(userId) {
  const customer = await customerOf(pool, userId)
  if (!customer) throw conflict('There is no billing account yet. Subscribe first.', 'no_billing_account')
  const { portalConfig } = stripeConfig()
  const s = await stripeApi('POST', '/v1/billing_portal/sessions', {
    customer, return_url: `${config.appOrigin}/setup/billing?portal=return`, configuration: portalConfig || undefined,
  })
  return s.url
}

/** Stop charging this farm at once (the account is being deleted). Nothing to do without Stripe; throws if Stripe refuses. */
export async function cancelSubscriptionFor(userId) {
  if (!stripeReady()) return
  await tx(async (c) => {
    await lockFarm(c, userId)
    const customer = await customerOf(c, userId)
    if (!customer) return
    try {
      // an open checkout page could still be paid after the account has gone
      for (const s of await listAll('/v1/checkout/sessions', { customer, status: 'open' })) await stripeApi('POST', `/v1/checkout/sessions/${s.id}/expire`)
      for (const s of await listAll('/v1/subscriptions', { customer, status: 'all' })) {
        if (!OVER.has(s.status)) await stripeApi('DELETE', `/v1/subscriptions/${s.id}`)
      }
    } catch (e) { if (!missing(e)) throw e }
    await c.query("update stripe_checkouts set status = 'expired' where user_id = $1 and status in ('creating','open')", [userId])
  })
}

// ---- events -------------------------------------------------------------------------------------------------------------

/** Stripe-Signature: t=<seconds>,v1=<HMAC-SHA256 of "t.body">. Old timestamps are refused, so a copy cannot be replayed. */
export function verifySignature(raw, header, secret, toleranceSec = 300) {
  if (!Buffer.isBuffer(raw) || !header || !secret) return false
  let t = ''
  const given = []
  for (const part of header.split(',')) {
    const [k, v = ''] = part.trim().split('=')
    if (k === 't') t = v
    else if (k === 'v1') given.push(v)
  }
  if (!/^\d+$/.test(t) || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false
  const want = createHmac('sha256', secret).update(`${t}.`).update(raw).digest()
  return given.some((s) => /^[0-9a-f]{64}$/i.test(s) && timingSafeEqual(Buffer.from(s, 'hex'), want))
}

const idOf = (v) => (typeof v === 'string' ? v : v?.id ?? null)
const amount = (pence) => `£${((pence ?? 0) / 100).toFixed(2)}`

async function farmOfCustomer(c, customer) {
  if (!customer) return null
  const { rows: [r] } = await c.query('select user_id from stripe_customers where customer_id = $1 and livemode = $2', [customer, stripeConfig().livemode])
  return r?.user_id ?? null
}

/** A refund or dispute: noted for a person to look at. Access is not changed by itself. */
async function moneyBack(c, event) {
  const o = event.data.object
  const charge = event.type === 'charge.refunded' ? o : await stripeApi('GET', `/v1/charges/${idOf(o.charge)}`)
  const intent = idOf(charge.payment_intent)
  const invoice = intent
    ? (await stripeApi('GET', '/v1/invoice_payments', { payment: { type: 'payment_intent', payment_intent: intent }, limit: 1 })).data[0]?.invoice
    : null
  const what = event.type === 'charge.refunded' ? `Refunded ${amount(o.amount_refunded)}`
    : event.type === 'charge.dispute.created' ? `Dispute opened for ${amount(o.amount)}`
      : `Dispute closed (${o.status}) for ${amount(o.amount)}`
  return {
    userId: await farmOfCustomer(c, idOf(charge.customer)),
    review: true,
    note: `${what}, charge ${charge.id}${invoice ? `, invoice ${idOf(invoice)}` : ''}. Access not changed.`,
  }
}

async function subscriptionNews(c, event) {
  const o = event.data.object
  const userId = await farmOfCustomer(c, idOf(o.customer))
  if (!userId) {
    // a deleted account, or something made by hand in Stripe: only money arriving needs a person
    return { userId: null, review: event.type === 'invoice.paid', note: `No farm has the Stripe customer ${idOf(o.customer)}.` }
  }
  await lockFarm(c, userId)
  const review = []
  if (event.type.startsWith('checkout.session.')) {
    const status = event.type === 'checkout.session.expired' ? 'expired' : 'complete'
    await c.query('update stripe_checkouts set status = $3, subscription_id = $4 where session_id = $1 and user_id = $2',
      [o.id, userId, status, idOf(o.subscription)])
    if (status === 'expired') return { userId, review: false, note: 'Checkout expired.' }
    if (o.client_reference_id && o.client_reference_id !== userId) review.push('The checkout names a different farm from its customer.')
  }
  const r = await syncFarm(c, userId)
  review.push(...r.review)
  return { userId, review: review.length > 0, note: [`${r.change}${r.status ? `: ${r.status}` : ''}`, ...review].join('. ') }
}

/** Act on one verified event, once. All of it in one transaction: if anything fails, nothing is kept and Stripe sends it again. */
export async function handleEvent(event) {
  if (!WEBHOOK_EVENTS.includes(event.type)) return { ignored: true }
  return tx(async (c) => {
    const first = await c.query(
      `insert into stripe_events (event_id, type, livemode, object_id, created_at) values ($1,$2,$3,$4,to_timestamp($5))
       on conflict (event_id) do nothing`, [event.id, event.type, event.livemode, event.data.object.id ?? null, event.created ?? null])
    if (!first.rowCount) return { duplicate: true }
    const r = /^charge\./.test(event.type) ? await moneyBack(c, event) : await subscriptionNews(c, event)
    await c.query('update stripe_events set user_id = $2, needs_review = $3, note = $4 where event_id = $1',
      [event.id, r.userId, r.review, r.note])
    return { handled: true }
  })
}

// ---- command line -------------------------------------------------------------------------------------------------------

async function command([cmd, arg, extra]) {
  if (cmd === 'reconcile' && arg) {
    if (!stripeReady()) throw new Error('Set STRIPE_SECRET_KEY in .env first.')
    let results
    if (arg === '--all') results = await reconcileAll()
    else {
      const { rows: [u] } = await pool.query('select id, email from users where id::text = $1 or lower(email) = lower($1)', [arg])
      if (!u) throw new Error(`No user ${arg}.`)
      results = [{ user_id: u.id, email: u.email, ...await reconcile(u.id) }]
    }
    for (const r of results) {
      console.log(`${r.email}: ${r.change}${r.status ? `, ${r.status}` : ''}${r.paid_through ? `, paid to ${r.paid_through.toISOString().slice(0, 10)}` : ''}${r.error ? ` (${r.error})` : ''}`)
      for (const line of r.review) console.log(`  REVIEW: ${line}`)
    }
    console.log(`${results.length} checked, ${results.filter((r) => r.change === 'updated').length} changed.`)
    if (results.some((r) => r.change === 'failed')) process.exitCode = 1
  } else if (cmd === 'review') {
    if (arg === '--done') {
      const { rowCount } = await pool.query('update stripe_events set reviewed_at = now() where event_id = $1', [extra])
      console.log(rowCount ? `${extra} marked as looked at.` : `No event ${extra}.`)
      return
    }
    const { rows } = await pool.query(
      `select e.event_id, e.type, e.received_at, e.note, u.email from stripe_events e left join users u on u.id = e.user_id
        where e.needs_review and e.reviewed_at is null order by e.received_at`)
    for (const r of rows) console.log(`${r.received_at.toISOString().slice(0, 10)}  ${r.event_id}  ${r.type}  ${r.email ?? '(no farm)'}\n  ${r.note}`)
    const { rows: stuck } = await pool.query(
      `select u.email, c.status, c.created_at from stripe_checkouts c join users u on u.id = c.user_id
        where c.status in ('creating','open') and c.created_at < now() - interval '1 day' order by c.created_at`)
    for (const r of stuck) console.log(`Checkout still ${r.status} since ${r.created_at.toISOString().slice(0, 10)}: ${r.email}`)
    console.log(`${rows.length} to look at, ${stuck.length} old checkouts.`)
  } else {
    throw new Error('Commands: reconcile <email|user id|--all> | review [--done <event id>]')
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  command(process.argv.slice(2)).then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1) })
}
