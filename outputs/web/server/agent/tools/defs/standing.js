import { moneyIn } from '../../picture.js'
import { inverse } from '../actions.js'
import { bool, choice, date, list, name, number, object, text } from '../schema.js'
import { created, crudTools, references, request, simple, write } from './helpers.js'
import { qty } from './orders.js'

const group = 'standing'
export const weekday = { type: 'integer', minimum: 1, maximum: 7, description: 'Monday is 1 and Sunday is 7.' }
const cycle = choice('every', 'week1', 'week2')
const baseFields = { customer: name, weekday, cycle, valid_from: date, valid_to: date }
const standingLine = object({ product: name, qty: { ...qty, minimum: 1 } }, ['product', 'qty'])
const lines = list(standingLine, { minItems: 1 })
const map = (a, ctx) => references(a, ctx, { customer: 'customer', crop: 'crop', product: 'product' })
const standing = async ({ lines = [], ...a }, ctx) => ({ ...await map(a, ctx), lines: await Promise.all(lines.map((line) => map(line, ctx))) })

// "They buy 11 a week" is enough to start: with no day named, keep the customer's usual one, else take the farm's next delivery day.
const isoDay = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() || 7
async function defaultDay(customerId, ctx) {
  const { items } = await ctx.get('/api/rota', { customer_id: customerId })
  const current = items.find((r) => !r.valid_to || r.valid_to >= ctx.today)
  if (current) return current.weekday
  const { settings } = await ctx.get('/api/settings')
  const days = [...settings.delivery_days ?? []].sort((a, b) => a - b)
  if (!days.length) throw new Error('No delivery days are set up. Ask which day this customer has their delivery.')
  return days.find((d) => d > isoDay(ctx.today)) ?? days[0]
}
const startStanding = async (a, ctx) => {
  const body = await standing(a, ctx)
  // New customers are saved as ordering at random; asking for a standing order is what makes them regular.
  return { make_regular: true, ...body, weekday: body.weekday ?? await defaultDay(body.customer_id, ctx) }
}
const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

// "£900 a week" is what the whole order comes to, not a price each. Work the price each out here, not in the model's head.
// Prices keep four decimal places, so up to 100 items still come to the exact total.
async function totalPrice({ customer, total, per }, ctx) {
  const customerId = await ctx.resolve.pick('customer', customer)
  const { items } = await ctx.get('/api/rota', { customer_id: customerId })
  const lines = items.filter((r) => r.product_id && (!r.valid_to || r.valid_to >= ctx.today))
  if (!lines.length) throw new Error('They have no standing order to price. Start it first, then set the total.')
  const product = lines[0].product_id
  if (lines.some((l) => l.product_id !== product)) throw new Error('Their standing order has more than one product, so a total cannot be split. Ask what each one costs.')
  const sum = (rows) => rows.reduce((n, r) => n + r.qty, 0)
  let amounts
  if (per === 'week') amounts = ['week1', 'week2'].map((week) => sum(lines.filter((l) => l.cycle === 'every' || l.cycle === week)))
  else amounts = [...new Set(lines.map((l) => `${l.weekday} ${l.cycle}`))].map((day) => sum(lines.filter((l) => `${l.weekday} ${l.cycle}` === day)))
  const units = amounts[0]
  if (amounts.some((n) => n !== units)) {
    throw new Error(per === 'week' ? 'They do not get the same amount every week. Ask what one delivery comes to.' : 'Their deliveries differ in size. Ask what a whole week comes to.')
  }
  const unit_price = Math.round(total / units * 10000) / 10000
  const { items: prices } = await ctx.get('/api/product-prices', { product_id: product, customer_id: customerId })
  const today = prices.find((p) => p.valid_from === ctx.today)
  const { settings } = await ctx.get('/api/settings')
  const money = moneyIn(settings.currency)
  const said = `${units} come to ${money(total)} a ${per} (${money(unit_price)} each)`
  return today
    ? { ...request('PATCH', `/product-prices/${today.id}`, { unit_price, valid_to: null }), before: { unit_price: today.unit_price, valid_to: today.valid_to }, said }
    : { ...request('POST', '/product-prices', { product_id: product, customer_id: customerId, unit_price, valid_from: ctx.today }), said }
}

