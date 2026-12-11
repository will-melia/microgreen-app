import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { upToDate } from './automatic.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, id, text } from './input.js'
import { isoDow, todayIso } from './dates.js'
import { inBreak } from './breaks.js'

// Packing list: for each delivery day, how many grams of every green to cut, what goes in each box, the packaging needed, and
// who gets what. Worked out from the orders themselves and each product's contents (a box can hold several greens). Nothing is stored.
// (The two things that are kept are the ticks on the checklist and the order you drive the stops in.)
// A day's totals only cover what is written down: `missing` names the drops with no items, `unknown` the things with no contents, and
// `complete` is false while there is either. `estimates` names the drops whose quantities nobody has confirmed (they are counted).
export const router = Router()
router.use(scoped)

const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const round1 = (n) => Math.round(n * 10) / 10

export async function packing(db, userId, from, to) {
  const { rows: orders } = await db.query(
    `select o.id, o.customer_id, o.delivery_date::text as date, o.status, o.notes, o.is_estimate, o.date_verified, o.booked_on::text as booked_on, c.name as customer, c.address_line1, c.town, c.postcode, c.phone, c.delivery_notes,
            o.shop_stock, o.shop_left, (o.status = 'confirmed' and o.break_choice is distinct from 'keep' and ${inBreak('o')}) as check_break
       from orders o join customers c on c.id = o.customer_id and c.user_id = o.user_id
      where o.user_id = $1 and o.status <> 'cancelled' and o.shop_bill_for is null and o.delivery_date between $2::date and $3::date
      order by o.delivery_date, c.name, o.id`, [userId, from, to])
  const { rows: lines } = await db.query(
    `select l.order_id, l.product_id, l.crop_id, coalesce(p.name, c.name) as name, coalesce(p.one_off, false) as one_off, l.unit, l.qty_ordered as qty, l.notes, pw.grams::float8 as pack_g
       from order_lines l
       join orders o on o.id = l.order_id and o.user_id = l.user_id
       left join products p on p.id = l.product_id and p.user_id = l.user_id
       left join crops c on c.id = l.crop_id
       left join pack_weights pw on pw.user_id = l.user_id and pw.crop_id = l.crop_id and pw.unit = l.unit
      where l.user_id = $1 and o.status <> 'cancelled' and o.shop_bill_for is null and o.delivery_date between $2::date and $3::date and l.unit <> 'receipt'
      order by coalesce(p.name, c.name), l.id`, [userId, from, to])
  const { rows: contents } = await db.query(
    'select pc.product_id, pc.crop_id, c.name, pc.grams::float8 as grams from product_crops pc join crops c on c.id = pc.crop_id where pc.user_id = $1 order by pc.grams desc, c.name', [userId])
  const { rows: packaging } = await db.query(
    `select pk.product_id, pk.item_id, i.name, i.unit, pk.qty::float8 as qty from product_packaging pk
       join cost_items i on i.id = pk.item_id and i.user_id = pk.user_id where pk.user_id = $1 order by i.name`, [userId])
  const { rows: mixes } = await db.query(
    'select m.mix_crop_id, m.component_crop_id as crop_id, c.name, m.share_pct::float8 as pct from mix_components m join crops c on c.id = m.component_crop_id where m.user_id = $1', [userId])
  const group = (rows, key) => { const m = new Map(); for (const r of rows) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r) } return m }
  const linesOf = group(lines, 'order_id'), cropsOf = group(contents, 'product_id'), packOf = group(packaging, 'product_id'), mixOf = group(mixes, 'mix_crop_id')
  // a mix is cut as its parts, so it is split by weight; a mix with no recipe is shown under its own name
  const split = (c) => {
    const parts = mixOf.get(c.crop_id)
    if (!parts) return [c]
    const total = parts.reduce((a, p) => a + p.pct, 0)
    return parts.map((p) => ({ crop_id: p.crop_id, name: p.name, grams: (c.grams * p.pct) / total }))
  }
  const { rows: missed } = await db.query(
    `select o.id, o.delivery_date::text as date, c.name as customer from orders o join customers c on c.id = o.customer_id and c.user_id = o.user_id
      where o.user_id = $1 and o.missed_at is not null and o.delivery_date between $2::date and $3::date order by c.name`, [userId, from, to])
  const { rows: ticks } = await db.query(
    'select day::text as date, item, seen, label from pack_ticks where user_id = $1 and day between $2::date and $3::date order by ticked_at, item', [userId, from, to])
  const { rows: stops } = await db.query('select weekday, customer_id, position from run_stops where user_id = $1', [userId])
  const position = new Map(stops.map((s) => [`${s.weekday}|${s.customer_id}`, s.position]))
  const days = new Map()
  const day = (d) => days.get(d) ?? days.set(d, { date: d, orders: [], missed: [], ticks: [], crops: new Map(), products: new Map(), packaging: new Map(), unknown: new Set() }).get(d)
  for (const m of missed) day(m.date).missed.push({ id: m.id, customer: m.customer })
  for (const { date: d, ...t } of ticks) day(d).ticks.push(t)
  for (const o of orders) {
    const D = day(o.date)
    const out = { ...o, lines: [] }
    for (const l of linesOf.get(o.id) ?? []) {
      const inUnit = l.product_id != null
        ? (cropsOf.get(l.product_id) ?? []).map((c) => ({ crop_id: c.crop_id, name: c.name, grams: c.grams }))
        : l.pack_g != null ? [{ crop_id: l.crop_id, name: l.name, grams: l.pack_g }] : []
      if (!inUnit.length && !l.one_off) D.unknown.add(l.name)       // a one-off can be left empty: it may not be greens at all
      out.lines.push({ name: l.name, qty: l.qty, unit: l.unit, notes: l.notes, contents: inUnit })
      const key = l.product_id != null ? `p${l.product_id}` : `c${l.crop_id}|${l.unit}`
      const P = D.products.get(key) ?? { key, name: l.name, qty: 0, contents: inUnit }
      P.qty += l.qty
      D.products.set(key, P)
      for (const c of inUnit.flatMap(split)) {
        const C = D.crops.get(c.crop_id) ?? { crop_id: c.crop_id, name: c.name, grams: 0 }
        C.grams += c.grams * l.qty
        D.crops.set(c.crop_id, C)
      }
      for (const k of l.product_id != null ? packOf.get(l.product_id) ?? [] : []) {
        const K = D.packaging.get(k.item_id) ?? { item_id: k.item_id, name: k.name, unit: k.unit, qty: 0 }
        K.qty += k.qty * l.qty
        D.packaging.set(k.item_id, K)
      }
    }
    // what the line says now: a tick made when it said something else is shown as changed
    out.item = `o${o.id}`
    out.seen = out.lines.map((l) => `${l.qty} ${l.name}`).join(', ')
    D.orders.push(out)
  }
  const byName = (a, b) => a.name.localeCompare(b.name)
  // the order you drive them in, saved for that weekday; anyone not placed yet follows, by name
  const run = (date) => (a, b) => (position.get(`${isoDow(date)}|${a.customer_id}`) ?? 1e9) - (position.get(`${isoDow(date)}|${b.customer_id}`) ?? 1e9) || a.customer.localeCompare(b.customer) || a.id - b.id
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((D) => ({
    ...D,
    orders: D.orders.sort(run(D.date)),
    missing: D.orders.filter((o) => !o.lines.length).map((o) => o.customer),
    estimates: D.orders.filter((o) => o.is_estimate).map((o) => o.customer),
    complete: !D.unknown.size && D.orders.every((o) => o.lines.length),
    crops: [...D.crops.values()].map((c) => ({ ...c, grams: round1(c.grams), item: `c${c.crop_id}`, seen: `${round1(c.grams)} g` })).sort(byName),
    products: [...D.products.values()].map((p) => ({ ...p, item: p.key, seen: String(p.qty) })).sort(byName), packaging: [...D.packaging.values()].sort(byName), unknown: [...D.unknown].sort(),
  }))
}

