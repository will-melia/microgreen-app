import { addDays } from '../../../dates.js'
import { inverse, native } from '../actions.js'
import { bool, choice, date, id, list, name, number, object, text } from '../schema.js'
import { byId, created, fields, read, references, request, simple, write } from './helpers.js'

const group = 'orders'
export const orderRef = { order_id: id, customer: name, delivery_date: date }
export const qty = { type: 'integer', minimum: 0, maximum: 100000 }
const ordered = { ...qty, minimum: 1 }
const lineBody = { product: name, crop: name, qty_ordered: ordered, unit: text(), unit_price: number, notes: text() }
const line = object({
  ...lineBody,
  one_off: object({ name: text(), crops: list(object({ crop: name, grams: number }, ['crop', 'grams'])) }, ['name']),
}, ['qty_ordered'])
const header = { order_date: date, delivery_charge: number, notes: text(), invoice_ref: text() }
const patch = { ...header, new_delivery_date: date, invoiced_on: date, date_verified: bool, is_estimate: bool }
const status = choice('draft', 'confirmed', 'delivered', 'cancelled')
const period = { from: date, to: date }
const filters = { ...period, customer: name, status, source: choice('rota', 'ad_hoc'), unpaid: bool, lines: bool }
const createLine = async (a, ctx) => {
  const result = await references(a, ctx, { product: 'product', crop: 'crop' })
  if (a.one_off?.crops) result.one_off = { ...a.one_off, crops: await Promise.all(a.one_off.crops.map((crop) => references(crop, ctx, { crop: 'crop' }))) }
  return result
}

export function orderWrite(groupName, name, method, suffix, summary, keywords, properties, required, reply, makeBody, options) {
  return write(groupName, name, method, `/orders/:id${suffix}`, summary, keywords,
    object({ ...orderRef, ...properties }, required), async (a, ctx) => {
      const oid = await ctx.resolve.order(a)
      const prepared = request(method, `/orders/${oid}${suffix}`, makeBody ? await makeBody(a, ctx) : undefined)
      if (options?.before) {
        const { order } = await ctx.get(`/api/orders/${oid}`)
        prepared.before = options.before(order, prepared)
      }
      return prepared
    }, reply, options)
}
const patchUndo = (_result, _a, p) => p.before ? inverse('PATCH', p.path, p.before) : null
const statusUndo = (_result, _a, p) => p.before?.status && p.before.status !== p.body?.status ? inverse('PATCH', p.path.split('/').slice(0, 4).join('/'), p.before) : null
const oldStatus = (previous) => ({ status: previous.status })