export default [
  write(group, 'set_total_price', 'POST', '/product-prices', 'Price a standing order from a total, such as £900 a week. Works out the price each. Use when an amount is for the whole order, not one item.',
    ['weekly total price', 'pays this much a week', 'price per week for customer', 'amount for the whole standing order', 'set price per delivery'],
    object({ customer: name, total: { ...number, minimum: 0, description: 'What the whole week or delivery comes to.' }, per: choice('week', 'delivery') }, ['customer', 'total', 'per']),
    totalPrice, (_r, a, prepared) => `Priced ${a.customer}’s standing order: ${prepared.said}.`,
    { undo: (result, args, prepared) => prepared.before ? inverse('PATCH', prepared.path, prepared.before) : created(result, args, prepared) }),
  ...crudTools({
    group, path: '/rota', names: ['list_standing_orders', 'add_standing_line', 'edit_standing_line', 'delete_standing_line'], label: 'standing order line',
    keywords: [
      ['standing orders for a customer', 'recurring delivery lines'], ['add recurring product', 'add to standing order'],
      ['edit standing order quantity', 'change recurring line'], ['delete recurring line', 'remove product from standing order'],
    ],
    properties: { ...baseFields, crop: name, product: name, qty: { ...qty, minimum: 1 }, unit: text(), notes: text() },
    required: ['customer', 'weekday', 'qty'], filters: { customer: name, crop: name, weekday }, map,
  }),
  simple(group, 'start_standing_order', 'POST', '/standing-orders', 'Start recurring deliveries with one or more products. A delivery day is not needed: leave weekday out if none was named.',
    ['start standing order', 'new regular order', 'customer wants weekly delivery', 'set up recurring order'],
    object({ ...baseFields, weekday: { ...weekday, description: `${weekday.description} Leave out if no day was named: one is chosen.` }, lines, make_regular: bool }, ['customer', 'valid_from', 'lines']),
    (_r, a, prepared) => `Started the standing order for ${a.customer}, delivering on ${DAY_NAMES[prepared.body.weekday]}s.`, startStanding),
  simple(group, 'replace_standing_order', 'PUT', '/standing-orders', 'Replace a customer’s standing order from now on.',
    ['replace whole standing order', 'from now on standing order', 'change regular order completely', 'swap all recurring products'],
    object({ customer: name, weekday, cycle: choice('every', 'week1', 'week2', 'fortnight'), first_on: date, starts_on: date, ends_on: date,
      was: object({ weekday, cycle }, ['weekday', 'cycle']), lines }, ['customer', 'weekday', 'lines']),
    (_r, a) => `Updated the standing order for ${a.customer}.`, standing),
  simple(group, 'end_standing_order', 'PUT', '/standing-orders', 'End a customer’s recurring order from the current date.',
    ['end standing order', 'stop regular order permanently', 'finish recurring delivery', 'customer no longer wants weekly order'],
    object({ customer: name, weekday, cycle, ends_on: date }, ['customer', 'weekday']), (_r, a) => `Ended the standing order for ${a.customer}.`, standing),
  simple(group, 'generate_orders', 'POST', '/orders/generate', 'Make real orders from standing orders for the dates given.',
    ['generate orders', 'make orders for the next fortnight', 'create deliveries from rota', 'make actual standing deliveries'],
    object({ from: date, to: date, customer: name, include_deleted: { ...bool, description: 'Recreate previously deleted deliveries only when explicitly requested.' } }, ['from', 'to']),
    (result, a) => result.created
      ? `Generated ${result.created} standing ${result.created === 1 ? 'delivery' : 'deliveries'}${a.customer ? ` for ${a.customer}` : ''}.`
      : `No new standing deliveries were needed${a.customer ? ` for ${a.customer}` : ''} in that period.`,
    map),
]
