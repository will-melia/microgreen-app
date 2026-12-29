// The assistant's lookups: one tool per page (or two for the busy pages), plus `analyse` for questions no page answers.
// Read-only. Each calls the routes that page calls (api.js), keeps what matters, and drops the noise, so the answer is small and the same as the screen.
// Recent by default: the last few weeks and the weeks ahead. Older records only when the question asks for them (from/to).
import { addDays } from '../dates.js'
import { day10, weekTags } from './picture.js'

const MAX_ROWS = 50
const MAX_CHARS = 24_000                    // about 6,000 tokens: a tool answer bigger than this is cut, and says so
const DROP = new Set(['user_id', 'created_at', 'updated_at', 'import_ref', 'item', 'seen', 'cost_logged_at', 'key', 'ok', 'date_verified', 'stage_set_at'])

/** Drops empty and bookkeeping fields, rounds money and weights, shortens long notes. */
export function slim(v) {
  if (Array.isArray(v)) return v.map(slim)
  if (typeof v === 'number') return Number.isInteger(v) ? v : Math.round(v * 100) / 100
  if (typeof v === 'string') return v.length > 400 ? `${v.slice(0, 400)}…` : v
  if (!v || typeof v !== 'object') return v
  const out = {}
  for (const [k, x] of Object.entries(v)) {
    if (DROP.has(k) || x == null || x === '' || (Array.isArray(x) && !x.length)) continue
    out[k] = slim(x)
  }
  return out
}

/** At most MAX_ROWS of a list, with the true total, so the assistant knows when there is more. */
const capped = (list, n = MAX_ROWS) => (list.length > n ? { total: list.length, showing: n, note: `Only the first ${n} are shown. Narrow the question to see the rest.`, rows: list.slice(0, n) } : { total: list.length, rows: list })
const sum = (list, f) => Math.round(list.reduce((n, x) => n + (Number(f(x)) || 0), 0) * 100) / 100
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Finds records by name (or id): an exact name first, then every word found in the name. Several matches are all returned, so the assistant can ask which. */
export function match(list, wanted, name = (x) => x.name) {
  if (wanted == null || wanted === '') return list
  if (/^\d+$/.test(String(wanted))) return list.filter((x) => String(x.id ?? x.customer_id ?? x.crop_id ?? x.product_id) === String(wanted))
  const w = norm(wanted)
  const exact = list.filter((x) => norm(name(x)) === w)
  if (exact.length) return exact
  const words = w.split(' ').filter(Boolean)
  return list.filter((x) => { const n = norm(name(x)); return words.every((p) => n.includes(p) || (p.endsWith('s') && n.includes(p.slice(0, -1)))) })
}

/** One named thing, or an answer that says why not (none, or several to choose from). */
export function one(list, wanted, what, name = (x) => x.name) {
  const found = match(list, wanted, name)
  if (found.length === 1) return { it: found[0] }
  if (!found.length) return { answer: { error: `No ${what} called "${wanted}".` } }
  return { answer: { error: `More than one ${what} matches "${wanted}". Ask which one.`, matches: found.slice(0, 15).map((x) => ({ id: x.id ?? x.crop_id, name: name(x), town: x.town })) } }
}

const short = (t) => (t && t.length > 140 ? `${t.slice(0, 140)}…` : t)
const items = (lines) => lines.map((l) => `${l.qty_ordered ?? l.qty} ${l.name}${l.qty_delivered != null && l.qty_delivered !== l.qty_ordered ? ` (${l.qty_delivered} delivered)` : ''}`).join(', ')
const orderRow = (o) => slim({
  id: o.id, customer: o.customer_name, customer_id: o.customer_id, delivery_date: o.delivery_date, status: o.status, standing: o.source === 'rota' || undefined,
  items: o.lines ? items(o.lines) || 'no items written down' : undefined, total: o.total, paid: o.amount_paid, owed: o.balance_owed || undefined,
  unpriced_lines: o.unpriced_lines || undefined, estimate: o.is_estimate || undefined, moved_from: o.moved_from, missed: o.missed_at ? (o.missed_note || 'yes') : undefined,
  invoice: o.invoice_ref, shop_stock: o.shop_stock || undefined, notes: short(o.notes),
})

// ---- the tools --------------------------------------------------------------------------------------------------------
const date = { type: 'string', description: 'A day, YYYY-MM-DD.' }
const T = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } })

