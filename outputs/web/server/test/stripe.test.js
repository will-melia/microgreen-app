// Subscriptions against a pretend Stripe on this machine: nothing here reaches the real one (server/stripe.js refuses to
// in tests unless STRIPE_API_URL points somewhere else).
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
// helpers first: it points the app at the test database before anything else loads db.js
import { call, mkUser, pool, setup, teardown, url } from './helpers.js'
import { activatePaid, setFree } from '../billing.js'
import { API_VERSION, WEBHOOK_EVENTS, cancelSubscriptionFor } from '../stripe.js'
import { signAccessToken } from '../auth/tokens.js'

const SECRET = 'whsec_test_secret'
const PRICE = 'price_month'
const web = fileURLToPath(new URL('../..', import.meta.url))
const run = `${Date.now()}${Math.floor(Math.random() * 1e4)}`
let n = 0
const id = (kind) => `${kind}_${run}_${++n}`
const now = () => Math.floor(Date.now() / 1000)
const DAY = 86400

// ---- the pretend Stripe ---------------------------------------------------------------------------------------------

const fake = {
  customers: new Map(), sessions: new Map(), subs: new Map(), invoices: [], charges: new Map(), payments: [],
  products: [], prices: [], portals: [], hooks: [], log: [], keys: new Map(), fail: [],
}

function nest(form) {
  const out = {}
  for (const [name, value] of form) {
    const path = name.split(/[[\]]+/).filter(Boolean)
    let at = out
    for (const k of path.slice(0, -1)) at = at[k] ??= {}
    at[path.at(-1)] = value
  }
  return out
}
const list = (data) => ({ object: 'list', data, has_more: false })
const none = (what) => [404, { error: { code: 'resource_missing', message: `No such ${what}` } }]

function answer(method, path, q) {
  let m
  if (method === 'POST' && path === '/v1/customers') {
    const c = { id: id('cus'), email: q.email, metadata: q.metadata }
    fake.customers.set(c.id, c)
    return [200, c]
  }
  if ((m = /^\/v1\/customers\/(\w+)$/.exec(path))) return fake.customers.has(m[1]) ? [200, fake.customers.get(m[1])] : none('customer')
  if (method === 'POST' && path === '/v1/checkout/sessions') {
    const sid = id('cs')
    const s = { id: sid, status: 'open', customer: q.customer, client_reference_id: q.client_reference_id, url: `https://checkout.stripe.test/${sid}`, subscription: null, params: q }
    fake.sessions.set(sid, s)
    return [200, s]
  }
  if (method === 'GET' && path === '/v1/checkout/sessions') return [200, list([...fake.sessions.values()].filter((s) => s.customer === q.customer && s.status === q.status))]
  if ((m = /^\/v1\/checkout\/sessions\/(\w+)\/expire$/.exec(path))) {
    const s = fake.sessions.get(m[1])
    if (s.status !== 'open') return [400, { error: { message: 'Only open sessions can be expired.' } }]
    s.status = 'expired'
    return [200, s]
  }
  if ((m = /^\/v1\/checkout\/sessions\/(\w+)$/.exec(path))) return fake.sessions.has(m[1]) ? [200, fake.sessions.get(m[1])] : none('session')
  if (method === 'GET' && path === '/v1/subscriptions') return [200, list([...fake.subs.values()].filter((s) => s.customer === q.customer))]
  if (method === 'DELETE' && (m = /^\/v1\/subscriptions\/(\w+)$/.exec(path))) {
    fake.subs.get(m[1]).status = 'canceled'
    return [200, fake.subs.get(m[1])]
  }
  if (path === '/v1/invoices') return [200, list(fake.invoices.filter((i) => i.customer === q.customer && i.status === q.status).reverse())]
  if ((m = /^\/v1\/charges\/(\w+)$/.exec(path))) return fake.charges.has(m[1]) ? [200, fake.charges.get(m[1])] : none('charge')
  if (path === '/v1/invoice_payments') return [200, list(fake.payments.filter((p) => p.payment.payment_intent === q.payment.payment_intent))]
  if (method === 'POST' && path === '/v1/billing_portal/sessions') return [200, { id: id('bps'), url: `https://billing.stripe.test/${q.customer}` }]
  if (path === '/v1/products') { const p = { id: id('prod'), ...q }; fake.products.push(p); return [200, p] }
  if (path === '/v1/prices') {
    if (method === 'GET') return [200, list(fake.prices.filter((p) => p.lookup_key === q.lookup_keys[0]))]
    const p = { id: id('price'), ...q, unit_amount: Number(q.unit_amount) }
    fake.prices.push(p)
    return [200, p]
  }
  for (const [at, store, kind] of [['/v1/billing_portal/configurations', fake.portals, 'bpc'], ['/v1/webhook_endpoints', fake.hooks, 'we']]) {
    if (path === at && method === 'GET') return [200, list(store)]
    if (path === at) { const x = { id: id(kind), ...q, ...(kind === 'we' ? { secret: 'whsec_made' } : {}) }; store.push(x); return [200, x] }
    if (path.startsWith(`${at}/`)) return [200, Object.assign(store.find((x) => path.endsWith(x.id)), q)]
  }
  return [404, { error: { message: `The fake has no ${method} ${path}` } }]
}

