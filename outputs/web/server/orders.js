import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, date, f, id as idOf, int, num, oneOf, optDate, optId, text } from './input.js'
import { parseFields } from './crud.js'
import { forecastSettings, readPredictions } from './planting-forecast/store.js'
import { loadSettings } from './settings.js'
import { logLineCost, logPlantingCost } from './snapshots.js'
import { PRODUCT_UNIT, addDays, dueDeliveries, makeRotaOrder, todayIso } from './rota.js'
import { deliverOrder, upToDate } from './automatic.js'
import { writeLines } from './products.js'
import { inBreak } from './breaks.js'
import { leaveDrop } from './shops.js'

// Orders, their lines and payments, and generating orders from the standing-order rota. All per user (req.db).
//
// A customer with order_pattern 'random' orders when they feel like it: every order for them is typed in as a one-off
// (source 'ad_hoc') with its own quantities. Regular customers' orders are normally generated from the rota (source 'rota').
export const router = Router()
router.use(scoped)

const STATUSES = ['draft', 'confirmed', 'delivered', 'cancelled']
const pence = (n) => Math.round(n * 100) / 100

const ORDER_COLS = `t.order_id as id, t.customer_id, c.name as customer_name, t.delivery_date::text as delivery_date,
  o.moved_from::text as moved_from, o.is_estimate, o.date_verified, o.booked_on::text as booked_on, o.import_ref,
  o.missed_at, o.missed_note, o.held_status, o.break_choice, o.shop_stock, o.shop_left, o.shop_bill_for, (o.cut_crops is not null) as greens_cut,
  ${inBreak('o')} as in_break,
  o.order_date::text as order_date, t.source, t.status, o.invoice_ref, o.invoiced_on::text as invoiced_on, o.notes,
  t.lines_total::float8 as lines_total, t.delivery_charge::float8 as delivery_charge, t.total::float8 as total,
  t.amount_paid::float8 as amount_paid, t.balance_owed::float8 as balance_owed, t.last_paid_on::text as last_paid_on,
  coalesce(k.cost, 0)::float8 as cost, (t.total - coalesce(k.cost, 0))::float8 as profit, coalesce(k.unpriced, 0)::int as unpriced_lines`
// cost = what the lines cost AS LOGGED when they were added (order_lines.unit_cost), never recalculated from today's prices
const ORDER_FROM = `from order_totals t
  join orders o on o.id = t.order_id and o.user_id = t.user_id
  join customers c on c.id = t.customer_id and c.user_id = t.user_id
  left join lateral (select sum(line_cost) as cost, count(*) filter (where unit_cost is null and qty_sold > 0) as unpriced
                       from order_lines where order_id = t.order_id and user_id = t.user_id) k on true`
const LINE_COLS = `l.id, l.product_id, pr.name as product_name, coalesce(pr.one_off, false) as one_off, l.crop_id, c.name as crop_name, coalesce(pr.name, c.name) as name, l.unit, l.qty_ordered, l.qty_delivered, l.qty_returned, l.qty_sold, l.shop_sold,
  l.unit_price::float8 as unit_price, l.line_total::float8 as line_total, l.notes,
  l.unit_cost::float8 as unit_cost, l.line_cost::float8 as line_cost, (l.line_total - l.line_cost)::float8 as line_profit,
  l.cost_logged_at, l.cost_snapshot`

// ---- list / read ---------------------------------------------------------------------------
// The pages search and total the whole history, so this is a safety limit (many years of orders), not a page size.
const LIST_LIMIT = 20000
router.get('/orders', upToDate, async (req, res) => {
  const q = req.query
  const where = ['t.user_id = $1']
  const params = [req.auth.userId]
  const add = (sql, v) => { params.push(v); where.push(sql.replace('$?', `$${params.length}`)) }
  if (q.customer_id) add('t.customer_id = $?', idOf(q.customer_id, 'customer'))
  if (q.status) add('t.status = $?', oneOf(q.status, STATUSES, 'status'))
  if (q.source) add('t.source = $?', oneOf(q.source, ['rota', 'ad_hoc'], 'source'))
  if (q.from) add('t.delivery_date >= $?', date(q.from, 'from'))
  if (q.to) add('t.delivery_date <= $?', date(q.to, 'to'))
  if (q.unpaid === 'true') where.push('t.balance_owed > 0')
  const { rows } = await req.db.query(`select ${ORDER_COLS} ${ORDER_FROM} where ${where.join(' and ')} order by t.delivery_date desc, t.order_id desc limit ${LIST_LIMIT}`, params)
  if (q.lines === 'true' && rows.length) {                       // one query for every order's lines, instead of one request per order
    const { rows: lines } = await req.db.query(
      `select l.order_id, ${LINE_COLS.replace('l.cost_snapshot', "l.cost_snapshot->'missing' as cost_missing")} from order_lines l
          left join crops c on c.id = l.crop_id left join products pr on pr.id = l.product_id and pr.user_id = l.user_id
        where l.user_id = $1 and l.order_id = any($2::bigint[]) order by coalesce(pr.name, c.name), l.id`, [req.auth.userId, rows.map((r) => r.id)])
    const by = new Map()
    for (const l of lines) { if (!by.has(l.order_id)) by.set(l.order_id, []); by.get(l.order_id).push(l) }
    const { rows: pays } = await req.db.query(
      `select order_id, id, paid_on::text as paid_on, amount::float8 as amount, method, notes from order_payments
        where user_id = $1 and order_id = any($2::bigint[]) order by paid_on, id`, [req.auth.userId, rows.map((r) => r.id)])
    const paid = new Map()
    for (const p of pays) { if (!paid.has(p.order_id)) paid.set(p.order_id, []); paid.get(p.order_id).push(p) }
    for (const r of rows) { r.lines = by.get(r.id) ?? []; r.payments = paid.get(r.id) ?? [] }
  }
  res.json({ ok: true, count: rows.length, orders: rows })
})