router.get('/packing', upToDate, async (req, res) => {
  const from = req.query.from ? date(req.query.from, 'from') : todayIso()
  const to = req.query.to ? date(req.query.to, 'to') : addDays(from, 6)
  if (to < from) throw new HttpError(400, 'to cannot be before from.')
  if (addDays(from, 31) < to) throw new HttpError(400, 'Choose a range of a month or less.')
  res.json({ ok: true, from, to, days: await packing(req.db, req.auth.userId, from, to) })
})

// One line ticked or unticked. Each line is its own row, so two phones working down the list never overwrite each other.
router.post('/packing/tick', async (req, res) => {
  const b = body(req)
  const day = date(b.day, 'Day')
  const item = text(b.item, 'Line', 80)
  if (!item) throw new HttpError(400, 'Which line?')
  if (bool(b.on, 'Ticked')) {
    await req.db.query(
      `insert into pack_ticks (user_id, day, item, seen, label) values ($1,$2,$3,$4,$5)
       on conflict (user_id, day, item) do update set seen = excluded.seen, label = excluded.label, ticked_at = now()`,
      [req.auth.userId, day, item, text(b.seen, 'Line', 4000) ?? '', text(b.label, 'Line', 200) ?? ''])
  } else await req.db.query('delete from pack_ticks where user_id = $1 and day = $2 and item = $3', [req.auth.userId, day, item])
  res.json({ ok: true })
})

/**
 * The new order of the stops shown for a day, kept for that weekday. No delivery date is touched. Customers not on today's run (every other week,
 * say) keep their place next to whoever they followed.
 */
router.put('/packing/stops', async (req, res) => {
  const b = body(req)
  const weekday = isoDow(date(b.day, 'Day'))
  if (!Array.isArray(b.customers) || !b.customers.length || b.customers.length > 500) throw new HttpError(400, 'The list of stops is empty or too long.')
  const shown = [...new Set(b.customers.map((x) => id(x, 'customer')))]
  const uid = req.auth.userId
  await req.db.tx(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('stops:' || $1))", [uid])
    const { rows: own } = await c.query('select id from customers where user_id = $1 and id = any($2::bigint[])', [uid, shown])
    if (own.length !== shown.length) throw new HttpError(404, 'Customer not found.')
    const { rows: had } = await c.query('select customer_id from run_stops where user_id = $1 and weekday = $2 order by position, customer_id', [uid, weekday])
    const next = [...shown]
    had.forEach(({ customer_id: cid }, i) => {
      if (next.includes(cid)) return
      const before = had.slice(0, i).map((h) => h.customer_id).reverse().find((x) => next.includes(x))
      next.splice(before == null ? 0 : next.indexOf(before) + 1, 0, cid)
    })
    await c.query('delete from run_stops where user_id = $1 and weekday = $2', [uid, weekday])
    for (const [position, cid] of next.entries()) await c.query('insert into run_stops (user_id, weekday, customer_id, position) values ($1,$2,$3,$4)', [uid, weekday, cid, position])
  })
  res.json({ ok: true })
})