const stripe = createServer((req, res) => {
  let body = ''
  req.on('data', (d) => { body += d })
  req.on('end', () => {
    const at = new URL(req.url, 'http://fake')
    const q = nest(req.method === 'POST' ? new URLSearchParams(body) : at.searchParams)
    const key = req.headers['idempotency-key']
    fake.log.push({ method: req.method, path: at.pathname, q, key, headers: req.headers })
    const send = ([status, data]) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)) }
    const i = fake.fail.findIndex((f) => f.method === req.method && at.pathname.startsWith(f.path))
    if (i >= 0) { const [f] = fake.fail.splice(i, 1); return send([f.status, { error: { code: f.code, message: f.message ?? 'Pretend failure' } }]) }
    if (key && fake.keys.has(key)) {
      const had = fake.keys.get(key)
      return send(had.body === body ? had.answer : [400, { error: { code: 'idempotency_key_in_use', message: 'Different parameters.' } }])
    }
    const out = answer(req.method, at.pathname, q)
    if (key) fake.keys.set(key, { body, answer: out })
    send(out)
  })
})

/** What Stripe does when someone pays on the Checkout page. */
function pay(address, { end = now() + 30 * DAY, price = PRICE, paid = 1900 } = {}) {
  const session = fake.sessions.get(address.split('/').pop())
  const sub = {
    id: id('sub'), customer: session.customer, status: 'active', created: now(), cancel_at_period_end: false, cancel_at: null,
    metadata: session.params.subscription_data.metadata, items: { data: [{ price: { id: price } }] },
  }
  fake.subs.set(sub.id, sub)
  Object.assign(session, { status: 'complete', subscription: sub.id })
  return { session, sub, invoice: invoice(sub, { end, paid }) }
}

function invoice(sub, { end, paid = 1900, paidAt = now() }) {
  const inv = {
    id: id('in'), object: 'invoice', customer: sub.customer, status: 'paid', amount_paid: paid, created: paidAt, status_transitions: { paid_at: paidAt },
    parent: { type: 'subscription_details', subscription_details: { subscription: sub.id } },
    lines: { data: [{ period: { start: end - 30 * DAY, end }, parent: { type: 'subscription_item_details', subscription_item_details: { subscription: sub.id } } }] },
  }
  fake.invoices.push(inv)
  return inv
}

// ---- helpers ----------------------------------------------------------------------------------------------------------