async function loadOrder(db, userId, oid) {
  const { rows: [order] } = await db.query(`select ${ORDER_COLS} ${ORDER_FROM} where t.user_id = $1 and t.order_id = $2`, [userId, oid])
  if (!order) throw new HttpError(404, 'Order not found.')
  const { rows: lines } = await db.query(
    `select ${LINE_COLS}
       from order_lines l
       left join crops c on c.id = l.crop_id left join products pr on pr.id = l.product_id and pr.user_id = l.user_id
      where l.user_id = $1 and l.order_id = $2 order by coalesce(pr.name, c.name), l.id`, [userId, oid])
  const { rows: payments } = await db.query(
    `select id, paid_on::text as paid_on, amount::float8 as amount, method, notes
       from order_payments where user_id = $1 and order_id = $2 order by paid_on, id`, [userId, oid])
  return { ...order, lines, payments }
}

// ---- planned: what the standing orders say, further ahead than real orders are made ---------------
// GET /orders/planned?from&to (at most 62 days). Nothing is written. Days before today are left out, and so is any customer and day that
// already has a standing-order order (whatever became of it: a cancelled or moved one has been dealt with).
router.get('/orders/planned', upToDate, async (req, res) => {
  const from = date(req.query.from, 'from'), to = date(req.query.to, 'to')
  if (to < from) throw new HttpError(400, 'To cannot be before From.')
  if (addDays(from, 62) < to) throw new HttpError(400, 'Ask for at most 62 days at a time.')
  const first = from < todayIso() ? todayIso() : from
  if (to < first) return res.json({ ok: true, from, to, planned: [] })
  const uid = req.auth.userId
  const due = await dueDeliveries(req.db, first, to)
  const { rows: made } = await req.db.query(
    "select customer_id, rota_date::text as day from orders where user_id = $1 and source = 'rota' and rota_date between $2::date and $3::date", [uid, first, to])
  const have = new Set(made.map((o) => `${o.customer_id}|${o.day}`))
  const { rows: names } = await req.db.query(
    `select 'p' || id as k, name from products where user_id = $1 union all select 'c' || id, name from crops where user_id = $1 or user_id is null
       union all select 'u' || id, name from customers where user_id = $1`, [uid])
  const name = new Map(names.map((n) => [n.k, n.name]))
  const planned = []
  for (const d of due.values()) {
    if (have.has(d.key)) continue
    const lines = [...d.lines.values()].map((l) => ({
      product_id: l.product_id, crop_id: l.crop_id, name: name.get(l.product_id != null ? `p${l.product_id}` : `c${l.crop_id}`) ?? 'Something',
      qty: l.qty, unit: l.unit, unit_price: l.price ?? null, cycle: l.cycle }))
    planned.push({ key: d.key, customer_id: d.customer_id, customer_name: name.get(`u${d.customer_id}`) ?? '', delivery_date: d.day, lines,
      cycles: [...d.cycles], total: pence(lines.reduce((a, l) => a + l.qty * (l.unit_price ?? 0), 0)), missing_price: lines.some((l) => l.unit_price == null) })
  }
  planned.sort((a, b) => a.delivery_date.localeCompare(b.delivery_date) || a.customer_name.localeCompare(b.customer_name))
  res.json({ ok: true, from, to, planned })
})

router.get('/orders/:id', upToDate, async (req, res) => {
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, idOf(req.params.id, 'order')) })
})

// ---- create --------------------------------------------------------------------------------
// A line is for a product (what you sell now) or, for older data, a bare crop. Exactly one of the two.
const LINE_FIELDS = {
  product_id: f.id('Product'),
  crop_id: f.id('Crop'),
  qty_ordered: f.int('Quantity ordered', { min: 1, max: 100000 }).req,
  unit: f.text('Unit', 20),
  unit_price: f.num('Unit price', { max: 100000 }),
  notes: f.text('Notes', 1000),
}

/** A line as sent. Instead of a product it can describe a one-off: one_off: { name, crops?: [{ crop_id, grams }] }, sold on this order only. */
function parseLine(raw) {
  const l = parseFields(LINE_FIELDS, raw ?? {}, { partial: false })
  if (raw?.one_off == null) {
    if ((l.product_id == null) === (l.crop_id == null)) throw new HttpError(400, 'Each line needs a product_id (or, for older data, a crop_id, but not both).')
    return l
  }
  if (l.product_id != null || l.crop_id != null) throw new HttpError(400, 'A line is either a one-off or a product, not both.')
  const name = text(raw.one_off.name, 'Name of the one-off product', 120)
  if (!name) throw new HttpError(400, 'Give the one-off product a name.')
  if (l.unit_price == null) throw new HttpError(400, `Type a price for ${name}.`)
  return { ...l, one_off: { name, crops: raw.one_off.crops ?? [] } }
}
/** The line's product id, making the product first when it is a one-off. */
async function productOf(c, userId, l) {
  if (!l.one_off) return l.product_id ?? null
  const { rows: [p] } = await c.query('insert into products (user_id, name, one_off) values ($1,$2,true) returning id', [userId, l.one_off.name])
  await writeLines(c, userId, p.id, { crops: l.one_off.crops })
  return p.id
}

