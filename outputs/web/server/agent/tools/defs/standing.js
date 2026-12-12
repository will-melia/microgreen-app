import { bool, choice, date, list, name, object, text } from '../schema.js'
import { crudTools, references, simple } from './helpers.js'
import { qty } from './orders.js'

const group = 'standing'
export const weekday = { type: 'integer', minimum: 1, maximum: 7, description: 'Monday is 1 and Sunday is 7.' }
const cycle = choice('every', 'week1', 'week2')
const baseFields = { customer: name, weekday, cycle, valid_from: date, valid_to: date }
const standingLine = object({ product: name, qty: { ...qty, minimum: 1 } }, ['product', 'qty'])
const lines = list(standingLine, { minItems: 1 })
const map = (a, ctx) => references(a, ctx, { customer: 'customer', crop: 'crop', product: 'product' })
const standing = async ({ lines = [], ...a }, ctx) => ({ ...await map(a, ctx), lines: await Promise.all(lines.map((line) => map(line, ctx))) })

export default [
  ...crudTools({
    group, path: '/rota', names: ['list_standing_orders', 'add_standing_line', 'edit_standing_line', 'delete_standing_line'], label: 'standing order line',
    keywords: [
      ['standing orders for a customer', 'recurring delivery lines'], ['add recurring product', 'add to standing order'],
      ['edit standing order quantity', 'change recurring line'], ['delete recurring line', 'remove product from standing order'],
    ],
    properties: { ...baseFields, crop: name, product: name, qty: { ...qty, minimum: 1 }, unit: text(), notes: text() },
    required: ['customer', 'weekday', 'qty'], filters: { customer: name, crop: name, weekday }, map,
  }),
  simple(group, 'start_standing_order', 'POST', '/standing-orders', 'Start recurring deliveries with one or more products.',
    ['start standing order', 'new regular order', 'customer wants weekly delivery', 'set up recurring order'],
    object({ ...baseFields, lines, make_regular: bool }, ['customer', 'weekday', 'valid_from', 'lines']),
    (_r, a) => `Started the standing order for ${a.customer}.`, standing),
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