const sign = (body, secret = SECRET, t = now()) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`

async function send(type, object, { eventId = id('evt'), livemode = false, header, secret, t } = {}) {
  const body = JSON.stringify({ id: eventId, object: 'event', api_version: API_VERSION, type, livemode, created: now(), data: { object } }, null, 2)
  const r = await fetch(`${url()}/api/stripe/webhook`, {
    method: 'POST', body, headers: { 'content-type': 'application/json', ...(header === null ? {} : { 'stripe-signature': header ?? sign(body, secret, t) }) },
  })
  return { status: r.status, eventId, ...await r.json() }
}

async function newFarm(name) {
  const u = await mkUser(name, { plan: 'trial' })
  await call(u, 'POST', '/api/legal/acceptance', { accept: true })
  return u
}
const billing = (u, q = '') => call(u, 'GET', `/api/billing${q}`)
const checkout = (u) => call(u, 'POST', '/api/billing/checkout', {})
const row = async (u) => (await pool.query('select * from subscriptions where user_id = $1', [u.id])).rows[0]
const customerId = async (u) => (await pool.query('select customer_id from stripe_customers where user_id = $1', [u.id])).rows[0]?.customer_id
const eventRow = async (eventId) => (await pool.query('select * from stripe_events where event_id = $1', [eventId])).rows[0]
const appStatus = async (u) => (await call(u, 'GET', '/api/settings')).status
const iso = (s) => new Date(s * 1000).toISOString()

/** A new farm that has paid, with the event delivered. */
async function subscriber(name, options) {
  const farm = await newFarm(name)
  const r = await checkout(farm)
  assert.equal(r.status, 200, r.error)
  const paid = pay(r.url, options)
  assert.equal((await send('invoice.paid', paid.invoice)).status, 200)
  return { farm, ...paid }
}

before(async () => {
  await new Promise((r) => stripe.listen(0, '127.0.0.1', r))
  Object.assign(process.env, {
    STRIPE_API_URL: `http://127.0.0.1:${stripe.address().port}`, STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_PRICE_ID: PRICE,
    STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_PORTAL_CONFIG_ID: 'bpc_test', STRIPE_CHECKOUT: '',
  })
  await setup()
})
after(async () => {
  await pool.query('delete from stripe_events where event_id like $1', [`evt_${run}%`])
  stripe.close()
  await teardown()
})

// ---- checkout -----------------------------------------------------------------------------------------------------------

test('checkout needs sign-in, the terms and Stripe to be set up', async () => {
  assert.equal((await call(null, 'POST', '/api/billing/checkout', {})).status, 401)
  assert.equal((await call(null, 'POST', '/api/billing/portal', {})).status, 401)
  const u = await mkUser('noterms', { plan: 'trial' })
  const refused = await checkout(u)
  assert.equal(refused.status, 409); assert.equal(refused.code, 'terms_required')
  assert.equal(await customerId(u), undefined)

  await call(u, 'POST', '/api/legal/acceptance', { accept: true })
  process.env.STRIPE_CHECKOUT = 'off'
  assert.equal((await checkout(u)).code, 'payments_off')
  assert.equal((await billing(u)).checkout_available, false)
  process.env.STRIPE_CHECKOUT = ''
  process.env.STRIPE_PRICE_ID = ''
  assert.equal((await checkout(u)).status, 503)
  process.env.STRIPE_PRICE_ID = PRICE
  assert.equal((await billing(u)).checkout_available, true)
})

test('a pending or abandoned checkout leaves the trial as it was, and is reused', async () => {
  const u = await newFarm('pending')
  const before = await billing(u)
  assert.equal(before.plan, 'trial'); assert.equal(before.access, true); assert.equal(before.price_gbp, 19)
  assert.equal(before.can_manage, false); assert.equal(before.tokens, 0); assert.ok(before.usage.trays.limit > 0)

  const [a, b] = await Promise.all([checkout(u), checkout(u)])                     // a double press
  assert.equal(a.status, 200, a.error); assert.equal(b.status, 200, b.error); assert.equal(a.url, b.url)
  assert.equal((await checkout(u)).url, a.url)                                     // and coming back later
  const customer = await customerId(u)
  const sessions = [...fake.sessions.values()].filter((s) => s.customer === customer)
  assert.equal(sessions.length, 1)
  assert.equal([...fake.customers.values()].filter((c) => c.metadata.microgreen_user_id === u.id).length, 1)

  const sent = fake.log.find((l) => l.path === '/v1/checkout/sessions' && l.q.customer === customer)
  assert.equal(sent.headers['stripe-version'], API_VERSION)
  assert.equal(sent.headers.authorization, 'Bearer sk_test_fake')
  assert.match(sent.key, /^checkout-/)
  assert.equal(sent.q.mode, 'subscription'); assert.equal(sent.q.line_items[0].price, PRICE); assert.equal(sent.q.client_reference_id, u.id)
  assert.match(sent.q.success_url, /\/setup\/billing\?checkout=success$/)

  assert.equal(await row(u), undefined)                                            // no money, no subscription row
  const status = await billing(u, '?refresh=1')
  assert.equal(status.plan, 'trial'); assert.equal(status.can_manage, true)

  sessions[0].status = 'expired'
  const next = await checkout(u)
  assert.equal(next.status, 200); assert.notEqual(next.url, a.url)
})