/** The price to charge: the one given, else this customer's price, else the default price. Never guessed. */
async function priceFor(c, customerId, line, unit, onDate, given) {
  if (given != null) return given
  if (line.product_id != null) {
    const { rows: [r] } = await c.query('select price_for_product($1, $2, $3)::float8 as p', [customerId, line.product_id, onDate])
    if (r.p == null) {
      const { rows: [prod] } = await c.query('select name from products where id = $1', [line.product_id])
      const { rows: [later] } = await c.query(`select min(valid_from)::text as d from product_prices
        where product_id = $1 and (customer_id = $2 or customer_id is null) and valid_from > $3::date`, [line.product_id, customerId, onDate])
      const name = prod?.name ?? 'that product'
      throw new HttpError(400, later?.d
        ? `There is no price for ${name} on ${onDate} (its price starts on ${later.d}). Type the price on that line.`
        : `There is no price for ${name}. Type one on that line, or set its default price under Products.`)
    }
    return r.p
  }
  const { rows: [r] } = await c.query('select price_for($1, $2, $3, $4)::float8 as p', [customerId, line.crop_id, unit, onDate])
  if (r.p == null) {
    const { rows: [crop] } = await c.query('select name from crops where id = $1', [line.crop_id])
    throw new HttpError(400, `There is no price for ${crop?.name ?? 'that crop'} per ${unit}. Add one under prices, or give a unit_price.`)
  }
  return r.p
}
const unitFor = (l, fallback) => l.unit ?? (l.product_id != null || l.one_off ? PRODUCT_UNIT : fallback)

router.post('/orders', async (req, res) => {
  const b = body(req)
  const customerId = idOf(b.customer_id, 'customer')
  const deliveryDate = date(b.delivery_date, 'Delivery date')
  const orderDate = optDate(b.order_date, 'Order date') ?? (deliveryDate < todayIso() ? deliveryDate : todayIso())
  if (orderDate > deliveryDate) throw new HttpError(400, 'Order date cannot be after the delivery date.')
  const status = b.status == null ? 'confirmed' : oneOf(b.status, STATUSES, 'Status')
  const charge = num(b.delivery_charge, 'Delivery charge', { max: 100000 }) ?? 0
  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 100) throw new HttpError(400, 'An order needs 1 to 100 lines.')
  const lines = b.lines.map(parseLine)
  // an import names where each order came from; sending the same one again finds it and leaves it as it now is
  const importRef = text(b.import_ref, 'Import reference', 80)
  const had = async () => importRef && (await req.db.query('select id from orders where user_id = $1 and import_ref = $2', [req.auth.userId, importRef])).rows[0]?.id
  const there = await had()
  if (there) return res.json({ ok: true, id: there, existing: true, order: await loadOrder(req.db, req.auth.userId, there) })
  const out = await req.db.tx(async (c) => {
    const settings = await loadSettings(c, req.auth.userId)
    if (b.from_prediction === true) {
      // Two tabs or an agent and a click can be confirming the same card. Recheck after the first commits.
      const uid = req.auth.userId, today = todayIso()
      await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`prediction:${uid}:${customerId}:${deliveryDate}`])
      const current = settings.forecast_enabled
        ? await readPredictions(c, uid, await forecastSettings(c, uid, settings, today), today, deliveryDate, deliveryDate)
        : { rows: [] }
      const expected = new Map(current.rows.filter((p) => p.customer_id === customerId).map((p) => [p.product_id, p.qty]))
      if (lines.length !== expected.size || lines.some((l) => expected.get(l.product_id) !== l.qty_ordered || !expected.delete(l.product_id))) {
        throw new HttpError(409, 'This prediction changed or was already confirmed. Check the latest orders.')
      }
    }
    const { rows: [o] } = await c.query(
      `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, invoice_ref, invoiced_on, delivery_charge, notes, import_ref)
       values ($1,$2,$3,$4,'ad_hoc',$5,$6,$7,$8,$9,$10) returning id`,
      [req.auth.userId, customerId, orderDate, deliveryDate, status, text(b.invoice_ref, 'Invoice ref', 40),
        optDate(b.invoiced_on, 'Invoiced on'), charge, text(b.notes, 'Notes', 2000), importRef])
    for (const l of lines) {
      const unit = unitFor(l, settings.default_unit)
      const price = await priceFor(c, customerId, l, unit, deliveryDate, l.unit_price)
      const { rows: [nl] } = await c.query(
        'insert into order_lines (user_id, order_id, product_id, crop_id, qty_ordered, unit, unit_price, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
        [req.auth.userId, o.id, await productOf(c, req.auth.userId, l), l.crop_id ?? null, l.qty_ordered, unit, price, l.notes ?? null])
      await logLineCost(c, req.auth.userId, nl.id)                 // what this line costs, written down now
    }
    // added for a day already booked off: you were told, so it is going
    await c.query(`update orders o set break_choice = 'keep' where o.id = $1 and o.user_id = $2 and ${inBreak('o')}`, [o.id, req.auth.userId])
    return o.id
  })
  res.status(201).json({ ok: true, id: out, order: await loadOrder(req.db, req.auth.userId, out) })
})

// ---- change / delete -----------------------------------------------------------------------
const ORDER_FIELDS = {
  delivery_date: f.date('Delivery date').req, order_date: f.date('Order date').req,
  status: f.oneOf('Status', STATUSES).req, invoice_ref: f.text('Invoice ref', 40), invoiced_on: f.date('Invoiced on'),
  delivery_charge: f.num('Delivery charge', { max: 100000 }).req, notes: f.text('Notes', 2000), date_verified: f.bool('Delivery day checked').req, is_estimate: f.bool('Estimate').req,
}
/** Changed by hand: from now on the standing order leaves it alone (rota.js). */
const touched = (c, userId, orderId) => c.query('update orders set follows_rota = false where id = $1 and user_id = $2', [orderId, userId])

