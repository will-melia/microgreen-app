// Makes what the app needs in YOUR Stripe account and prints the lines to put in .env. Safe to run again.
//   npm run stripe:setup                                             product, £19 a month price, customer portal (test mode)
//   npm run stripe:setup -- --webhook=https://your.domain/api/stripe/webhook      also the webhook endpoint
//   npm run stripe:setup -- --live                                   the same with a live key
import 'dotenv/config'
import { config } from '../server/config.js'
import { pool } from '../server/db.js'
import { API_VERSION, WEBHOOK_EVENTS, stripeApi, stripeConfig } from '../server/stripe.js'
import { APP_NAME, PRICE_GBP_MONTH } from '../shared/app.js'

const LOOKUP = 'microgreen_monthly_gbp'
const TAG = { app: 'microgreen_app' }
const args = process.argv.slice(2)
const webhook = args.find((a) => a.startsWith('--webhook='))?.slice('--webhook='.length)

async function price() {
  const amount = PRICE_GBP_MONTH * 100
  const [had] = (await stripeApi('GET', '/v1/prices', { lookup_keys: [LOOKUP], active: true })).data
  if (had && had.unit_amount === amount && had.currency === 'gbp' && had.recurring?.interval === 'month') return { id: had.id, made: false }
  const product = had?.product ?? (await stripeApi('POST', '/v1/products', { name: APP_NAME, description: `${APP_NAME} subscription`, metadata: TAG })).id
  const p = await stripeApi('POST', '/v1/prices', {
    product, currency: 'gbp', unit_amount: amount, recurring: { interval: 'month' }, lookup_key: LOOKUP, transfer_lookup_key: true, nickname: `${APP_NAME} monthly`,
  })
  return { id: p.id, made: true }
}

async function portal() {
  const origin = config.appUrl
  const settings = {
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'name', 'address'] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end' },
      subscription_update: { enabled: false },
    },
    business_profile: origin.startsWith('https://') ? { privacy_policy_url: `${origin}/legal/privacy`, terms_of_service_url: `${origin}/legal/terms` } : undefined,
    default_return_url: `${origin}/setup/billing`,
    metadata: TAG,
  }
  const had = (await stripeApi('GET', '/v1/billing_portal/configurations', { active: true, limit: 100 })).data.find((c) => c.metadata?.app === TAG.app)
  const c = await stripeApi('POST', had ? `/v1/billing_portal/configurations/${had.id}` : '/v1/billing_portal/configurations', settings)
  return { id: c.id, made: !had }
}

async function endpoint(url) {
  const had = (await stripeApi('GET', '/v1/webhook_endpoints', { limit: 100 })).data.find((w) => w.url === url)
  if (had && !args.includes('--new-webhook')) {
    await stripeApi('POST', `/v1/webhook_endpoints/${had.id}`, { enabled_events: WEBHOOK_EVENTS })
    return { id: had.id, secret: null }
  }
  // Stripe only shows a signing secret when the endpoint is made: to print one again, make the endpoint again.
  if (had) await stripeApi('DELETE', `/v1/webhook_endpoints/${had.id}`)
  const w = await stripeApi('POST', '/v1/webhook_endpoints', { url, api_version: API_VERSION, enabled_events: WEBHOOK_EVENTS, description: `${APP_NAME} billing` })
  return { id: w.id, secret: w.secret }
}

async function main() {
  const { key, livemode } = stripeConfig()
  if (!key) throw new Error('Put your Stripe TEST secret key in .env first:  STRIPE_SECRET_KEY=sk_test_...')
  if (!/^(sk|rk)_(test|live)_/.test(key)) throw new Error('STRIPE_SECRET_KEY should start with sk_test_ (or rk_test_).')
  if (livemode && !args.includes('--live')) throw new Error('That is a LIVE key. Run with --live if you really mean to set up the live account.')
  if (webhook && !webhook.startsWith('https://')) throw new Error('Stripe can only send events to an https address.')

  console.log(`Stripe ${livemode ? 'LIVE' : 'test'} mode.`)
  const p = await price()
  console.log(`${p.made ? 'Made' : 'Found'} the price: £${PRICE_GBP_MONTH} a month (${p.id}).`)
  const c = await portal()
  console.log(`${c.made ? 'Made' : 'Updated'} the customer portal (${c.id}).`)
  const w = webhook ? await endpoint(webhook) : null
  if (w) console.log(w.secret ? `Made the webhook endpoint (${w.id}).` : `The webhook endpoint is already there (${w.id}). Its secret is in Stripe: Workbench, Webhooks.`)

  console.log(`\nAdd these to .env and restart the server:\n`)
  console.log(`STRIPE_PRICE_ID=${p.id}`)
  console.log(`STRIPE_PORTAL_CONFIG_ID=${c.id}`)
  if (w?.secret) console.log(`STRIPE_WEBHOOK_SECRET=${w.secret}`)
  else if (!w) console.log('\nStill needed on a hosted copy: STRIPE_WEBHOOK_SECRET (run again with --webhook=https://your.domain/api/stripe/webhook). See STRIPE.md.')
}

main().then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1) })