test('a lost or refused reply: the same attempt is retried, a refused one is not', async () => {
  const u = await newFarm('retry')
  const posts = () => fake.log.filter((l) => l.method === 'POST' && l.path === '/v1/checkout/sessions' && l.q.client_reference_id === u.id)
  fake.fail.push({ method: 'POST', path: '/v1/checkout/sessions', status: 500 })
  const r = await checkout(u)
  assert.equal(r.status, 502); assert.equal(r.code, 'stripe_unavailable'); assert.doesNotMatch(r.error, /Pretend/)
  assert.equal((await checkout(u)).status, 200)
  assert.equal(posts().length, 2); assert.equal(posts()[0].key, posts()[1].key)

  const v = await newFarm('refused')
  fake.fail.push({ method: 'POST', path: '/v1/checkout/sessions', status: 400, message: 'No such price' })
  assert.equal((await checkout(v)).status, 502)
  assert.equal((await checkout(v)).status, 200)
  const keys = fake.log.filter((l) => l.path === '/v1/checkout/sessions' && l.q.client_reference_id === v.id).map((l) => l.key)
  assert.equal(keys.length, 2); assert.notEqual(keys[0], keys[1])
})

test('after paying, the page can upgrade itself even if no event arrives', async () => {
  const u = await newFarm('noevent')
  const paid = pay((await checkout(u)).url)
  assert.equal((await billing(u)).plan, 'trial')                                   // an ordinary read never calls Stripe
  const s = await billing(u, '?refresh=1')
  assert.equal(s.plan, 'paid'); assert.equal(s.provider, 'stripe'); assert.equal(s.via, 'subscription')
  const { rows: [a] } = await pool.query('select status, subscription_id from stripe_checkouts where user_id = $1', [u.id])
  assert.equal(a.status, 'complete'); assert.equal(a.subscription_id, paid.sub.id)
})

// ---- events -------------------------------------------------------------------------------------------------------------