/** An order cannot be delivered before it was placed: bringing a delivery forward moves the order date with it. */
function withOrderDate(v, prev) {
  const delivery = v.delivery_date ?? prev.delivery_date
  if (v.order_date != null && v.order_date > delivery) throw new HttpError(400, 'Order date cannot be after the delivery date.')
  return v.order_date == null && prev.order_date > delivery ? { ...v, order_date: delivery } : v
}

// Save the whole order in one go (the "Edit order" form): its details, and the full list of lines. A line with an `id` is changed,
// a line without one is added, and an existing line that is not in the list is removed. All or nothing. Line costs already logged
// are kept; a new line gets its cost written down now.
router.put('/orders/:id', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const uid = req.auth.userId
  const b = body(req)
  const head = parseFields(ORDER_EDIT, b, { partial: true })
  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 100) throw new HttpError(400, 'An order needs 1 to 100 lines.')
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query(
      'select customer_id, status, shop_stock, shop_left, order_date::text as order_date, delivery_date::text as delivery_date from orders where id = $1 and user_id = $2 for update', [oid, uid])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (o.status === 'cancelled') throw new HttpError(409, 'This order is cancelled. Restore it before changing it.')
    if (o.shop_stock) {
      const { rowCount } = await c.query('select 1 from order_lines where order_id = $1 and user_id = $2 and shop_sold is not null', [oid, uid])
      if (rowCount) throw new HttpError(409, 'This shop drop has been counted. Correct it from the shop visit.')
    }
    const set = withOrderDate(head, o)
    const cols = Object.keys(set)
    if (cols.length) await c.query(`update orders set ${cols.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2`, [oid, uid, ...cols.map((k) => set[k])])
    await touched(c, uid, oid)
    const onDate = set.delivery_date ?? o.delivery_date
    // as in PATCH: a new day to come is a fresh start, marked delivered by itself once it has passed
    if (onDate !== o.delivery_date && onDate >= todayIso()) await c.query('update orders set auto_deliver = true where id = $1 and user_id = $2', [oid, uid])
    const checkedRemovals = b.expected_removed_lines !== undefined
    const { rows: had } = await c.query(
      `select id, qty_ordered, qty_delivered, qty_returned, unit_price::float8 as unit_price
         from order_lines where order_id = $1 and user_id = $2${checkedRemovals ? ' order by id for update' : ''}`,
      [oid, uid])
    const byId = new Map(had.map((l) => [l.id, l]))
    const keep = new Set(b.lines.filter((l) => l?.id != null && l.id !== '').map((l) => idOf(l.id, 'line')))
    for (const id of keep) if (!byId.has(id)) throw new HttpError(404, `Line ${id} is not on this order.`)
    const removed = had.filter((l) => !keep.has(l.id))
    if (checkedRemovals && JSON.stringify(removed.map((l) => [l.id, l.qty_ordered])) !== JSON.stringify(b.expected_removed_lines)) {
      throw new HttpError(409, 'The lines this would remove have changed. Check the order again before replacing it.')
    }
    const gone = removed.map((l) => l.id)
    if (gone.length) await c.query('delete from order_lines where user_id = $1 and id = any($2::bigint[])', [uid, gone])     // first, so a product can be removed and re-added
    // more on an order whose greens were kept: ask for the whole of it to be cut again rather than send it short
    if (b.lines.some((l) => l?.id == null || l.id === '' || Number(l.qty_ordered) > byId.get(Number(l.id))?.qty_ordered)) await c.query('update orders set cut_crops = null where id = $1 and user_id = $2', [oid, uid])
    const settings = await loadSettings(c, uid)
    for (const raw of b.lines) {
      const qty = int(raw?.qty_ordered, 'Quantity ordered', { min: 1, max: 100000 })
      const price = num(raw.unit_price, 'Unit price', { max: 100000 })
      if (raw.id != null && raw.id !== '') {
        const prev = byId.get(Number(raw.id))
        // stock already with a shop: a changed quantity is what is there; an unchanged one keeps what really went (it may have been short)
        const delivered = o.shop_left ? (qty === prev.qty_ordered ? prev.qty_delivered : qty)
          : o.status !== 'delivered' ? prev.qty_delivered
          : raw.qty_delivered == null || raw.qty_delivered === '' ? prev.qty_delivered ?? qty : int(raw.qty_delivered, 'Quantity delivered', { min: 0, max: 100000 })
        const returned = raw.qty_returned == null || raw.qty_returned === '' ? ('qty_returned' in raw ? 0 : prev.qty_returned) : int(raw.qty_returned, 'Quantity returned', { min: 0, max: 100000 })
        await c.query('update order_lines set qty_ordered = $3, unit_price = $4, qty_delivered = $5, qty_returned = $6 where id = $1 and user_id = $2',
          [prev.id, uid, qty, price ?? prev.unit_price, delivered, returned])
      } else {
        const l = parseLine(raw)
        const unit = unitFor(l, settings.default_unit)
        const { rows: [n] } = await c.query(
          'insert into order_lines (user_id, order_id, product_id, crop_id, qty_ordered, qty_delivered, unit, unit_price, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id',
          [uid, oid, await productOf(c, uid, l), l.crop_id ?? null, qty, o.status === 'delivered' || o.shop_left ? qty : null, unit, await priceFor(c, o.customer_id, l, unit, onDate, price), l.notes ?? null])
        await logLineCost(c, uid, n.id)
      }
    }
    // a draft was waiting for a price: once every line has one, it is an order. Only for a delivery still to come (an old draft was never billed).
    // A one-off always has its price, even a free one.
    // An estimate stays a draft however well it is priced: somebody has to say the quantities are right.
    if (o.status === 'draft' && onDate >= todayIso()) {
      await c.query(`update orders set status = 'confirmed' where id = $1 and user_id = $2 and not is_estimate and not shop_stock and not exists (
                       select 1 from order_lines l left join products p on p.id = l.product_id and p.user_id = l.user_id
                        where l.order_id = $1 and l.user_id = $2 and l.unit_price <= 0 and not coalesce(p.one_off, false))`, [oid, uid])
    }
  })
  res.json({ ok: true, order: await loadOrder(req.db, uid, oid) })
})