export const TOOLS = [
  T('farm_day', 'Everything for one day, as on the Today and Pack pages: deliveries with their items, what to cut, what to sow, what to pack, time off, and (for past days) what was harvested and sown.', { date: { ...date, description: 'The day, YYYY-MM-DD. Default today.' } }),
  T('get_orders', 'Orders, as on the Orders pages. Default: from 7 days ago to 14 days ahead. Give from/to only when the question is about other dates. Includes standing orders that have not been made into orders yet. Give order_id for one order in full, with its lines and payments.', {
    order_id: { type: 'integer' }, customer: { type: 'string', description: 'Customer name or id.' }, from: date, to: date,
    status: { type: 'string', enum: ['draft', 'confirmed', 'delivered', 'cancelled'] }, unpaid: { type: 'boolean', description: 'Delivered orders not fully paid, as on the Owed page (any date unless from/to are given).' },
  }),
  T('get_customer', 'One customer or prospect in full: contact details, notes, stage, standing orders, their prices, money owed, recent and coming orders, and shop stock for sale-or-return shops.', { customer: { type: 'string', description: 'Name or id.' } }, ['customer']),
  T('find_customers', 'Search customers and prospects, as on the Customers and Prospects pages. All filters are optional.', {
    text: { type: 'string', description: 'Words in the name, town, contact or notes.' },
    stage: { type: 'string', enum: ['customer', 'researched', 'follow_up', 'dormant', 'lost', 'do_not_contact'] },
    type: { type: 'string', enum: ['restaurant', 'cafe', 'farm_shop', 'online', 'other'] },
    active: { type: 'boolean' }, standing: { type: 'boolean', description: 'true: only customers on standing orders.' },
    owes: { type: 'boolean', description: 'Only customers who owe money.' }, no_order_since: { ...date, description: 'Only customers whose last delivery was before this day.' },
    sort: { type: 'string', enum: ['name', 'total_sold', 'owed', 'last_delivery'] },
  }),
  T('get_trays', 'What is growing, as on the Growing page: each batch with trays left, sowing day, cutting window and week colour tag, and the cuts planned for it in the next 14 days. include_finished adds batches finished in the last 4 weeks.', { crop: { type: 'string' }, include_finished: { type: 'boolean' } }),
  T('get_grow_history', 'Sowings (with the seed batch number each was sown from), harvests, losses and yields, as on the History page. Default: the last 8 weeks.', { crop: { type: 'string' }, from: date, to: date }),
  T('get_sow_plan', 'What to sow and why, as on the To sow page: trays needed for the deliveries coming, what is sown already, what is short or cannot be grown in time. Default: deliveries over the next 14 days.', { from: date, to: date }),
  T('get_packing', 'The packing list, as on the Pack page: per day, each drop with its items, the grams of each crop, products and packaging, and what is ticked. Default: today and the next 6 days.', { from: date, to: date }),
  T('get_products', 'Products, as on the Products page: contents (grams of each crop), packaging, prices (standard and per customer), cost to make. Name a product for all its detail.', { product: { type: 'string' }, include_inactive: { type: 'boolean' } }),
  T('get_crops', 'Crops, as on the Crops page: the growing guide (seed per tray, soak, blackout, days to grow, yield), what has really happened, cost per tray, tray recipe and mix parts. Name a crop for all its detail, including crops not grown yet.', { crop: { type: 'string' } }),
  T('get_seed', 'Seed bags, as on the Seed page: batch number (the supplier’s, for environmental health), what is left, trays left, when each started and ran out. Default: bags not used up.', { crop: { type: 'string' }, include_used_up: { type: 'boolean' } }),
  T('get_money', 'Money, as on the Sales and Owed pages: sales, costs and profit for a period, week by week, the best customers and products, and who owes what.', {
    period: { type: 'string', enum: ['week', 'month', 'year'], description: 'This week, month or year (default month). Or give from/to.' }, from: date, to: date,
    owed_detail: { type: 'boolean', description: 'List every unpaid order.' },
  }),
  T('get_costs', 'Costs, as on the Costs page.', { kind: { type: 'string', enum: ['summary', 'items', 'purchases', 'equipment', 'overheads', 'recipes'], description: 'summary (default): cost per tray of each crop and the main settings. purchases: the last 8 weeks unless from/to.' }, from: date, to: date }),
  T('get_trials', 'Growing trials, as on the Trials page, with their results so far.', { status: { type: 'string', enum: ['running', 'finished'] } }),
  T('get_setup', 'The farm\'s setup: farm and team details, notes for the assistant, working days, invoice settings, time off and moved working days.'),
  T('analyse', 'Totals and comparisons no single page shows, worked out by the server. Pick the records, the dates, any filters and how to group them. Default dates: the last 12 weeks. Go back further only when the question asks.', {
    records: { type: 'string', enum: ['sales', 'harvests', 'sowings', 'losses'], description: 'sales: delivered and confirmed order lines (orders, quantity, revenue, cost, profit). harvests: trays and grams cut. sowings: trays sown. losses: trays thrown away.' },
    group_by: { type: 'string', enum: ['customer', 'product', 'crop', 'week', 'month', 'weekday', 'none'] },
    from: date, to: date, customer: { type: 'string' }, product: { type: 'string' }, crop: { type: 'string' },
  }, ['records', 'group_by']),
]

