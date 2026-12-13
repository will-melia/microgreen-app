// What each plan is, for the pricing screen. The price and the trial's limits come from shared/app.js. Nothing here charges
// anyone: the amount Stripe takes is the price in STRIPE_PRICE_ID (scripts/stripe_setup.js makes it from the same number).
import { PRICE_GBP_MONTH, TRIAL } from '../shared/app.js'

export const PLANS = {
  trial: {
    name: 'Free trial', access: true, price: 0, currency: 'GBP', interval: null,
    description: `The whole app until you have sown ${TRIAL.trays} trays or made ${TRIAL.orders} live orders. No time limit and no card.`,
  },
  free: {
    name: 'Ended', access: false, price: null, currency: 'GBP', interval: null,
    description: 'A subscription that has ended. You can still sign in, subscribe again and download your data.',
  },
  paid: {
    name: 'Paid', access: true, price: PRICE_GBP_MONTH, currency: 'GBP', interval: 'month',
    description: 'Full access to the app: growing, costs, customers, orders, profit, forecast and reminders.',
  },
}

// Token packs for the AI agent (bought separately from the plan). `tokens` is the size of the pack; `price` is yours to set.
// A token is this app's own credit unit. How many an agent request costs is decided when the agent is built.
export const TOKEN_PACKS = [
  { id: 'small', tokens: 100000, price: null },
  { id: 'medium', tokens: 500000, price: null },
  { id: 'large', tokens: 2000000, price: null },
]
