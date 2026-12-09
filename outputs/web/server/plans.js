// What each plan is, for the pricing screen. Prices are deliberately null: set your own here when you decide them (the
// front end shows "price not set" for null). Nothing here charges anyone; payment is not wired up yet (see billing.js).
export const PLANS = {
  free: {
    name: 'Free', access: false, price: null, interval: null,
    description: 'Create an account and your farm profile. No access to the app.',
  },
  paid: {
    name: 'Paid', access: true, price: null, interval: 'month',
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