// Give an order its invoice number (prefix + next number from settings) and today's invoice date. An order that already has a
// number keeps it, so pressing the button twice never uses up two numbers.
router.post('/orders/:id/invoice', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const uid = req.auth.userId
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select status, invoice_ref, invoiced_on from orders where id = $1 and user_id = $2 for update', [oid, uid])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (o.status !== 'confirmed' && o.status !== 'delivered') throw new HttpError(409, `A ${o.status} order cannot be invoiced.`)
    let ref = o.invoice_ref
    if (!ref) {
      await c.query('insert into user_settings (user_id) values ($1) on conflict (user_id) do nothing', [uid])
      const { rows: [s] } = await c.query('select invoice_prefix, invoice_next_no from user_settings where user_id = $1 for update', [uid])
      let n = s.invoice_next_no
      for (;; n++) {                                       // skip any number already used (typed in by hand, say)
        ref = `${s.invoice_prefix}${String(n).padStart(4, '0')}`
        const { rowCount } = await c.query('select 1 from orders where user_id = $1 and invoice_ref = $2', [uid, ref])
        if (!rowCount) break
      }
      await c.query('update user_settings set invoice_next_no = $2 where user_id = $1', [uid, n + 1])
    }
    await c.query('update orders set invoice_ref = $3, invoiced_on = coalesce(invoiced_on, $4::date) where id = $1 and user_id = $2', [oid, uid, ref, todayIso()])
  })
  res.json({ ok: true, order: await loadOrder(req.db, uid, oid) })
})

router.patch('/orders/:id', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const v = parseFields(ORDER_FIELDS, body(req), { partial: true })
  const cols = Object.keys(v)
  if (!cols.length) throw new HttpError(400, 'Nothing to change.')
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select status, shop_stock from orders where id = $1 and user_id = $2 for update', [oid, req.auth.userId])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (o.shop_stock && (v.status === 'confirmed' || v.status === 'delivered')) throw new HttpError(409, 'Stock left with a shop is not owed until it is counted as sold.')
    if (v.status === 'cancelled') await noBill(c, req.auth.userId, oid)
    await c.query(`update orders set ${cols.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2`,
      [oid, req.auth.userId, ...cols.map((k) => v[k])])
    // putting an order back on during a break is saying it is going
    if (v.status && v.status !== 'cancelled' && o.status === 'cancelled') {
      await c.query(`update orders o set break_choice = 'keep' where o.id = $1 and o.user_id = $2 and ${inBreak('o')}`, [oid, req.auth.userId])
    }
    // taking back "delivered" changes nothing in it, and neither does only moving the day: it still follows its standing order
    if (cols.join() !== 'delivery_date' && (o.status !== 'delivered' || cols.length > 1)) await touched(c, req.auth.userId, oid)
    // a new delivery day is a fresh start: that one is marked delivered by itself again once it has passed
    if (v.delivery_date) await c.query('update orders set auto_deliver = true where id = $1 and user_id = $2', [oid, req.auth.userId])
    // taking "delivered" back (marked by mistake) also forgets what was recorded as delivered and returned, and stops it simply happening again
    if (o.status === 'delivered' && v.status && v.status !== 'delivered') {
      await c.query('update orders set auto_deliver = false where id = $1 and user_id = $2 and delivery_date < $3::date', [oid, req.auth.userId, todayIso()])
      await c.query('update order_lines set qty_delivered = null, qty_returned = 0 where order_id = $1 and user_id = $2', [oid, req.auth.userId])
    }
  })
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, oid) })
})

// What the edit form may change on the order itself (its status has its own buttons).
const ORDER_EDIT = {
  delivery_date: f.date('Delivery date').req, order_date: f.date('Order date').req, invoice_ref: f.text('Invoice number', 40),
  delivery_charge: { ...f.num('Delivery charge', { max: 100000 }), parse: (v) => num(v, 'Delivery charge', { max: 100000 }) ?? 0 }, notes: f.text('Notes', 2000),
}

// Deleting an order made from a standing order removes that one delivery only: it is remembered (rota_skips), so creating orders again
// does not bring it back and the packing list does not ask for it.
router.delete('/orders/:id', async (req, res) => {
  await req.db.tx(async (c) => {
    await noBill(c, req.auth.userId, idOf(req.params.id, 'order'))
    const { rows: [o] } = await c.query(
      'delete from orders where id = $1 and user_id = $2 returning customer_id, source, rota_date::text as rota_date', [idOf(req.params.id, 'order'), req.auth.userId])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (o.source === 'rota' && o.rota_date) await skipRota(c, req.auth.userId, o.customer_id, o.rota_date)
  })
  res.json({ ok: true })
})
async function noBill(c, userId, orderId) {
  const { rowCount } = await c.query("select 1 from orders where user_id = $1 and shop_bill_for = $2 and status <> 'cancelled'", [userId, orderId])
  if (rowCount) throw new HttpError(409, 'What sold from this drop has been billed. Correct the count from the shop visit instead.')
}
const skipRota = (c, userId, customerId, day) => c.query(
  'insert into rota_skips (user_id, customer_id, rota_date) values ($1, $2, $3) on conflict do nothing', [userId, customerId, day])

