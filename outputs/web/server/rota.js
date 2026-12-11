// Turning standing orders into orders. Used by the automatic step (automatic.js) and by POST /orders/generate.
import { logLineCost } from './snapshots.js'
import { breakOn, loadBreaks } from './breaks.js'

export const PRODUCT_UNIT = 'each'
import { todayIso } from './dates.js'
export { todayIso }
export const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const keyOf = (l) => (l.product_id != null ? `p${l.product_id}` : `c${l.crop_id}`)

/**
 * What the standing orders say should be delivered between two days, one entry per customer and day, each line with the price that applies
 * to that customer on that day (null when there is none). Two lines for the same thing on one day are added up.
 */
export async function dueDeliveries(c, from, to, customerId = null) {
  const { rows } = await c.query(
    `select g.d::date::text as day, r.customer_id, r.crop_id, r.product_id, r.qty, r.unit, cr.cycle,
            (case when r.product_id is not null then price_for_product(r.customer_id, r.product_id, g.d::date)
                  else price_for(r.customer_id, r.crop_id, r.unit, g.d::date) end)::float8 as price
       from generate_series($1::date, $2::date, interval '1 day') as g(d) cross join lateral rota_due(g.d::date) r
       join customer_rota cr on cr.id = r.rota_id
      where $3::bigint is null or r.customer_id = $3
      order by g.d, r.customer_id, r.rota_id`, [from, to, customerId])
  const out = new Map()
  for (const r of rows) {
    const k = `${r.customer_id}|${r.day}`
    const D = out.get(k) ?? { key: k, customer_id: r.customer_id, day: r.day, lines: new Map(), notes: [], cycles: new Set() }
    out.set(k, D)
    D.cycles.add(r.cycle)
    const unit = r.product_id != null ? PRODUCT_UNIT : r.unit
    const same = D.lines.get(keyOf(r))
    if (!same) D.lines.set(keyOf(r), { product_id: r.product_id, crop_id: r.crop_id, qty: r.qty, unit, price: r.price, cycle: r.cycle })
    else if (same.unit === unit) same.qty += r.qty
    else D.notes.push(`crop ${r.crop_id} has standing orders in two different units on ${r.day}; only ${same.unit} was ordered`)
  }
  return out
}

async function addLine(c, userId, orderId, l) {
  const { rows: [n] } = await c.query(
    'insert into order_lines (user_id, order_id, product_id, crop_id, qty_ordered, unit, unit_price) values ($1,$2,$3,$4,$5,$6,$7) returning id',
    [userId, orderId, l.product_id, l.crop_id, l.qty, l.unit, l.price ?? 0])
  await logLineCost(c, userId, n.id)
}

/**
 * Make the order for one standing delivery. Returns null when that day already has one. A line with no price gets price 0 and the order is
 * kept as a draft until there is one: a price is never invented.
 */
export async function makeRotaOrder(c, userId, due) {
  const today = todayIso()
  const { rows: [o] } = await c.query(
    `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, follows_rota)
     values ($1,$2,$3,$4,'rota',$5,true) on conflict (user_id, customer_id, rota_date) where source = 'rota' do nothing returning id`,
    [userId, due.customer_id, due.day < today ? due.day : today, due.day, [...due.lines.values()].some((l) => l.price == null) ? 'draft' : 'confirmed'])
  if (!o) return null
  const unpriced = [...due.lines.values()].filter((l) => l.price == null)
  for (const l of due.lines.values()) await addLine(c, userId, o.id, l)
  return {
    id: o.id, customer_id: due.customer_id, delivery_date: due.day, status: unpriced.length ? 'draft' : 'confirmed',
    missing_prices: unpriced.filter((l) => l.product_id == null).map((l) => l.crop_id),
    missing_product_prices: unpriced.filter((l) => l.product_id != null).map((l) => l.product_id), notes: due.notes,
  }
}

/** How far ahead standing orders are made into real orders. Further ahead they are only shown (GET /orders/planned), never written. */
export const DAYS_AHEAD = 28
const LOOK_FAR = 400                       // an untouched order made further ahead than this is left alone