const lookups = {
  async farm_day({ date: d }, { get, today }) {
    d = d || today
    const past = d < today                                    // the Pack page and the harvest plan only look forward; a past day is read from its orders
    const [packing, plan, orders, forecast, breaks, harvests, plantings] = await Promise.all([
      past ? null : get('/api/packing', { from: d, to: d }), past ? null : get('/api/harvest-plan', { from: d, to: d }),
      past ? get('/api/orders', { from: d, to: d, lines: 'true' }) : null, get('/api/forecast'), get('/api/breaks'),
      d <= today ? get('/api/harvests') : null, d <= today ? get('/api/plantings') : null,
    ])
    const p = packing?.days?.[0] ?? {}
    const cut = (plan?.days?.find((x) => x.date === d)?.items ?? []).filter((i) => i.suggested > 0 || i.part_g > 0 || i.short > 0)
    return slim({
      date: d, today: d === today,
      deliveries: past
        ? orders.orders.slice().reverse().map(orderRow)
        : (p.orders ?? []).map((o) => ({ order_id: o.id, customer: o.customer, status: o.status, items: items(o.lines) || 'no items written down', estimate: o.is_estimate || undefined, delivery_notes: o.delivery_notes, address: o.address_line1, shop_stock: o.shop_stock || undefined, notes: short(o.notes) })),
      missed: p.missed, cut: cut.map((i) => ({ crop: i.crop_name, whole_trays: i.suggested, snip_g: i.part_g, short_trays: i.short, last_day_spare: i.spare, batches: i.parts?.filter((x) => x.trays || x.part_g).map((x) => x.planting_id) })),
      sow: past ? undefined : (forecast.items ?? []).filter((r) => r.trays_to_sow > 0 && (d === today ? day10(r.sow_by) <= d : day10(r.sow_by) === d)).map((r) => ({ crop: r.crop_name, trays: r.trays_to_sow, due: r.sow_by, overdue: day10(r.sow_by) < today || undefined })),
      pack: past ? undefined : { crops_g: (p.crops ?? []).map((c) => `${c.name} ${c.grams} g`).join(', '), products: (p.products ?? []).map((x) => `${x.qty} ${x.name}`).join(', '), packaging: (p.packaging ?? []).map((x) => `${x.qty} ${x.name}`).join(', '), ticked: p.ticks?.length, no_items: p.missing, no_contents: p.unknown, unconfirmed: p.estimates },
      time_off: (breaks.items ?? []).filter((b) => d >= b.first_day && d <= b.last_day),
      harvested: harvests?.harvests.filter((h) => day10(h.harvested_on) === d).map((h) => ({ crop: h.crop_name, trays: h.trays, yield_g: h.yield_g, batch: h.planting_id })),
      sown: plantings?.plantings.filter((x) => day10(x.sown_on) === d).map((x) => ({ crop: x.crop_name, trays: x.trays, batch: x.id })),
    })
  },

  async get_orders(a, { get, today }) {
    if (a.order_id) {
      const { order } = await get(`/api/orders/${a.order_id}`)
      return slim({ ...orderRow(order), lines: order.lines.map((l) => ({ line_id: l.id, name: l.name, unit: l.unit, ordered: l.qty_ordered, delivered: l.qty_delivered, returned: l.qty_returned, sold_at_shop: l.shop_sold, unit_price: l.unit_price, line_total: l.line_total, notes: l.notes })), payments: order.payments })
    }
    let customer
    if (a.customer) {
      const { items: all } = await get('/api/customers')
      const r = one(all, a.customer, 'customer'); if (r.answer) return r.answer
      customer = r.it
    }
    if (a.unpaid) {                                           // the Owed page's list: delivered and not fully paid
      const owed = (await get('/api/receivables')).items.filter((o) => (!customer || o.customer_id === customer.id) && (!a.from || o.delivery_date >= a.from) && (!a.to || o.delivery_date <= a.to))
      return { customer: customer?.name, count: owed.length, owed: sum(owed, (o) => o.balance_owed), orders: capped(owed.map((o) => slim({ order_id: o.id, customer: o.customer_name, delivered: o.delivery_date, due: o.due_on, total: o.total, paid: o.amount_paid, owed: o.balance_owed, days_overdue: o.days_overdue, invoice: o.invoice_ref }))) }
    }
    const from = a.from || addDays(today, -7), to = a.to || addDays(today, 14)
    const { orders } = await get('/api/orders', { lines: 'true', customer_id: customer?.id, status: a.status, from, to })
    const rows = orders.slice().reverse().map(orderRow)
    let planned = []
    if (!a.status && to >= today) {
      const pf = from && from > today ? from : today, pt = addDays(pf, 61) < to ? addDays(pf, 61) : to
      planned = (await get('/api/orders/planned', { from: pf, to: pt })).planned.filter((x) => !customer || x.customer_id === customer.id)
        .map((x) => slim({ customer: x.customer_name, delivery_date: x.delivery_date, items: items(x.lines), total: x.total, note: 'standing order, not made into an order yet' }))
    }
    return { from, to, customer: customer?.name, count: orders.length, total: sum(orders, (o) => o.total), owed: sum(orders, (o) => o.balance_owed), orders: capped(rows), ...(planned.length ? { standing_still_to_come: capped(planned, 30) } : {}) }
  },

  async get_customer({ customer }, { get, today }) {
    const [{ items: all }, summary, products] = await Promise.all([get('/api/customers'), get('/api/customers/summary'), get('/api/products', { one_off: 'true' })])
    const r = one(all, customer, 'customer'); if (r.answer) return r.answer
    const c = r.it
    const pname = new Map((await get('/api/products')).items.concat(products.items).map((p) => [p.id, p.name]))
    const [rota, prices, recent, owed, shop] = await Promise.all([
      get('/api/rota', { customer_id: c.id }), get('/api/product-prices', { customer_id: c.id }),
      get('/api/orders', { customer_id: c.id, lines: 'true', from: addDays(today, -56), to: addDays(today, 28) }), get('/api/receivables'),
      c.customer_type === 'farm_shop' ? get(`/api/shops/${c.id}`).catch(() => null) : null,
    ])
    const s = summary.customers.find((x) => x.customer_id === c.id) ?? {}
    const days = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    const unpaid = owed.items.filter((o) => o.customer_id === c.id)
    return slim({
      ...c, totals: { orders: s.orders, total_sold: s.total_sold, owed: s.balance_owed, last_delivery: s.last_delivery, oldest_unpaid: s.oldest_unpaid_delivery },
      standing_orders: rota.items.filter((x) => !x.valid_to || x.valid_to >= today).map((x) => ({ id: x.id, day: days[x.weekday], qty: x.qty, unit: x.unit, product: pname.get(x.product_id), how_often: x.cycle, from: x.valid_from, to: x.valid_to, notes: x.notes })),
      their_prices: prices.items.filter((x) => !x.valid_to || x.valid_to >= today).map((x) => ({ product: pname.get(x.product_id), price: x.unit_price, from: x.valid_from, to: x.valid_to })),
      unpaid_orders: unpaid.map((o) => ({ order_id: o.id, delivered: o.delivery_date, owed: o.balance_owed, days_overdue: o.days_overdue, invoice: o.invoice_ref })),
      orders_last_8_weeks_and_next_4: recent.orders.slice().reverse().map(orderRow),
      shop: shop ? slim(shop) : undefined,
    })
  },

  async find_customers(a, { get }) {
    const [{ items: all }, summary] = await Promise.all([get('/api/customers'), get('/api/customers/summary')])
    const s = new Map(summary.customers.map((x) => [x.customer_id, x]))
    let rows = all.map((c) => ({ c, s: s.get(c.id) ?? {} }))
    if (a.text) { const w = norm(a.text).split(' '); rows = rows.filter(({ c }) => { const t = norm([c.name, c.town, c.contact_name, c.postcode, c.notes].join(' ')); return w.every((p) => t.includes(p)) }) }
    if (a.stage) rows = rows.filter(({ c }) => c.stage === a.stage)
    if (a.type) rows = rows.filter(({ c }) => c.customer_type === a.type)
    if (a.active != null) rows = rows.filter(({ c }) => c.active === a.active)
    if (a.standing != null) rows = rows.filter(({ c }) => (c.order_pattern === 'standing') === a.standing)
    if (a.owes) rows = rows.filter(({ s: x }) => x.balance_owed > 0)
    if (a.no_order_since) rows = rows.filter(({ s: x }) => x.last_delivery && x.last_delivery < a.no_order_since)
    const by = { total_sold: (x) => -(x.s.total_sold ?? 0), owed: (x) => -(x.s.balance_owed ?? 0), last_delivery: (x) => -(Date.parse(x.s.last_delivery ?? 0) || 0) }[a.sort]
    rows.sort((x, y) => (by ? by(x) - by(y) : 0) || x.c.name.localeCompare(y.c.name))
    return capped(rows.map(({ c, s: x }) => slim({ id: c.id, name: c.name, stage: c.stage, type: c.customer_type, town: c.town, active: c.active, standing: c.order_pattern === 'standing', orders: x.orders, total_sold: x.total_sold, owed: x.balance_owed || undefined, last_delivery: x.last_delivery, notes: c.notes?.slice(0, 120) })))
  },

  async get_trays({ crop, include_finished }, { get, today }) {
    const [plantings, guide, forecast, plan] = await Promise.all([get('/api/plantings'), get('/api/guide'), get('/api/forecast'), get('/api/harvest-plan', { from: today, to: addDays(today, 13) })])
    const tagOf = weekTags(plantings.plantings, guide.guide, forecast.items ?? [])
    let list = plantings.plantings.filter((p) => p.trays_remaining > 0 || (include_finished && day10(p.sown_on) >= addDays(today, -42)))
    if (crop) list = match(list, crop, (p) => p.crop_name)
    const cuts = new Map()
    for (const d of plan.days ?? []) for (const i of d.items) for (const part of i.parts ?? []) {
      if (part.trays > 0 || part.part_g > 0) cuts.set(part.planting_id, [...(cuts.get(part.planting_id) ?? []), `${d.date}: ${part.trays ? `${part.trays} trays` : ''}${part.part_g ? ` snip ${part.part_g} g` : ''}`.trim()])
    }
    return capped(list.map((p) => {
      const t = tagOf(p.crop_id, p.sown_on, p.expected_harvest_on)
      return slim({ batch: p.id, crop: p.crop_name, sown: day10(p.sown_on), trays: p.trays, left: p.trays_remaining, harvested: p.trays_harvested, thrown_away: p.trays_discarded, snipped_g: p.snipped_g, cut_from: p.opens_on, cut_by: p.final_on, tag: t ? `${t.colour} (${t.words})` : undefined, planned_cuts: cuts.get(p.id), held_from: p.held_from, seed_batch_number: p.seed_batch_ref, medium: p.medium, cost: p.total_cost, notes: p.notes })
    }))
  },

  async get_grow_history({ crop, from, to }, { get, today }) {
    from = from || addDays(today, -56); to = to || today
    const [harvests, discards, plantings] = await Promise.all([get('/api/harvests'), get('/api/discards'), get('/api/plantings')])
    const inRange = (d) => day10(d) >= from && day10(d) <= to
    let h = harvests.harvests.filter((x) => inRange(x.harvested_on)), l = discards.discards.filter((x) => inRange(x.discarded_on)), s = plantings.plantings.filter((x) => inRange(x.sown_on))
    if (crop) { const f = (x) => x.crop_name; h = match(h, crop, f); l = match(l, crop, f); s = match(s, crop, f) }
    const crops = new Map()
    const row = (n) => crops.get(n) ?? crops.set(n, { crop: n, trays_sown: 0, trays_cut: 0, grams: 0, weighed_trays: 0, trays_lost: 0 }).get(n)
    for (const x of s) row(x.crop_name).trays_sown += x.trays
    for (const x of h) { const r = row(x.crop_name); r.trays_cut += x.trays; if (x.yield_g) { r.grams += x.yield_g; r.weighed_trays += x.weighed_trays ?? x.trays } }
    for (const x of l) row(x.crop_name).trays_lost += x.trays
    for (const r of crops.values()) r.g_per_weighed_tray = r.weighed_trays ? Math.round(r.grams / r.weighed_trays) : undefined
    return slim({ from, to, by_crop: [...crops.values()], sowings: capped(s.map((x) => ({ day: day10(x.sown_on), crop: x.crop_name, trays: x.trays, batch: x.id, seed_batch_number: x.seed_batch_ref }))), harvests: capped(h.map((x) => ({ day: day10(x.harvested_on), crop: x.crop_name, trays: x.trays, yield_g: x.yield_g, days_grown: x.days_to_harvest, automatic: x.automatic || undefined, batch: x.planting_id, notes: x.notes }))), losses: l })
  },

  async get_sow_plan({ from, to }, { get }) {
    const f = await get('/api/forecast', { from, to })
    return slim({ from: f.from, to: f.to, complete: f.complete, rows: f.items.map((r) => ({ crop: r.crop_name, sow_by: r.sow_by, trays_to_sow: r.trays_to_sow, trays_needed: r.trays_needed, already_sown: r.already_sown, spare_trays_used_instead: r.swap && { saves_trays: r.swap.trays, instead_use: r.swap.with.map((s) => `${s.grams} g spare ${s.crop_name}`).join(', '), or_instead: r.swap.or.map((s) => s.crop_name).join(' or ') || undefined }, too_late_to_sow_trays: r.too_late_trays, grams_needed: r.grams_needed, yield_g_per_tray: r.yield_g_per_tray, yield_is_estimate: r.yield_estimated || undefined, days_to_grow: r.days_to_harvest, for_deliveries: r.deliveries.map((d) => `${d.date}: ${d.grams} g`).join(', ') })), short: f.uncovered, cannot_grow: f.cannot_grow, missing: f.missing })
  },

  async get_packing({ from, to }, { get }) {
    const p = await get('/api/packing', { from, to })
    return slim({ from: p.from, to: p.to, days: p.days.map((d) => ({ date: d.date, complete: d.complete, drops: d.orders.map((o) => ({ order_id: o.id, customer: o.customer, status: o.status, items: items(o.lines) || 'no items written down', town: o.town, delivery_notes: o.delivery_notes })), crops_g: d.crops.map((c) => `${c.name} ${c.grams} g`).join(', '), products: d.products.map((x) => `${x.qty} ${x.name}`).join(', '), packaging: d.packaging.map((x) => `${x.qty} ${x.name}`).join(', '), ticked: d.ticks?.length, missed: d.missed, no_items: d.missing, no_contents: d.unknown, unconfirmed: d.estimates })) })
  },

  async get_products({ product, include_inactive }, { get, today }) {
    const [{ items: all }, costs] = await Promise.all([get('/api/products'), get('/api/products/costs')])
    const cost = new Map(costs.items.map((c) => [c.product_id, c]))
    const list = include_inactive || product ? all : all.filter((p) => p.active)
    const row = (p) => ({ id: p.id, name: p.name, active: p.active, only_for: p.only_for_name, contents: p.crops.map((c) => `${c.crop_name} ${c.grams} g`).join(', '), total_g: p.total_g, standard_price: p.default_price, cost_to_make: cost.get(p.id)?.unit_cost, cost_unknown_because: cost.get(p.id)?.missing, unpriced_for: p.unpriced, allergens: p.allergens, orders: p.used?.orders, coming: p.used?.coming, standing_orders: p.used?.standing })
    if (!product) return capped(list.map((p) => slim(row(p))))
    const r = one(all, product, 'product'); if (r.answer) return r.answer
    const prices = await get('/api/product-prices', { product_id: r.it.id })
    return slim({ ...row(r.it), description: r.it.description, notes: r.it.notes, packaging: r.it.packaging, customer_prices: r.it.customer_prices, price_history: prices.items.filter((x) => !x.valid_to || x.valid_to >= addDays(today, -365)) })
  },

  async get_crops({ crop }, { get }) {
    const [guide, crops, perTray] = await Promise.all([get('/api/guide'), get('/api/crops'), get('/api/costs/per-tray')])
    const info = new Map(crops.crops.map((c) => [c.id, c]))
    const tray = new Map(perTray.crops.map((c) => [c.crop_id, c]))
    const row = (g) => slim({ id: g.crop_id, name: g.name, growing: g.growing, category: g.category, seed_g_per_tray: g.seed_g_per_tray, soak_hours: g.soak_hours, blackout_days: g.blackout_days, days_to_grow: g.days_to_harvest, yield_g_per_tray_expected: g.est_yield_g_per_tray, medium: g.medium, sow_day: g.sow_day, logged: { seed_g_per_tray: g.logged_seed_g_per_tray, days_to_grow: g.logged_days_to_harvest, yield_g_per_tray: g.logged_yield_g_per_tray }, cost_per_tray: tray.get(g.crop_id)?.total_per_tray, allergens: info.get(g.crop_id)?.allergens, is_mix: info.get(g.crop_id)?.is_mix || undefined, notes: g.notes })
    if (!crop) return { note: 'Crops being grown. Name a crop for one not grown yet.', rows: guide.guide.filter((g) => g.growing).map(row) }
    const r = one(guide.guide, crop, 'crop'); if (r.answer) return r.answer
    const id = r.it.crop_id
    const [recipe, mix] = await Promise.all([get('/api/costs/recipes', { crop_id: id }), info.get(id)?.is_mix ? get(`/api/crops/${id}/mix`) : null])
    return slim({ ...row(r.it), seed_sources: info.get(id)?.seed_sources, allergen_notes: info.get(id)?.allergen_notes, cost_per_tray_detail: tray.get(id), tray_recipe: recipe.items.filter((x) => x.is_current).map((x) => `${x.item_name}: ${x.qty_per_tray} ${x.unit} (${x.cost_per_tray ?? '?'})`), mix })
  },

  async get_seed({ crop, include_used_up }, { get }) {
    let list = (await get('/api/seed-batches')).batches
    if (!include_used_up) list = list.filter((b) => b.left_g > 0)
    if (crop) list = match(list, crop, (b) => b.crop_name)
    return capped(list.map((b) => slim({ id: b.id, batch_number: b.batch_ref, crop: b.crop_name, variety: b.variety, supplier: b.supplier, bought_on: b.purchased_on, bought_g: b.bought_g, cost: b.cost, used_g: b.used_g, left_g: b.left_g, trays_left: b.trays_left, seed_g_per_tray: b.seed_g_per_tray, status: b.status, started: b.start_used_on, finished: b.end_used_on, last_weighed: b.weighed_on, notes: b.notes })))
  },

  async get_money({ period, from, to, owed_detail }, { get, today }) {
    const q = from || to ? { from, to } : { period: period || 'month' }
    const [profit, weeks, owed] = await Promise.all([get('/api/profit', q), get('/api/profit/weeks', { weeks: 8 }), get('/api/receivables')])
    const sales = await get('/api/sales/customers', { from: profit.from, to: profit.to > today ? today : profit.to })
    const byCustomer = new Map()
    for (const r of sales.rows) { const c = byCustomer.get(r.customer_name) ?? { customer: r.customer_name, orders: 0, revenue: 0 }; c.orders += r.orders; c.revenue += r.revenue; byCustomer.set(r.customer_name, c) }
    const weekly = await get('/api/sales/weekly', { from: profit.from, to: profit.to > today ? today : profit.to })
    const byProduct = new Map()
    for (const w of weekly.weeks) for (const p of w.products ?? []) { const x = byProduct.get(p.product_name) ?? { product: p.product_name, sold: 0, revenue: 0 }; x.sold += p.items_sold ?? 0; x.revenue += p.revenue ?? 0; byProduct.set(p.product_name, x) }
    const owedBy = new Map()
    for (const o of owed.items) { const c = owedBy.get(o.customer_name) ?? { customer: o.customer_name, owed: 0, orders: 0, oldest_days_overdue: 0 }; c.owed += o.balance_owed; c.orders += 1; c.oldest_days_overdue = Math.max(c.oldest_days_overdue, o.days_overdue ?? 0); owedBy.set(o.customer_name, c) }
    return slim({
      period: profit, last_8_weeks: weeks.weeks.map((w) => ({ from: w.from, to: w.to, revenue: w.revenue, orders: w.orders, cash_in: w.cash_received, costs: w.costs?.total ?? w.costs, profit: w.profit })),
      top_customers: [...byCustomer.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 15), top_products: [...byProduct.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 15),
      owed: { total: owed.total_owed, orders: owed.count, by_customer: [...owedBy.values()].sort((a, b) => b.owed - a.owed), ...(owed_detail ? { unpaid_orders: capped(owed.items.map((o) => ({ order_id: o.id, customer: o.customer_name, delivered: o.delivery_date, due: o.due_on, owed: o.balance_owed, days_overdue: o.days_overdue, invoice: o.invoice_ref }))) } : {}) },
    })
  },

  async get_costs({ kind = 'summary', from, to }, { get, today }) {
    if (kind === 'summary') {
      const [perTray, settings, items] = await Promise.all([get('/api/costs/per-tray'), get('/api/costs/settings'), get('/api/costs/items', { archived: 'false' })])
      return slim({ ...perTray, settings: settings.settings, items: items.items.map((i) => ({ id: i.id, name: i.name, kind: i.kind, category: i.category, unit: i.unit, unit_cost: i.unit_cost })) })
    }
    if (kind === 'items') return capped(slim((await get('/api/costs/items')).items))
    const { items: names } = await get('/api/costs/items')
    const nameOf = new Map(names.map((i) => [i.id, i.name]))
    if (kind === 'recipes') return capped(slim((await get('/api/costs/recipes')).items.filter((x) => x.is_current)))
    let list = (await get(`/api/costs/${kind}`)).items.map((x) => ({ what: nameOf.get(x.item_id), ...x }))
    if (kind === 'purchases') { const f = from || addDays(today, -56), t = to || today; list = list.filter((x) => day10(x.purchased_on) >= f && day10(x.purchased_on) <= t) }
    return capped(slim(list))
  },

  async get_trials({ status }, { get }) {
    let list = (await get('/api/experiments', { status })).items
    const results = await Promise.all(list.slice(0, 10).map((e) => get(`/api/experiments/${e.id}/results`).catch(() => null)))
    return capped(list.map((e, i) => slim({ ...e, results: results[i] ?? undefined })))
  },

  async get_setup(_a, { get }) {
    const [me, settings, moves, breaks] = await Promise.all([get('/api/onboarding'), get('/api/settings'), get('/api/day-moves'), get('/api/breaks')])
    return slim({ farm: me.farm, you: me.me, team: me.staff, settings: settings.settings, moved_working_days: moves.moves, time_off: breaks.items })
  },

  async analyse(a, { get, today }) {
    const from = a.from || addDays(today, -84), to = a.to || today
    const week = (d) => addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7))
    const keyOf = {
      customer: (r) => r.customer, product: (r) => r.product, crop: (r) => r.crop, week: (r) => `week of ${week(r.day)}`, month: (r) => r.day.slice(0, 7),
      weekday: (r) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][(new Date(`${r.day}T12:00:00Z`).getUTCDay() + 6) % 7], none: () => 'all',
    }[a.group_by]
    let rows
    if (a.records === 'sales') {
      const { orders } = await get('/api/orders', { from, to, lines: 'true' })
      rows = orders.filter((o) => o.status === 'delivered' || o.status === 'confirmed').flatMap((o) => (o.lines.length ? o.lines : [{ name: '(no items)', qty_sold: 0, line_total: o.total }]).map((l) => ({
        day: day10(o.delivery_date), order: o.id, customer: o.customer_name, product: l.product_name ?? l.name, crop: l.crop_name ?? '(product)', qty: l.qty_sold ?? l.qty_ordered ?? 0, revenue: l.line_total ?? 0, cost: l.line_cost ?? 0, unpriced: l.unit_price == null && l.name !== '(no items)',
      })))
      if (a.group_by === 'crop') return { error: 'Sales are made of products, so group sales by product; for crops, use harvests or sowings.' }
    } else if (a.records === 'harvests') {
      rows = (await get('/api/harvests')).harvests.map((h) => ({ day: day10(h.harvested_on), crop: h.crop_name, trays: h.trays, grams: h.yield_g ?? 0, weighed: h.yield_g ? (h.weighed_trays ?? h.trays) : 0 }))
    } else if (a.records === 'sowings') {
      rows = (await get('/api/plantings')).plantings.map((p) => ({ day: day10(p.sown_on), crop: p.crop_name, trays: p.trays, cost: p.total_cost ?? 0 }))
    } else {
      rows = (await get('/api/discards')).discards.map((x) => ({ day: day10(x.discarded_on), crop: x.crop_name, trays: x.trays ?? 0 }))
    }
    if (!keyOf || (a.records !== 'sales' && ['customer', 'product'].includes(a.group_by))) return { error: `${a.records} cannot be grouped by ${a.group_by}.` }
    rows = rows.filter((r) => r.day >= from && r.day <= to)
    if (a.customer) rows = match(rows, a.customer, (r) => r.customer)
    if (a.product) rows = match(rows, a.product, (r) => r.product)
    if (a.crop) rows = match(rows, a.crop, (r) => r.crop)
    const groups = new Map()
    for (const r of rows) {
      const k = keyOf(r)
      const g = groups.get(k) ?? groups.set(k, { [a.group_by]: k, orders: new Set(), qty: 0, revenue: 0, cost: 0, trays: 0, grams: 0, weighed: 0, unpriced_lines: 0 }).get(k)
      if (r.order) g.orders.add(r.order)
      for (const f of ['qty', 'revenue', 'cost', 'trays', 'grams', 'weighed']) g[f] += r[f] ?? 0
      if (r.unpriced) g.unpriced_lines += 1
    }
    const out = [...groups.values()].map((g) => {
      if (a.records === 'sales') return slim({ [a.group_by]: g[a.group_by], orders: g.orders.size, qty: g.qty, revenue: g.revenue, cost: g.cost || undefined, profit: g.cost ? g.revenue - g.cost : undefined, unpriced_lines: g.unpriced_lines || undefined })
      return slim({ [a.group_by]: g[a.group_by], trays: g.trays, grams: g.grams || undefined, g_per_weighed_tray: g.weighed ? Math.round(g.grams / g.weighed) : undefined, cost: g.cost || undefined })
    })
    const main = a.records === 'sales' ? 'revenue' : 'trays'
    out.sort(['week', 'month'].includes(a.group_by) ? (x, y) => String(x[a.group_by]).localeCompare(String(y[a.group_by])) : (x, y) => (y[main] ?? 0) - (x[main] ?? 0))
    return { records: a.records, from, to, rows_counted: rows.length, ...(a.records === 'sales' ? { note: 'Delivered and confirmed orders. Revenue is the line totals; lines with no price count as 0.' } : {}), groups: capped(out) }
  },
}

export async function runToolData(name, args, ctx) {
  const fn = Object.hasOwn(lookups, name) ? lookups[name] : null
  if (!fn) return { error: `There is no tool called ${name}.` }
  try {
    return await fn(args && typeof args === 'object' ? args : {}, ctx)
  } catch (e) {
    return { error: e.message }
  }
}

/** Legacy lookup interface used by the lookup tests. */
export async function runTool(name, args, ctx) {
  const text = JSON.stringify(await runToolData(name, args, ctx))
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS)} … [cut short: too long. Ask a narrower question, for example fewer days or one customer.]` : text
}