// Mark delivered. Optionally say what was really delivered / came back per line: { lines: [{ id, qty_delivered, qty_returned }] }.
// Lines you don't mention are taken as delivered in full.
router.post('/orders/:id/deliver', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const given = body(req).lines
  if (given != null && (!Array.isArray(given) || given.length > 100)) throw new HttpError(400, 'lines must be a list.')
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select status, shop_stock from orders where id = $1 and user_id = $2 for update', [oid, req.auth.userId])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (o.status === 'cancelled') throw new HttpError(409, 'A cancelled order cannot be delivered.')
    for (const l of given ?? []) {
      const lid = idOf(l?.id, 'line')
      const delivered = l.qty_delivered == null ? null : int(l.qty_delivered, 'Quantity delivered', { min: 0, max: 100000 })
      const returned = int(l.qty_returned ?? 0, 'Quantity returned', { min: 0, max: 100000 })
      const { rowCount } = await c.query(
        'update order_lines set qty_delivered = coalesce($4, qty_ordered), qty_returned = $5 where id = $1 and order_id = $2 and user_id = $3',
        [lid, oid, req.auth.userId, delivered, returned])
      if (!rowCount) throw new HttpError(404, `Line ${lid} is not on this order.`)
    }
    if (given?.length) {
      const { rows: [went] } = await c.query(
        "select count(*) filter (where qty_delivered is null or qty_delivered > 0)::int as some, count(*)::int as n from order_lines where order_id = $1 and user_id = $2 and unit is distinct from 'receipt'", [oid, req.auth.userId])
      if (went.n && !went.some) throw new HttpError(400, 'Nothing was delivered on any line. Mark the stop as missed instead.')
    }
    // stock for a sale-or-return shop is left there, not sold: nothing is owed until it is counted
    if (o.shop_stock) await leaveDrop(c, req.auth.userId, oid, true)
    else await deliverOrder(c, req.auth.userId, oid)
  })
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, oid) })
})

// The stop did not happen. The order is kept (cancelled, with missed_at), so nothing is owed for it and nothing marks it delivered later,
// not even after its day has passed. "Put it back on" (PATCH status) clears the mark.
router.post('/orders/:id/missed', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const uid = req.auth.userId
  const note = text(body(req).note, 'Note', 500)
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select status, missed_at, delivery_date::text as day, shop_stock, shop_bill_for from orders where id = $1 and user_id = $2 for update', [oid, uid])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (o.missed_at) return
    if (o.shop_bill_for != null) throw new HttpError(409, 'This is the bill for what sold at a shop: there is no stop to miss.')
    if (o.shop_stock) {
      const { rowCount } = await c.query('select 1 from order_lines where order_id = $1 and user_id = $2 and shop_sold is not null', [oid, uid])
      if (rowCount) throw new HttpError(409, 'This shop drop has been counted, so it did get there.')
    }
    if (o.status === 'cancelled') throw new HttpError(409, 'This order is cancelled already.')
    if (o.status === 'draft' && !o.shop_stock) throw new HttpError(409, 'This order is still a draft.')
    if (o.day > todayIso()) throw new HttpError(409, 'That delivery has not come yet. Move it or cancel it instead.')
    await c.query(`update orders set status = 'cancelled', missed_at = now(), missed_note = $3, auto_deliver = false, follows_rota = false, shop_left = false
                    where id = $1 and user_id = $2`, [oid, uid, note])
    await c.query('update order_lines set qty_delivered = null, qty_returned = 0 where order_id = $1 and user_id = $2', [oid, uid])
  })
  res.json({ ok: true, order: await loadOrder(req.db, uid, oid) })
})

// ---- lines ---------------------------------------------------------------------------------
router.post('/orders/:id/lines', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const l = parseLine(body(req))
  const lid = await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select customer_id, delivery_date::text as d from orders where id = $1 and user_id = $2', [oid, req.auth.userId])
    if (!o) throw new HttpError(404, 'Order not found.')
    const unit = unitFor(l, (await loadSettings(c, req.auth.userId)).default_unit)
    const price = await priceFor(c, o.customer_id, l, unit, o.d, l.unit_price)
    const { rows: [r] } = await c.query(
      'insert into order_lines (user_id, order_id, product_id, crop_id, qty_ordered, unit, unit_price, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
      [req.auth.userId, oid, await productOf(c, req.auth.userId, l), l.crop_id ?? null, l.qty_ordered, unit, price, l.notes ?? null])
    await logLineCost(c, req.auth.userId, r.id)
    await touched(c, req.auth.userId, oid)
    return r.id
  })
  res.status(201).json({ ok: true, id: lid, order: await loadOrder(req.db, req.auth.userId, oid) })
})

