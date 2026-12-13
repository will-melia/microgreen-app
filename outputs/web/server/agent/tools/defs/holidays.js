import { addDays } from '../../../dates.js'
import { holidayOrderImpact } from '../../../breakroutes.js'
import { inverse } from '../actions.js'
import { bool, choice, date, id, list, name, object, text } from '../schema.js'
import { byId, fields, read, references, request, without, write } from './helpers.js'

const group = 'holidays'
const dates = ['first_day', 'last_day']
const range = { first_day: date, last_day: date, note: text() }
const switches = { sowing: bool, harvesting: bool, delivering: bool, unattended: bool, deliveries_start_again: date }
const choices = list(object({ order_id: id, choice: choice('keep', 'review', 'cancel') }, ['order_id', 'choice']), { minItems: 1, maxItems: 500 })
const choicesBody = (items) => Object.fromEntries(items.map(({ order_id, choice }) => [order_id, choice]))
const describe = (a) => `${a.customer ? `${a.customer}’s holiday` : 'the farm holiday'} from ${a.first_day} to ${a.last_day}`

function impact(preview, args, prepared) {
  const impact = holidayOrderImpact(preview)
  prepared.body.expected_order_impact = JSON.stringify(impact)
  const held = preview.dropped ?? []
  const cancelled = (preview.decide ?? []).filter((row) => row.choice === 'cancel')
  const skipped = preview.not_made ?? []
  const rows = [...held, ...cancelled, ...skipped]
  if (!rows.length) return null
  const customers = [...new Set(rows.map((row) => row.customer_name).filter(Boolean))]
  const affected = [held.length && `hold ${held.length}`, cancelled.length && `cancel ${cancelled.length}`, skipped.length && `skip ${skipped.length}`].filter(Boolean)
  return {
    summary: `Saving ${describe({ ...args, customer: prepared.customer })} would ${affected.join(', ')} deliveries for ${customers.slice(0, 8).join(', ')}${customers.length > 8 ? ` and ${customers.length - 8} more` : ''}.`,
    impact,
  }
}

function savedHoliday(result, args, prepared, ctx) {
  if (!prepared.customer) return `Saved ${describe(args)}.`
  const date = (day) => new Date(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
  const start = args.first_day > ctx.today ? ` from ${date(args.first_day)}` : ''
  const reply = `Paused ${prepared.customer}${start} until ${date(addDays(args.last_day, 1))} in Orders and the forecast.`
  const open = [...(result.decide ?? []).filter((o) => o.choice !== 'cancel'), ...(result.fixed ?? []).filter((o) => o.why !== 'delivered')]
    .filter((o) => o.date >= ctx.today)
  return open.length ? `${reply} Still booked on ${open.map((o) => date(o.date)).join(', ')}.` : reply
}

const make = (tool, method, path, summary, keywords, props, required) => write(group, tool, method, path, summary, keywords,
  object(props, required), async (a, ctx) => {
    const body = await references(without(a, 'id'), ctx, { customer: 'customer' })
    const before = a.id ? (await ctx.get('/api/breaks')).items.find((b) => b.id === a.id) : null
    if (a.id && !before) throw new Error('That holiday could not be found.')
    const snapshot = before && fields(before, ['customer_id', ...Object.keys(range), ...Object.keys(switches)])
    const defaults = tool === 'book_farm_holiday' && !['sowing', 'harvesting', 'delivering'].some((key) => Object.hasOwn(body, key))
      ? { sowing: true, harvesting: true, delivering: true } : {}
    const next = { ...defaults, ...snapshot, ...body }
    if (snapshot) snapshot.expected_order_impact = JSON.stringify(holidayOrderImpact(before))
    const customer = next.customer_id ? (await ctx.get(`/api/customers/${next.customer_id}`)).item.name : undefined
    return { ...request(method, a.id ? `/breaks/${a.id}` : '/breaks', next), before: snapshot, customer }
  }, savedHoliday,
  { ask_first: tool !== 'book_customer_holiday', impact, covers: ['POST /api/breaks/preview'],
    undo: (r, _a, prepared) => prepared.before ? inverse('PUT', prepared.path, prepared.before)
      : !prepared.body.deliveries_start_again && r.id ? inverse('DELETE', `/api/breaks/${r.id}`) : null })

export default [
  read(group, 'list_holidays', '/breaks', 'List farm and customer holidays and orders affected.',
    ['list holidays', 'who is away', 'upcoming time off', 'when is farm closed']),
  {
    ...read(group, 'preview_holiday', '/breaks/preview', 'Check which deliveries or sowings a holiday would affect.',
      ['preview holiday', 'what happens if we close', 'check orders affected by break', 'plan time off'],
      object({ id, customer: name, ...range, ...switches, choices }, dates)),
    covers: ['POST /api/breaks/preview'],
    call: async (a, ctx) => request('POST', '/breaks/preview', {
      ...await references(without(a, 'choices'), ctx, { customer: 'customer' }), ...(a.choices && { choices: choicesBody(a.choices) }),
    }),
  },
  make('book_farm_holiday', 'POST', '/breaks', 'Book a farm holiday or days off.',
    ['holiday', 'time off', 'away', 'closed', 'vacation', 'shut', 'not working', 'book farm holiday', 'close the farm over Christmas'], { ...range, ...switches }, dates),
  make('book_customer_holiday', 'POST', '/breaks', 'Pause customer orders and predictions until they return, including moved deliveries and drafts. Applies immediately.',
    ['no orders till', 'no deliveries until', 'pause orders', 'customer holiday', 'customer is away', 'stop deliveries while they are closed', 'pause a customer for a week'], { customer: name, ...range }, ['customer', ...dates]),
  make('change_holiday', 'PUT', '/breaks/:id', 'Change the dates or details of an existing holiday.',
    ['change holiday dates', 'extend time off', 'edit booked holiday', 'move our break'], { id, customer: name, ...range, ...switches }, ['id', ...dates]),
  write(group, 'set_holiday_order_choices', 'POST', '/breaks/choices', 'Choose whether to keep, review or cancel orders during time off.',
    ['choose orders over holiday', 'keep delivery during break', 'cancel orders during closure', 'review holiday orders'],
    object({ choices }, ['choices']), (a) => request('POST', '/breaks/choices', { choices: choicesBody(a.choices) }), 'Updated the holiday orders.',
    { ask_first: true, confirm: async (a, _p, ctx) => {
      const cancelled = a.choices.filter((row) => row.choice === 'cancel')
      const orders = await Promise.all(cancelled.map(async ({ order_id }) => (await ctx.get(`/api/orders/${order_id}`)).order))
      return `Cancel ${orders.length} holiday deliveries: ${orders.slice(0, 8).map((order) => `${order.customer_name} on ${order.delivery_date}`).join(', ')}${orders.length > 8 ? ', and more' : ''}.`
    } }),
  byId(group, 'remove_holiday', 'DELETE', '/breaks', 'Remove a holiday from the diary.',
    ['remove holiday', 'delete time off', 'cancel our break', 'take holiday off diary', 'cancel my holiday'], {}, 'Removed the holiday.',
    { ask_first: true, confirm: async ({ id }, _p, ctx) => {
      const holiday = (await ctx.get('/api/breaks')).items.find((row) => row.id === id)
      if (!holiday) throw new Error('That holiday could not be found.')
      return `Remove ${describe({ ...holiday, customer: holiday.customer_name })}.`
    } }),
]
