import { addDays, isoDow } from '../dates.js'
import { dueDeliveries } from '../rota.js'

const money = (amount) => Math.round(amount * 100) / 100
export const mondayOf = (date) => addDays(date, 1 - isoDow(date))

// Same rota and prices as Orders. A cancelled or moved order still consumes its
// original slot. Never put a hypothetical delivery into the orders ledger.
export async function scheduled(db, uid, from, through) {
  const [due, { rows }] = await Promise.all([
    dueDeliveries(db, from, through),
    db.query(`select o.customer_id, o.delivery_date::text, o.rota_date::text, o.status, o.source,
          o.shop_stock, o.is_estimate, t.total::float8 as amount
        from orders o join order_totals t on t.user_id=o.user_id and t.order_id=o.id
       where o.user_id=$1 and o.shop_bill_for is null and
        (o.delivery_date between $2::date and $3::date or (o.source='rota' and o.rota_date between $2::date and $3::date))
       order by o.delivery_date, o.id`, [uid, from, through]),
  ])
  const result = []
  for (const o of rows) {
    if (o.source === 'rota') due.delete(o.customer_id + '|' + o.rota_date)
    if ((o.is_estimate && o.source !== 'rota') || o.delivery_date < from || o.delivery_date > through) continue
    result.push({ customer_id: o.customer_id, delivery_date: o.delivery_date, status: o.status, source: o.source,
      amount: o.status === 'cancelled' || o.shop_stock || (o.status === 'draft' && !o.is_estimate) ? null : o.amount, stock: o.shop_stock })
  }
  for (const d of due.values()) {
    const lines = [...d.lines.values()]
    result.push({ customer_id: d.customer_id, delivery_date: d.day, status: 'standing', source: 'rota',
      amount: lines.some((l) => l.price == null) ? null : money(lines.reduce((s, l) => s + l.price * l.qty, 0)) })
  }
  return result
}

export function comparison(sales) {
  const values = sales.farm.weekly.map((pair) => pair?.[0]).filter(Number.isFinite)
  const total = money(values.reduce((s, v) => s + v, 0))
  return { currency: sales.currency, from: sales.week_starts[0], through: addDays(sales.current_week.from, -1),
    recorded_weeks: values.length, total: values.length ? total : null, average: values.length ? money(total / values.length) : null,
    low: values.length ? Math.min(...values) : null, high: values.length ? Math.max(...values) : null }
}

export function orderLikelihood(pattern, week) {
  if (!pattern) return 'unknown'
  if (pattern.source === 'rota') return 'check rota'
  if (pattern.due_weeks && !pattern.due_weeks.includes(week)) return 'off cycle'
  return pattern.likelihood
}

// A farm-wide check after combining all customers. Use only visible predictions,
// after edits, cancellations, crop horizons, moves and real order replacement.
export async function weeklyOutlook(db, uid, sales, inputs, from, through, predictions, partialWeeks = new Set()) {
  const baseline = comparison(sales)
  const [bookings, { rows }] = await Promise.all([
    scheduled(db, uid, from, through),
    db.query(`select customer_id, delivery_date::text, product_id, qty,
        (qty * price_for_product(customer_id,product_id,delivery_date))::float8 as amount
      from jsonb_to_recordset($1::jsonb) p(customer_id bigint, delivery_date date, product_id bigint, qty int)
      where app_user()=$2 order by delivery_date,customer_id,product_id`, [JSON.stringify(predictions), uid]),
  ])
  const byId = new Map(inputs.customers.map((c) => [c.id, c]))
  const weeks = []
  for (let week = mondayOf(from); week <= through; week = addDays(week, 7)) {
    const end = addDays(week, 6)
    const inWeek = (o) => o.delivery_date >= week && o.delivery_date <= end
    const orders = bookings.filter(inWeek)
    const forecast = rows.filter(inWeek)
    const present = orders.filter((o) => o.status !== 'cancelled')
    const coverage = new Set([...present, ...forecast].map((o) => o.customer_id))
    // Flag regular buyers without enough item or weekday evidence for a safe
    // automatic estimate. Never create demand just to fill a revenue gap.
    const missing = []
    const likelihood = {}
    for (const c of inputs.customers) {
      const id = c.id
      const ordersFor = orders.filter((o) => o.customer_id === id)
      const order = ordersFor.find((o) => o.status !== 'cancelled')
      const away = inputs.breaks.some((b) => b.delivering && (!b.customer_id || b.customer_id === id)
        && b.first_day <= end && b.last_day >= week)
      likelihood[id] = order?.status ?? (coverage.has(id) ? 'predicted' : ordersFor.length ? 'cancelled'
        : away ? 'break overlaps week' : inputs.edits.some((e) => e.customer_id === id && inWeek(e)) ? 'owner edit'
          : c.standing?.length && c.order_pattern === 'standing' ? 'not scheduled' : orderLikelihood(c.visit_pattern, week))
    }
    if (week >= from && end <= through && !partialWeeks.has(week)) {
      for (const c of sales.customers) {
        const customer = byId.get(c.customer_id)
        if (!customer || customer.standing?.length || !['likely', 'possible', 'unknown', 'insufficient history'].includes(likelihood[customer.id])) continue
        const cycle = customer.visit_pattern?.interval_days
        // Use the customer's own cycle. A fortnightly buyer normally orders
        // in at most half of the recorded weeks.
        const frequent = baseline.recorded_weeks >= 3 && c.weekly.filter((pair) => pair?.[0] > 0).length >= Math.ceil(0.8 * baseline.recorded_weeks)
        if (!cycle && !frequent) continue
        missing.push(customer.name)
      }
    }
    const types = {}
    for (const id of coverage) {
      const type = byId.get(id)?.customer_type ?? 'other'
      types[type] = (types[type] ?? 0) + 1
    }
    const sum = (items) => money(items.reduce((s, o) => s + (o.amount ?? 0), 0))
    const booked = sum(present.filter((o) => ['confirmed', 'delivered'].includes(o.status)))
    const draft = sum(present.filter((o) => o.status === 'draft'))
    const standing = sum(present.filter((o) => o.status === 'standing'))
    const predicted = sum(forecast)
    const projected = money(booked + draft + standing + predicted)
    const unpriced = [...present, ...forecast].filter((o) => o.amount == null && !o.stock).length
    const stock_drops = present.filter((o) => o.stock).length
    const partial = week < from || end > through || partialWeeks.has(week)
    const check = partial ? 'partial' : unpriced || stock_drops ? 'incomplete' : baseline.recorded_weeks < 3 ? 'limited history'
      : projected < baseline.low ? 'below range' : projected > baseline.high ? 'above range' : 'within range'
    weeks.push({ week, through: end, from: week < from ? from : week, to: end > through ? through : end, booked, draft, standing, predicted, projected, unpriced, stock_drops,
      check, likelihood, regulars_to_review: missing, difference: baseline.average == null || partial || unpriced || stock_drops ? null : money(projected - baseline.average), customers_by_type: types })
  }
  return { baseline, weeks, bookings }
}
