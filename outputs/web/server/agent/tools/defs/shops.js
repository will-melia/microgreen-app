import { inverse } from '../actions.js'
import { bool, date, id, list, name, number, object } from '../schema.js'
import { read, references, request, without, write } from './helpers.js'
import { orderWrite, qty } from './orders.js'

const group = 'shops'
export default [
  read(group, 'get_shop', '/shops/:id', 'See a sale-or-return shop’s stock, drops and bills.',
    ['shop stock', 'sale or return stock', 'what is left at the shop', 'shop drop history'],
    object({ customer: name }, ['customer']), async (a, ctx) => ({ path: `/shops/${await ctx.resolve.pick('customer', a.customer)}` })),
  write(group, 'record_shop_visit', 'POST', '/shops/:id/visit', 'Record shop stock sold or collected, or a fresh drop.',
    ['record shop visit', 'count sale or return', 'shop sold boxes', 'collect shop stock and leave fresh'],
    object({ customer: name, date, drop_id: id, bill: bool, change_invoiced: bool,
      counts: list(object({ line_id: id, sold: qty, collected: qty, left: qty, price: number }, ['line_id'])),
      fresh: object({ date, left: bool, lines: list(object({ product: name, qty, price: number }, ['product', 'qty']), { minItems: 1 }) }, ['lines']),
    }, ['customer']), async (a, ctx) => {
      const fresh = a.fresh ? { ...a.fresh, lines: await Promise.all(a.fresh.lines.map((line) => references(line, ctx, { product: 'product' }))) } : undefined
      return request('POST', `/shops/${await ctx.resolve.pick('customer', a.customer)}/visit`, { ...without(a, 'customer', 'fresh'), fresh, key: ctx.key })
    }, (_r, a) => `Recorded the shop visit for ${a.customer}.`),
  orderWrite(group, 'mark_left_at_shop', 'POST', '/left', 'Mark a planned shop drop as left without billing it.',
    ['left at shop', 'mark shop stock dropped off', 'undo shop drop left', 'stock delivered to shop'], { left: bool }, [],
    (_r, a) => a.left === false ? 'Took back the shop drop’s left mark.' : 'Marked the stock as left with the shop.',
    ({ left = true }) => ({ left }), { before: (o) => ({ left: o.shop_left }), undo: (_r, _a, p) => inverse('POST', p.path, p.before) }),
]