export default [
  read(group, 'list_orders', '/orders', 'List delivery orders by date, customer or status.', ['list actual orders', 'filter delivery orders', 'confirmed deliveries in period', 'order records'],
    object(filters), async (a, ctx) => ({ query: await references({ from: addDays(ctx.today, -7), to: addDays(ctx.today, 14), ...a }, ctx, { customer: 'customer' }) })),
  read(group, 'list_planned_orders', '/orders/planned', 'List orders expected from standing orders that have not been created.',
    ['list planned orders', 'future orders not yet made', 'anticipated standing deliveries', 'forecast orders farther ahead'],
    object(period), ({ from, to }, ctx) => ({ query: { from: from ?? ctx.today, to: to ?? addDays(from ?? ctx.today, 28) } })),
  read(group, 'get_order', '/orders/:id', 'Read one order with its line items and payments.',
    ['get one order', 'full order details', 'order by number', 'items on this order'],
    object(orderRef), async (a, ctx) => ({ path: `/orders/${await ctx.resolve.order(a)}` })),
  simple(group, 'create_order', 'POST', '/orders', 'Create an order for a customer, including one-off products.',
    ['take an order', 'new delivery order', 'book customer order', 'create an order', 'put in an order'],
    object({ customer: name, delivery_date: date, ...header, status: choice('draft', 'confirmed'), lines: list(line, { minItems: 1 }) }, ['customer', 'delivery_date', 'lines']),
    (r, a) => `Created the order for ${a.customer} on ${a.delivery_date}.`,
    async ({ lines, ...a }, ctx) => ({ ...await references(a, ctx, { customer: 'customer' }), lines: await Promise.all(lines.map((l) => createLine(l, ctx))) }),
    { undo: created }),
  orderWrite(group, 'replace_order', 'PUT', '', 'Replace the full list of lines on an order and optionally its details.',
    ['replace order items', 'rewrite whole order', 'swap full order list', 'change everything on an order'],
    { ...header, new_delivery_date: date, lines: list(object({ id, ...line.properties }, ['qty_ordered']), { minItems: 1 }) }, ['lines'],
    'Updated the order and its lines.', async ({ lines, new_delivery_date, ...a }, ctx) => ({
      ...fields(a, Object.keys(header)), delivery_date: new_delivery_date, lines: await Promise.all(lines.map((l) => createLine(l, ctx))),
    }), {
      ask_first: true,
      before: (order, prepared) => {
        const kept = new Set(prepared.body.lines.map((line) => line.id))
        const removed = order.lines.filter((line) => !kept.has(line.id)).sort((a, b) => a.id - b.id)
        prepared.body.expected_removed_lines = removed.map((line) => [line.id, line.qty_ordered])
        return { customer: order.customer_name, date: order.delivery_date, removed }
      },
      confirm: (_a, { before }) => {
        const lines = before.removed.map((line) => `${line.qty_ordered} × ${line.name || 'item'} (line ${line.id})`)
        return `Replace the order for ${before.customer} on ${before.date} and remove ${lines.join(', ')}.`
      },
    }),
  orderWrite(group, 'edit_order', 'PATCH', '', 'Change order details, such as notes, charge or estimate status.',
    ['edit order details', 'change delivery charge', 'confirm the order estimate', 'fix an order note'],
    patch, [], 'Updated the order details.', ({ new_delivery_date, ...a }) => ({ ...fields(a, Object.keys(patch)), delivery_date: new_delivery_date }),
    { before: (old, p) => fields(old, Object.keys(p.body).filter((key) => p.body[key] !== undefined)), undo: patchUndo }),
  orderWrite(group, 'cancel_order', 'PATCH', '', 'Cancel an order while keeping the record.',
    ['cancel delivery', 'call off order', 'take this order off', 'order no longer going'],
    {}, [], 'Cancelled the order.', () => ({ status: 'cancelled' }), { before: oldStatus, undo: statusUndo }),
  orderWrite(group, 'put_order_back', 'PATCH', '', 'Put a cancelled or missed order back on the run.',
    ['restore cancelled order', 'put order back on', 'reinstate missed delivery', 'un-cancel an order'],
    {}, [], 'Put the order back on the run.', () => ({ status: 'confirmed' }), { before: oldStatus, undo: statusUndo }),
  orderWrite(group, 'add_order_line', 'POST', '/lines', 'Add one product or crop line to an order.',
    ['add an order line', 'add a product to an order', 'put another item on order', 'add another order item', 'swap boxes for a product on an order'],
    line.properties, ['qty_ordered'], 'Added the order line.', (a, ctx) => createLine(fields(a, Object.keys(line.properties)), ctx),
    { undo: (r) => r.id ? inverse('DELETE', `/api/order-lines/${r.id}`) : null }),
  byId(group, 'edit_order_line', 'PATCH', '/order-lines', 'Change an order line quantity, price, unit or notes.',
    ['edit order line', 'change quantity on a line', 'correct order line price', 'fix returned order item', 'swap boxes for a mix on an order', 'substitute an item on a delivery'],
    { qty_ordered: ordered, qty_delivered: qty, qty_returned: qty, unit: text(), unit_price: number, notes: text() }, 'Updated the order line.'),
  orderWrite(group, 'mark_delivered', 'POST', '/deliver', 'Mark a delivery done, with optional short amounts or returns.',
    ['mark delivered', 'delivered short', 'delivery finished', 'record order returns', 'dropped off order'],
    { lines: list(object({ id, qty_delivered: qty, qty_returned: qty }, ['id'])) }, [], 'Marked the delivery done.',
    ({ lines }) => ({ lines }), { before: oldStatus, undo: statusUndo }),
  simple(group, 'mark_many_delivered', 'POST', '/deliveries', 'Mark several full deliveries done in one go.',
    ['mark many delivered', 'all deliveries done', 'finished the delivery run', 'mark Tuesday deliveries done', 'complete all drops'], object({
      order_ids: list(id, { minItems: 1, maxItems: 200 }), delivery_date: date,
    }), (r) => r.delivered.length ? `Marked ${r.delivered.length} deliveries done.` : 'The selected deliveries were already marked done.',
    async ({ order_ids, delivery_date }, ctx) => {
      if (!order_ids && !delivery_date) throw new Error('Give the delivery date or the orders that were delivered.')
      const orders = order_ids ? order_ids.map((id) => ({ id })) : (await ctx.get('/api/orders', { from: delivery_date, to: delivery_date }))
        .orders.filter((r) => r.status === 'confirmed' || (r.shop_stock && r.status === 'draft')).map(({ id }) => ({ id }))
      if (!orders.length) throw new Error('There are no deliveries to mark done that day.')
      return { key: ctx.key, orders }
    }, { undo: native }),
  orderWrite(group, 'mark_missed', 'POST', '/missed', 'Mark an order as a missed stop, keeping the record.',
    ['missed delivery', 'nobody at stop', 'could not deliver', 'mark stop missed'],
    { note: text() }, [], 'Marked the delivery as missed.', ({ note }) => ({ note }), { before: oldStatus, undo: statusUndo }),
  read(group, 'preview_move_order', '/orders/:id/move', 'See what a proposed order move would do.',
    ['preview order move', 'check impact of moving delivery', 'what if delivery moves', 'check moved order harvests'],
    object({ ...orderRef, to: date }, ['to']), async (a, ctx) => ({ path: `/orders/${await ctx.resolve.order(a)}/move`, query: { to: a.to } })),
  orderWrite(group, 'move_order', 'POST', '/move', 'Move a delivery to another date.',
    ['move delivery', 'reschedule order', 'deliver another day', 'shift order to Friday', 'change order date'],
    { to: date, greens: choice('keep', 'back') }, ['to'], (_r, a) => `Moved the delivery to ${a.to}.`, ({ to, greens }, ctx) => ({ to, greens, key: ctx.key }), { undo: native }),
  orderWrite(group, 'log_order_costs', 'POST', '/log-costs', 'Record costs for one order.',
    ['log order costs', 'cost this order', 'write order cost snapshot', 'capture cost of this delivery', 'recost an order', 'recalculate order costs'], { recost: bool }, [],
    'Recorded the order costs.', ({ recost }) => ({ recost }), { specialist: true }),
  simple(group, 'backfill_costs', 'POST', '/snapshots/backfill', 'Fill in missing saved costs on historical orders.',
    ['backfill cost snapshots', 'fill missing historic costs', 'log old order costs', 'repair missing costs'], object({}), 'Filled in historical order costs.', undefined,
    { specialist: true }),
  orderWrite(group, 'delete_order', 'DELETE', '', 'Permanently delete one delivery order.',
    ['delete order', 'remove delivery record', 'erase order history', 'delete the order completely'], {}, [], 'Deleted the order.', null,
    { ask_first: true, confirm: async (_a, p, ctx) => {
      const { order } = await ctx.get(p.path)
      return `Permanently delete the order for ${order.customer_name} on ${order.delivery_date}.`
    } }),
  byId(group, 'delete_order_line', 'DELETE', '/order-lines', 'Permanently delete one order line.',
    ['delete order line', 'remove item from an order', 'erase order line', 'drop a product from order'], {}, 'Deleted the order line.',
    { ask_first: true, confirm: ({ id }) => `Permanently delete order line ${id}.` }),
]