/**
 * Keep the next four weeks of orders in step with the standing orders: make the ones that are missing, and bring the ones nobody has touched
 * up to date with a changed quantity, product or price. An untouched order made for a day further ahead (made by "change only this one"
 * and then left alone) is kept in step too, and goes if its standing delivery goes. An order you edited, invoiced, were paid for, delivered or cancelled is left alone.
 */
export async function keepRotaOrders(c, userId) {
  const from = todayIso(), to = addDays(from, DAYS_AHEAD - 1)
  const { rows: have } = await c.query(
    `select o.id, o.customer_id, o.rota_date::text as day, o.delivery_date::text as delivery_date, o.status, o.follows_rota,
            o.delivery_charge::float8 as delivery_charge, o.notes,
            o.status in ('draft','confirmed') and o.invoice_ref is null
              and not exists (select 1 from order_payments p where p.order_id = o.id and p.user_id = o.user_id) as open,
            coalesce((select json_agg(json_build_object('id', l.id, 'product_id', l.product_id, 'crop_id', l.crop_id, 'qty', l.qty_ordered,
                                                        'unit', l.unit, 'price', l.unit_price::float8))
                        from order_lines l where l.order_id = o.id and l.user_id = o.user_id), '[]') as lines
       from orders o where o.user_id = $1 and o.source = 'rota' and o.rota_date >= $2::date and o.rota_date <= $3::date and o.follows_rota is not false`,
    [userId, from, addDays(from, LOOK_FAR)])
  const last = have.reduce((m, o) => (o.day > m ? o.day : m), to)
  const due = await dueDeliveries(c, from, last)
  const breaks = await loadBreaks(c, userId)
  let changed = 0
  for (const o of have) {
    if (!o.open) continue
    const want = due.get(`${o.customer_id}|${o.day}`)
    if (!want && breakOn(breaks, 'delivering', o.day, o.customer_id)) continue          // not due because of a break: it is set aside, not ended
    const byKey = new Map(o.lines.map((l) => [keyOf(l), l]))
    const same = want && byKey.size === want.lines.size && [...want.lines].every(([k, l]) => {
      const h = byKey.get(k)
      return h && h.qty === l.qty && h.unit === l.unit && (l.price == null ? o.status === 'draft' || h.price > 0 : h.price === l.price)
    })
    if (o.follows_rota == null) {                                     // made before the app kept track: in step = ours to keep, otherwise yours
      const mine = same && o.delivery_date === o.day && !o.delivery_charge && !o.notes
      await c.query('update orders set follows_rota = $3 where id = $1 and user_id = $2', [o.id, userId, !!mine])
      continue
    }
    if (!want) {                                                      // the standing order was ended: this delivery goes with it
      await c.query('delete from orders where id = $1 and user_id = $2', [o.id, userId])
      changed++
      continue
    }
    const priced = [...want.lines].every(([k, l]) => l.price != null || byKey.get(k)?.price > 0)
    const status = priced ? 'confirmed' : 'draft'
    if (same && o.status === status) continue
    for (const l of o.lines) if (!want.lines.has(keyOf(l))) await c.query('delete from order_lines where id = $1 and user_id = $2', [l.id, userId])
    for (const [k, l] of want.lines) {
      const h = byKey.get(k)
      if (!h) await addLine(c, userId, o.id, l)
      else await c.query('update order_lines set qty_ordered = $3, unit = $4, unit_price = $5 where id = $1 and user_id = $2', [h.id, userId, l.qty, l.unit, l.price ?? h.price])
    }
    if (o.status !== status) await c.query('update orders set status = $3 where id = $1 and user_id = $2', [o.id, userId, status])
    changed++
  }
  const { rows: any } = await c.query(
    `select customer_id, rota_date::text as day from orders where user_id = $1 and source = 'rota' and rota_date between $2::date and $3::date`, [userId, from, to])
  const made = new Set(any.map((o) => `${o.customer_id}|${o.day}`))
  for (const [k, d] of due) if (d.day <= to && !made.has(k) && (await makeRotaOrder(c, userId, d))) changed++
  return changed
}
