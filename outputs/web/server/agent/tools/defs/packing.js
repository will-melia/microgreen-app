import { inverse } from '../actions.js'
import { bool, choice, date, list, name, object } from '../schema.js'
import { resolveOne } from '../resolve.js'
import { request, write } from './helpers.js'

const group = 'packing'
async function packingDay(day, ctx) {
  const { days } = await ctx.get('/api/packing', { from: day, to: day })
  return days.find((entry) => entry.date === day) ?? { crops: [], products: [], orders: [], ticks: [] }
}
export default [
  write(group, 'tick_packing_item', 'POST', '/packing/tick', 'Tick or untick a crop, product or order on a packing list.',
    ['tick packing item', 'mark as packed', 'untick packed product', 'check packing line'], object({
      day: date, item: name, kind: choice('crop', 'product', 'order'), on: bool,
    }, ['item', 'kind', 'on']), async (a, ctx) => {
      const day = a.day ?? ctx.today
      const data = await packingDay(day, ctx)
      const rows = { crop: data.crops, product: data.products, order: data.orders }[a.kind]
      const row = rows.find((r) => r.item === a.item) || resolveOne(rows, a.item, `packing ${a.kind}`, (r) => r.name ?? r.customer)
      const had = data.ticks.find((t) => t.item === row.item)
      return {
        ...request('POST', '/packing/tick', { day, item: row.item, on: a.on, label: row.name ?? row.customer, seen: row.seen }),
        before: { day, item: row.item, on: Boolean(had), label: had?.label, seen: had?.seen },
      }
    }, (_r, a) => a.on ? 'Marked the item as packed.' : 'Unticked the packing item.', { undo: (_r, _a, p) => inverse('POST', p.path, p.before) }),
  write(group, 'set_driving_order', 'PUT', '/packing/stops', 'Set the order of stops for that delivery weekday.',
    ['set driving order', 'reorder delivery stops', 'drive to these customers in order', 'put this stop first'],
    object({ day: date, customers: list(name, { minItems: 1, maxItems: 500 }) }, ['customers']), async (a, ctx) => {
      const day = a.day ?? ctx.today
      const customers = await Promise.all(a.customers.map((c) => ctx.resolve.pick('customer', c)))
      const data = await packingDay(day, ctx)
      const previous = [...new Set(data.orders.map((o) => o.customer_id))]
      const before = previous.length && customers.every((cid) => previous.includes(cid)) ? { day, customers: previous } : null
      return { ...request('PUT', '/packing/stops', { day, customers }), before }
    }, 'Updated the driving order.', { undo: (_r, _a, p) => p.before ? inverse('PUT', p.path, p.before) : null }),
]