const LINE_PATCH = {
  qty_ordered: f.int('Quantity ordered', { min: 1, max: 100000 }).req,
  qty_delivered: f.int('Quantity delivered', { min: 0, max: 100000 }),
  qty_returned: f.int('Quantity returned', { min: 0, max: 100000 }).req,
  unit: f.text('Unit', 20).req, unit_price: f.num('Unit price', { max: 100000 }).req, notes: f.text('Notes', 1000),
}
router.patch('/order-lines/:id', async (req, res) => {
  const v = parseFields(LINE_PATCH, body(req), { partial: true })
  const cols = Object.keys(v)
  if (!cols.length) throw new HttpError(400, 'Nothing to change.')
  const lid = idOf(req.params.id, 'line')
  const r = await req.db.tx(async (c) => {
    const { rows: [u] } = await c.query(
      `update order_lines set ${cols.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2 returning order_id`,
      [lid, req.auth.userId, ...cols.map((k) => v[k])])
    if (u) await touched(c, req.auth.userId, u.order_id)
    if (u && 'unit' in v) await logLineCost(c, req.auth.userId, lid, { recost: true })    // a different unit is a different cost
    return u
  })
  if (!r) throw new HttpError(404, 'Order line not found.')
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, Number(r.order_id)) })
})
router.delete('/order-lines/:id', async (req, res) => {
  const { rows: [r] } = await req.db.query('delete from order_lines where id = $1 and user_id = $2 returning order_id', [idOf(req.params.id, 'line'), req.auth.userId])
  if (!r) throw new HttpError(404, 'Order line not found.')
  await req.db.tx((c) => touched(c, req.auth.userId, r.order_id))
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, Number(r.order_id)) })
})

// ---- payments ------------------------------------------------------------------------------
const PAYMENT_FIELDS = {
  paid_on: f.date('Paid on'), amount: f.num('Amount', { min: 0, max: 1e7, exclusiveMin: true }).req,
  method: f.oneOf('Method', ['cash', 'bank_transfer', 'card', 'other']), notes: f.text('Notes', 1000),
}
router.post('/orders/:id/payments', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const v = parseFields(PAYMENT_FIELDS, body(req), { partial: false })
  const cols = Object.keys(v)
  const r = await req.db.tx(async (c) => {
    const { rowCount } = await c.query('select 1 from orders where id = $1 and user_id = $2 for update', [oid, req.auth.userId])
    if (!rowCount) throw new HttpError(404, 'Order not found.')
    const { rows: [t] } = await c.query('select status, balance_owed::float8 as owed from order_totals where order_id = $1', [oid])
    if (t.status === 'draft' || t.status === 'cancelled') throw new HttpError(409, `This order is ${t.status === 'draft' ? 'still a draft. Confirm it' : 'cancelled. Restore it'} before taking a payment.`)
    if (v.amount > pence(t.owed) + 0.001) throw new HttpError(409, t.owed > 0.004 ? `Only ${pence(t.owed).toFixed(2)} is owed on this order.` : 'This order is already paid in full.')
    return (await c.query(
      `insert into order_payments (user_id, order_id${cols.map((k) => `, ${k}`).join('')}) values ($1, $2${cols.map((_, i) => `, $${i + 3}`).join('')}) returning id`,
      [req.auth.userId, oid, ...cols.map((k) => v[k])])).rows[0]
  })
  res.status(201).json({ ok: true, id: r.id, order: await loadOrder(req.db, req.auth.userId, oid) })
})
// One payment from a customer that covers several orders (a month's invoices paid in one transfer): pays off the oldest first, the last one
// in part if the money runs out. `order_ids` limits it to the invoices the customer said they were paying (still oldest first among those).
router.post('/customers/:id/payments', async (req, res) => {
  const cid = idOf(req.params.id, 'customer')
  const only = body(req).order_ids
  if (only != null && (!Array.isArray(only) || only.length > 1000)) throw new HttpError(400, 'order_ids must be a list.')
  const picked = only?.length ? new Set(only.map((x) => idOf(x, 'order'))) : null
  const v = parseFields(PAYMENT_FIELDS, body(req), { partial: false })
  const paid = await req.db.tx(async (c) => {
    const { rowCount } = await c.query('select 1 from customers where id = $1 and user_id = $2', [cid, req.auth.userId])
    if (!rowCount) throw new HttpError(404, 'Customer not found.')
    await c.query('select 1 from orders where customer_id = $1 and user_id = $2 order by id for update', [cid, req.auth.userId])
    const { rows: unpaid } = await c.query(
      `select t.order_id, t.delivery_date::text as delivery_date, t.balance_owed::float8 as owed, o.invoice_ref
         from order_totals t join orders o on o.id = t.order_id and o.user_id = t.user_id
        where t.customer_id = $1 and t.balance_owed > 0.004 order by t.delivery_date, t.order_id`, [cid])
    const due = picked ? unpaid.filter((d) => picked.has(d.order_id)) : unpaid
    if (picked && due.length !== picked.size) throw new HttpError(409, 'One of the invoices you picked is already paid, or is not this customer’s. Refresh and choose again.')
    const total = pence(due.reduce((a, d) => a + pence(d.owed), 0))
    if (picked && v.amount > total + 0.001) throw new HttpError(409, `The invoices you picked only come to ${total.toFixed(2)}. Pick more, or lower the amount.`)
    if (v.amount > total + 0.001) throw new HttpError(409, total > 0 ? `This customer only owes ${total.toFixed(2)}.` : 'This customer does not owe anything.')
    let left = pence(v.amount)
    const out = []
    for (const d of due) {
      if (left < 0.005) break
      const amount = Math.min(left, pence(d.owed))
      const { rows: [pay] } = await c.query(
        `insert into order_payments (user_id, order_id, paid_on, amount, method, notes) values ($1,$2,coalesce($3::date, current_date),$4,coalesce($5,'bank_transfer'),$6) returning id`,
        [req.auth.userId, d.order_id, v.paid_on ?? null, amount, v.method ?? null, v.notes ?? null])
      left = pence(left - amount)
      out.push({ id: pay.id, order_id: d.order_id, delivery_date: d.delivery_date, invoice_ref: d.invoice_ref, amount, still_owed: pence(pence(d.owed) - amount) })
    }
    return out
  })
  res.status(201).json({ ok: true, count: paid.length, payments: paid })
})
router.delete('/order-payments/:id', async (req, res) => {
  const { rows: [r] } = await req.db.query('delete from order_payments where id = $1 and user_id = $2 returning order_id', [idOf(req.params.id, 'payment'), req.auth.userId])
  if (!r) throw new HttpError(404, 'Payment not found.')
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, Number(r.order_id)) })
})

