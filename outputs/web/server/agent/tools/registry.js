import { checkSchema } from './schema.js'
import { asksFirst } from './confirm.js'
import existing from './defs/existing.js'
import history from './defs/history.js'
import today from './defs/today.js'
import forecast from './defs/forecast.js'
import sowing from './defs/sowing.js'
import seed from './defs/seed.js'
import crops from './defs/crops.js'
import products from './defs/products.js'
import cropPrices from './defs/crop-prices.js'
import customers from './defs/customers.js'
import standing from './defs/standing.js'
import orders from './defs/orders.js'
import shops from './defs/shops.js'
import packing from './defs/packing.js'
import payments from './defs/payments.js'
import holidays from './defs/holidays.js'
import movedDays from './defs/moved-days.js'
import money from './defs/money.js'
import costs from './defs/costs.js'
import trials from './defs/trials.js'
import setup from './defs/setup.js'

const about = {
  today: 'Daily work, reminders, forecasts and harvest plans',
  sowing: 'Sow trays, harvest, record losses and see growing history',
  seed: 'Seed bags, purchases and weights',
  crops: 'Crops, mixes, growing guides and pack weights',
  products: 'Product recipes, packaging, costs and prices',
  crop_prices: 'Standard and customer-specific crop prices',
  customers: 'Customers and prospects, contact details and status',
  standing: 'Recurring orders and their delivery days',
  orders: 'Find, make, change, deliver and cancel orders',
  shops: 'Sale-or-return shops and stock visits',
  packing: 'Packing lists, ticks and driving order',
  payments: 'Invoices, amounts owed and payments',
  holidays: 'Farm and customer holidays and affected orders',
  moved_days: 'Move sowing, harvest or deliveries',
  money: 'Sales, profit and comparisons',
  costs: 'Purchases, recipes, equipment and running costs',
  trials: 'Growing trials, trays and results',
  setup: 'Farm details, staff and working settings',
  history: 'See and undo assistant changes',
  memory: 'What the assistant remembers about the farm',
}

export function validateRegistry(specs) {
  const names = new Set()
  for (const spec of specs) {
    if (!/^[a-z][a-z\d_]*$/.test(spec.name) || names.has(spec.name)) throw new Error(`Invalid or duplicate tool name: ${spec.name}`)
    names.add(spec.name)
    if (!Object.hasOwn(about, spec.group) || !['read', 'write'].includes(spec.kind) || !spec.summary?.trim()) throw new Error(`Missing tool details: ${spec.name}`)
    if (spec.keywords?.length < 4 || !Array.isArray(spec.keywords) || spec.keywords.some((word) => typeof word !== 'string' || !word.trim())) throw new Error(`Missing tool keywords: ${spec.name}`)
    if (!Array.isArray(spec.covers) || spec.covers.some((cover) => !/^(GET|POST|PUT|PATCH|DELETE) \/api\//.test(cover))) throw new Error(`Bad route covers: ${spec.name}`)
    if (spec.args?.type !== 'object' || !checkSchema(spec.args) || (!spec.run && !spec.call)) throw new Error(`Invalid argument schema or implementation: ${spec.name}`)
    if (spec.kind === 'write' && typeof spec.reply !== 'function') throw new Error(`Write tool needs a reply: ${spec.name}`)
    if (asksFirst(spec.name) !== Boolean(spec.ask_first)) throw new Error(`Wrong confirmation policy: ${spec.name}`)
  }
  return specs
}

export const all = validateRegistry([...existing, ...history, ...today, ...forecast, ...sowing, ...seed, ...crops, ...products, ...cropPrices, ...customers, ...standing, ...orders, ...shops, ...packing, ...payments, ...holidays, ...movedDays, ...money, ...costs, ...trials, ...setup])
export const byName = new Map(all.map((spec) => [spec.name, spec]))
export const groups = Object.entries(about).map(([group, label]) => ({
  group, count: all.filter((spec) => spec.group === group).length, about: label,
}))