test('only a signed event in the right mode is believed', async () => {
  const u = await newFarm('forged')
  const paid = pay((await checkout(u)).url)
  for (const bad of [{ header: null }, { header: 'nonsense' }, { secret: 'whsec_wrong' }, { t: now() - 3600 }, { livemode: true }]) {
    const r = await send('invoice.paid', paid.invoice, bad)
    assert.equal(r.status, 400, JSON.stringify(bad))
    assert.equal(await eventRow(r.eventId), undefined)
  }
  assert.equal(await row(u), undefined)
  // while the signing secret is being changed there are two signatures: one matching is enough
  const body = JSON.stringify({ id: id('evt'), type: 'invoice.paid', livemode: false, data: { object: paid.invoice } })
  const t = now()
  const r = await fetch(`${url()}/api/stripe/webhook`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': `${sign(body, 'whsec_old', t)},v1=${sign(body, SECRET, t).split('v1=')[1]},v0=abc` } })
  assert.equal(r.status, 200)
  assert.equal((await row(u)).plan, 'paid')
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  process.env.STRIPE_WEBHOOK_SECRET = ''
  assert.equal((await send('invoice.paid', paid.invoice)).status, 503)
  process.env.STRIPE_WEBHOOK_SECRET = secret
})

test('invoice.paid gives the paid period, once', async () => {
  const end = now() + 30 * DAY
  const { farm, sub, invoice: inv } = await subscriber('paid', { end })
  let r = await row(farm)
  assert.equal(r.plan, 'paid'); assert.equal(r.status, 'active'); assert.equal(r.provider, 'stripe'); assert.equal(r.external_ref, sub.id)
  assert.equal(r.paid_until.toISOString(), iso(end + DAY))                         // a day's leeway while the next payment is taken
  const s = await billing(farm)
  assert.equal(s.plan, 'paid'); assert.equal(s.paid_until, iso(end)); assert.equal(s.cancelling, false); assert.equal(s.past_due, false)
  assert.equal(s.usage.trays.limit, null)
  assert.equal(await appStatus(farm), 200)

  const eventId = id('evt')
  assert.equal((await send('invoice.paid', inv, { eventId })).handled, true)
  const touched = (await row(farm)).updated_at
  assert.equal((await send('invoice.paid', inv, { eventId })).duplicate, true)
  const both = id('evt')
  const two = await Promise.all([send('invoice.paid', inv, { eventId: both }), send('invoice.paid', inv, { eventId: both })])
  assert.deepEqual(two.map((x) => x.status), [200, 200]); assert.equal(two.filter((x) => x.duplicate).length, 1)
  assert.equal((await row(farm)).updated_at.getTime(), touched.getTime())

  // a renewal, then the OLD invoice's event turning up late: the date does not go back
  const next = invoice(sub, { end: end + 30 * DAY })
  await send('invoice.paid', next)
  await send('invoice.paid', inv)
  await send('customer.subscription.updated', sub)
  assert.equal((await billing(farm)).paid_until, iso(end + 30 * DAY))
  r = await row(farm)
  assert.equal(r.paid_until.toISOString(), iso(end + 31 * DAY))

  assert.equal((await send('customer.created', { id: 'cus_x' })).ignored, true)
  const again = await checkout(farm)
  assert.equal(again.status, 409); assert.equal(again.code, 'already_subscribed')
})

test('nothing paid (a £0 invoice, or another product) starts nothing', async () => {
  const free = await subscriber('zero', { paid: 0 })
  assert.equal(await row(free.farm), undefined)
  const other = await newFarm('otherproduct')
  const paid = pay((await checkout(other)).url, { price: 'price_other' })
  paid.sub.metadata = {}
  await send('invoice.paid', paid.invoice)
  assert.equal(await row(other), undefined)
})

test('if Stripe cannot be read, the event is not kept, so Stripe sends it again', async () => {
  const u = await newFarm('flaky')
  const paid = pay((await checkout(u)).url)
  const eventId = id('evt')
  fake.fail.push({ method: 'GET', path: '/v1/subscriptions', status: 500 })
  assert.equal((await send('invoice.paid', paid.invoice, { eventId })).status, 500)
  assert.equal(await eventRow(eventId), undefined); assert.equal(await row(u), undefined)
  assert.equal((await send('invoice.paid', paid.invoice, { eventId })).status, 200)
  assert.equal((await row(u)).plan, 'paid')
})

test('the moment of renewal does not lock a farm out; a failed renewal has seven days; recovery restores it', async () => {
  const end = now() - 3600
  const { farm, sub, invoice: inv } = await subscriber('renewal', { end })
  assert.equal(await appStatus(farm), 200)                                         // the new payment is still on its way

  sub.status = 'past_due'
  await send('invoice.payment_failed', { ...inv, status: 'open' })
  let r = await row(farm)
  assert.equal(r.status, 'past_due'); assert.equal(r.paid_until.toISOString(), iso(end))
  let s = await billing(farm)
  assert.equal(s.past_due, true); assert.equal(s.via, 'grace'); assert.equal(s.access, true)
  await send('invoice.payment_failed', { ...inv, status: 'open' })                  // Stripe tries again: the seven days do not restart
  assert.equal((await row(farm)).paid_until.toISOString(), iso(end))

  sub.status = 'active'
  await send('invoice.paid', invoice(sub, { end: end + 30 * DAY }))
  s = await billing(farm)
  assert.equal(s.past_due, false); assert.equal(s.via, 'subscription'); assert.equal(s.paid_until, iso(end + 30 * DAY))

  const late = await subscriber('gracegone', { end: now() - 8 * DAY })
  late.sub.status = 'past_due'
  await send('customer.subscription.updated', late.sub)
  assert.equal(await appStatus(late.farm), 402)
  s = await billing(late.farm)
  assert.equal(s.plan, 'free'); assert.equal(s.access, false); assert.equal(s.can_manage, true); assert.equal(s.past_due, true)
  assert.equal((await checkout(late.farm)).code, 'already_subscribed')             // fix the card in the portal, not a second one
  assert.equal((await call(late.farm, 'POST', '/api/billing/portal', {})).status, 200)
})

test('cancelling keeps access to the end; ending it leaves billing, and subscribing again works', async () => {
  const end = now() + 10 * DAY
  const { farm, sub } = await subscriber('cancel', { end })
  sub.cancel_at = end                                                              // how the portal marks it
  await send('customer.subscription.updated', sub)
  let s = await billing(farm)
  assert.equal(s.cancelling, true); assert.equal(s.access, true); assert.equal(s.paid_until, iso(end))
  assert.equal((await row(farm)).paid_until.toISOString(), iso(end))               // no leeway on something that will not renew
  sub.cancel_at = null
  await send('customer.subscription.updated', sub)
  assert.equal((await billing(farm)).cancelling, false)
  sub.cancel_at_period_end = true
  await send('customer.subscription.updated', sub)
  assert.equal((await billing(farm)).cancelling, true)
  sub.status = 'canceled'
  await send('customer.subscription.deleted', sub)
  assert.equal(await appStatus(farm), 200)                                         // paid for: still theirs until the date

  const ended = await subscriber('ended', { end: now() - 60 })
  ended.sub.status = 'canceled'
  await send('customer.subscription.deleted', ended.sub)
  assert.equal(await appStatus(ended.farm), 402)
  assert.equal((await billing(ended.farm)).plan, 'free')                           // not a second trial
  const customer = await customerId(ended.farm)
  const back = await checkout(ended.farm)
  assert.equal(back.status, 200, back.error)
  assert.equal(await customerId(ended.farm), customer)
  const again = pay(back.url)
  await send('checkout.session.completed', again.session)
  assert.equal((await billing(ended.farm)).plan, 'paid')
  assert.equal((await row(ended.farm)).external_ref, again.sub.id)
  await send('customer.subscription.deleted', ended.sub)                           // the old one's news cannot switch back
  assert.equal((await row(ended.farm)).external_ref, again.sub.id)
  assert.equal((await row(ended.farm)).status, 'active')
})

test('one farm\'s checkout cannot unlock another', async () => {
  const a = await newFarm('mine'), b = await newFarm('theirs')
  const paid = pay((await checkout(a)).url)
  await checkout(b)
  const r = await send('checkout.session.completed', { ...paid.session, client_reference_id: b.id })
  assert.equal(r.status, 200)
  assert.equal((await row(a)).plan, 'paid'); assert.equal(await row(b), undefined)
  assert.equal((await eventRow(r.eventId)).needs_review, true)
  const stranger = await send('invoice.paid', { ...paid.invoice, customer: 'cus_nobody' })
  assert.equal(stranger.status, 200); assert.equal((await eventRow(stranger.eventId)).needs_review, true)
})

test('an admin\'s grant or removal is not overwritten by Stripe', async () => {
  const { farm, sub, invoice: inv } = await subscriber('manual')
  await setFree(farm.id, 'refunded by hand')
  assert.equal((await row(farm)).provider, 'manual')
  await send('invoice.paid', inv)                                                  // the same old payment
  await billing(farm, '?refresh=1')
  assert.equal(await appStatus(farm), 402)
  await send('invoice.paid', invoice(sub, { end: now() + 60 * DAY, paidAt: now() + 5 }))          // but new money does count
  assert.equal(await appStatus(farm), 200)

  const gift = await subscriber('gift')
  await activatePaid(gift.farm.id, { note: 'free for life' })
  await send('customer.subscription.updated', gift.sub)
  let r = await row(gift.farm)
  assert.equal(r.provider, 'manual'); assert.equal(r.paid_until, null); assert.equal(r.note, 'free for life')

  const g = await newFarm('granted')
  await activatePaid(g.id, { until: new Date(Date.now() + 90 * DAY * 1000).toISOString() })
  const refused = await checkout(g)
  assert.equal(refused.status, 409); assert.equal(refused.code, 'not_needed')

  // a grant that has run out does not stop them subscribing
  const old = await newFarm('expiredgrant')
  await activatePaid(old.id, { until: new Date(Date.now() - DAY * 1000).toISOString() })
  const paid = pay((await checkout(old)).url)
  await send('invoice.paid', paid.invoice)
  r = await row(old)
  assert.equal(r.provider, 'stripe'); assert.equal(await appStatus(old), 200)
})

test('staff are never charged or altered', async () => {
  const { rows: [o] } = await pool.query("insert into users (email, display_name, role) values ($1,'Boss','owner') returning *", [`boss-${run}@example.test`])
  const boss = { id: o.id, token: await signAccessToken(o) }
  try {
    assert.equal((await checkout(boss)).code, 'not_needed')
    const cus = id('cus')
    await pool.query('insert into stripe_customers (user_id, livemode, customer_id) values ($1,false,$2)', [o.id, cus])
    const sub = { id: id('sub'), customer: cus, status: 'active', created: now(), metadata: { microgreen_user_id: o.id }, items: { data: [{ price: { id: PRICE } }] } }
    fake.subs.set(sub.id, sub)
    const r = await send('invoice.paid', invoice(sub, { end: now() + DAY }))
    assert.equal(r.status, 200); assert.equal(await row(boss), undefined)
    assert.match((await eventRow(r.eventId)).note, /staff/i)
    assert.equal((await billing(boss)).via, 'staff')
  } finally { await pool.query('delete from users where id = $1', [o.id]) }
})

test('refunds and disputes are flagged for a person, and change nothing', async () => {
  const { farm, sub, invoice: inv } = await subscriber('refund')
  const charge = { id: id('ch'), customer: sub.customer, payment_intent: id('pi'), amount_refunded: 1900 }
  fake.charges.set(charge.id, charge)
  fake.payments.push({ invoice: inv.id, payment: { type: 'payment_intent', payment_intent: charge.payment_intent } })
  const before = await row(farm)
  for (const [type, object, words] of [
    ['charge.refunded', charge, /Refunded £19\.00/],
    ['charge.dispute.created', { id: id('dp'), charge: charge.id, amount: 1900, status: 'needs_response' }, /Dispute opened/],
    ['charge.dispute.closed', { id: id('dp'), charge: charge.id, amount: 1900, status: 'lost' }, /Dispute closed \(lost\)/],
  ]) {
    const r = await send(type, object)
    assert.equal(r.status, 200, type)
    const e = await eventRow(r.eventId)
    assert.equal(e.needs_review, true); assert.equal(e.user_id, farm.id); assert.match(e.note, words); assert.ok(e.note.includes(inv.id))
  }
  assert.deepEqual(await row(farm), before)
})

test('every event the endpoint asks for is accepted', async () => {
  const { sub, session } = await subscriber('allevents')
  const charge = { id: id('ch'), customer: sub.customer, payment_intent: null, amount_refunded: 1 }
  fake.charges.set(charge.id, charge)
  for (const type of WEBHOOK_EVENTS) {
    const object = type.startsWith('checkout.') ? session : type === 'charge.refunded' ? charge : type.startsWith('charge.') ? { id: id('dp'), charge: charge.id, amount: 1, status: 'won' }
      : type.startsWith('invoice.') ? { id: id('in'), customer: sub.customer } : sub
    const r = await send(type, object)
    assert.equal(r.status, 200, type); assert.equal(r.handled, true, type)
  }
})

// ---- the portal, cancelling, the commands -------------------------------------------------------------------------------

test('the portal opens for the farm\'s own customer only', async () => {
  const u = await newFarm('portal')
  const none = await call(u, 'POST', '/api/billing/portal', {})
  assert.equal(none.status, 409); assert.equal(none.code, 'no_billing_account')
  const { farm, sub } = await subscriber('portal2')
  const r = await call(farm, 'POST', '/api/billing/portal', { customer: 'cus_someone_else' })
  assert.equal(r.url, `https://billing.stripe.test/${sub.customer}`)
  const sent = fake.log.findLast((l) => l.path === '/v1/billing_portal/sessions')
  assert.equal(sent.q.configuration, 'bpc_test'); assert.match(sent.q.return_url, /\/setup\/billing\?portal=return$/)
})

test('cancelSubscriptionFor stops the charges at once, or says it could not', async () => {
  const nobody = await newFarm('nosub')
  let calls = fake.log.length
  await cancelSubscriptionFor(nobody.id)
  assert.equal(fake.log.length, calls)

  const { farm, sub } = await subscriber('leaving')
  fake.fail.push({ method: 'DELETE', path: '/v1/subscriptions', status: 500 })
  await assert.rejects(cancelSubscriptionFor(farm.id), /Pretend failure/)
  assert.equal(sub.status, 'active')
  await cancelSubscriptionFor(farm.id)
  assert.equal(sub.status, 'canceled')
  await cancelSubscriptionFor(farm.id)                                             // again: nothing left to do

  const half = await newFarm('halfway')
  const { url: address } = await checkout(half)
  await cancelSubscriptionFor(half.id)
  assert.equal(fake.sessions.get(address.split('/').pop()).status, 'expired')

  const key = process.env.STRIPE_SECRET_KEY
  process.env.STRIPE_SECRET_KEY = ''
  calls = fake.log.length
  await cancelSubscriptionFor(farm.id)
  assert.equal(fake.log.length, calls)
  assert.equal((await billing(farm)).checkout_available, false)
  assert.equal((await checkout(half)).code, 'payments_off')
  process.env.STRIPE_SECRET_KEY = key
})

test('deleting an account stops the charges first, and keeps the account if Stripe cannot', async () => {
  const { farm, sub } = await subscriber('closing')
  const { rows: [{ email }] } = await pool.query('select email from users where id = $1', [farm.id])
  const exists = async () => (await pool.query('select 1 from users where id = $1', [farm.id])).rowCount
  fake.fail.push({ method: 'DELETE', path: '/v1/subscriptions', status: 500 })
  const failed = await call(farm, 'DELETE', '/api/auth/me', { confirmEmail: email })
  assert.equal(failed.status, 502)
  assert.equal(await exists(), 1)
  assert.equal(sub.status, 'active')
  assert.equal((await call(farm, 'DELETE', '/api/auth/me', { confirmEmail: email })).status, 200)
  assert.equal(sub.status, 'canceled')
  assert.equal(await exists(), 0)
})

const node = (args, env = {}) => promisify(execFile)(process.execPath, args, { cwd: web, env: { ...process.env, ...env } })

test('reconcile repairs a missed event for one farm or all; review lists what needs a person', async () => {
  const one = await newFarm('missed')
  pay((await checkout(one)).url)
  const out = await node(['server/stripe.js', 'reconcile', one.id])
  assert.match(out.stdout, /updated, active, paid to \d{4}-\d\d-\d\d\n1 checked, 1 changed/)
  assert.equal((await row(one)).plan, 'paid')

  const two = await subscriber('missedcancel')
  two.sub.status = 'canceled'
  const all = await node(['server/stripe.js', 'reconcile', '--all'])
  assert.match(all.stdout, /checked, \d+ changed/); assert.doesNotMatch(all.stdout, /failed/)
  assert.equal((await row(two.farm)).status, 'cancelled')

  const review = await node(['server/stripe.js', 'review'])
  assert.match(review.stdout, /to look at/); assert.match(review.stdout, /Dispute opened/)
  const eventId = /evt_\S+/.exec(review.stdout)[0]
  await node(['server/stripe.js', 'review', '--done', eventId])
  assert.ok((await eventRow(eventId)).reviewed_at)
})

test('the setup command makes the price, portal and webhook once, and refuses a live key by accident', async () => {
  await assert.rejects(node(['scripts/stripe_setup.js'], { STRIPE_SECRET_KEY: 'sk_live_fake' }), /LIVE key/)
  await assert.rejects(node(['scripts/stripe_setup.js'], { STRIPE_SECRET_KEY: 'pk_test_fake' }), /sk_test_/)
  assert.equal(fake.prices.length, 0)
  const first = await node(['scripts/stripe_setup.js', '--webhook=https://farm.example.test/api/stripe/webhook'])
  assert.match(first.stdout, /STRIPE_PRICE_ID=price_/); assert.match(first.stdout, /STRIPE_PORTAL_CONFIG_ID=bpc_/); assert.match(first.stdout, /STRIPE_WEBHOOK_SECRET=whsec_made/)
  assert.doesNotMatch(first.stdout, /sk_test_fake/)
  const second = await node(['scripts/stripe_setup.js'])
  assert.match(second.stdout, /Found the price/); assert.match(second.stdout, /Updated the customer portal/)
  assert.equal(fake.prices.length, 1); assert.equal(fake.products.length, 1); assert.equal(fake.portals.length, 1); assert.equal(fake.hooks.length, 1)
  assert.equal(fake.prices[0].unit_amount, 1900); assert.equal(fake.prices[0].currency, 'gbp'); assert.equal(fake.prices[0].recurring.interval, 'month')
  assert.equal(fake.hooks[0].api_version, API_VERSION)
  assert.deepEqual(Object.values(fake.hooks[0].enabled_events), WEBHOOK_EVENTS)
  assert.equal(fake.portals[0].features.subscription_cancel.mode, 'at_period_end')
})