// ---- generate orders from the rota ---------------------------------------------------------
/**
 * POST /orders/generate { from, to, customer_id?, include_deleted? }  (at most 62 days)
 * For every date in the range, creates one order per regular customer whose rota lines fall due that day. Dates that already
 * have a rota order for that customer are skipped, so it is safe to run again (the next four weeks are made by themselves, see rota.js; this is for going
 * further back or ahead). A line with no price gets price 0 and the whole
 * order is saved as a draft (listed in missing_prices) rather than inventing a price. Deliveries the user deleted stay deleted
 * (counted in skipped_deleted) unless include_deleted is true. customer_id makes just that customer's orders.
 */
router.post('/orders/generate', async (req, res) => {
  const b = body(req)
  const from = date(b.from, 'From')
  const to = date(b.to, 'To')
  if (to < from) throw new HttpError(400, 'To cannot be before From.')
  if (addDays(from, 62) < to) throw new HttpError(400, 'Generate at most 62 days at a time.')
  const only = optId(b.customer_id, 'customer')
  const result = await req.db.tx(async (c) => {
    const settings = await loadSettings(c, req.auth.userId)
    const range = 'user_id = $1 and rota_date between $2::date and $3::date and ($4::bigint is null or customer_id = $4)'
    if (b.include_deleted === true) await c.query(`delete from rota_skips where ${range}`, [req.auth.userId, from, to, only])
    const { rows: [{ deleted }] } = await c.query(`select count(*)::int as deleted from rota_skips where ${range}`, [req.auth.userId, from, to, only])
    const { rows: [{ n }] } = await c.query(
      `select count(*)::int as n from customer_rota r join customers cu on cu.id = r.customer_id and cu.user_id = r.user_id
        where r.user_id = $1 and cu.active and r.cycle <> 'every' and (r.valid_to is null or r.valid_to >= $2) and r.valid_from <= $3
          and ($4::bigint is null or r.customer_id = $4)`,
      [req.auth.userId, from, to, only])
    if (n > 0 && !settings.rota_week1_start) {
      throw new HttpError(400, 'Some customers are on alternate weeks. Set which week is week 1 (rota_week1_start) in settings first.')
    }
    const created = []
    let skipped = 0
    for (const due of (await dueDeliveries(c, from, to, only)).values()) {
      const made = await makeRotaOrder(c, req.auth.userId, due)
      if (made) created.push(made); else skipped++
    }
    return { created, skipped, deleted }
  })
  res.status(201).json({ ok: true, created: result.created.length, skipped_existing: result.skipped, skipped_deleted: result.deleted, orders: result.created })
})

// ---- cost snapshots ------------------------------------------------------------------------
// POST /orders/:id/log-costs { recost?: boolean }
// Lines with no cost yet get one. With recost: true every line of an order that is not delivered yet is re-priced at today's
// costs on purpose (a delivered order is never re-priced: its cost is history).
router.post('/orders/:id/log-costs', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const recost = body(req).recost === true
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select status from orders where id = $1 and user_id = $2', [oid, req.auth.userId])
    if (!o) throw new HttpError(404, 'Order not found.')
    if (recost && o.status === 'delivered') throw new HttpError(409, 'A delivered order keeps the cost it was logged with.')
    const { rows: lines } = await c.query('select id from order_lines where order_id = $1 and user_id = $2', [oid, req.auth.userId])
    for (const l of lines) await logLineCost(c, req.auth.userId, l.id, { recost, basis: recost ? 're-logged' : 'logged late' })
  })
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, oid) })
})

// POST /snapshots/backfill
// For rows that pre-date cost snapshots (or could not be priced then): writes a cost using the prices that applied on the
// delivery / sowing day. Rows that already have a cost are untouched. Marked basis 'backfilled' so you can tell.
router.post('/snapshots/backfill', async (req, res) => {
  const out = await req.db.tx(async (c) => {
    const memo = new Map()
    const { rows: lines } = await c.query('select id from order_lines where user_id = $1 and unit_cost is null order by id', [req.auth.userId])
    const { rows: trays } = await c.query('select id from plantings where user_id = $1 and tray_cost is null order by id', [req.auth.userId])
    let lineDone = 0, trayDone = 0
    for (const l of lines) { const r = await logLineCost(c, req.auth.userId, l.id, { basis: 'backfilled', memo }); if (r && r.unit_cost != null) lineDone++ }
    for (const p of trays) { const r = await logPlantingCost(c, req.auth.userId, p.id, { basis: 'backfilled' }); if (r && r.tray_cost != null) trayDone++ }
    return { lines_checked: lines.length, lines_costed: lineDone, trays_checked: trays.length, trays_costed: trayDone }
  })
  res.json({ ok: true, ...out })
})
