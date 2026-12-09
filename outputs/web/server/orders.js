import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, date, f, id as idOf, int, num, oneOf, optDate, text } from './input.js'
import { parseFields } from './crud.js'
import { loadSettings } from './settings.js'

// Orders, their lines and payments, and generating orders from the standing-order rota. All per user (req.db).
//
// A customer with order_pattern 'random' orders when they feel like it: every order for them is typed in as a one-off
// (source 'ad_hoc') with its own quantities. Regular customers' orders are normally generated from the rota (source 'rota').
export const router = Router()
router.use(scoped)

const STATUSES = ['draft', 'confirmed', 'delivered', 'cancelled']
const todayIso = () => new Date().toISOString().slice(0, 10)

const ORDER_COLS = `t.order_id as id, t.customer_id, c.name as customer_name, t.delivery_date::text as delivery_date,
  o.order_date::text as order_date, t.source, t.status, o.invoice_ref, o.invoiced_on::text as invoiced_on, o.notes,
  t.lines_total::float8 as lines_total, t.delivery_charge::float8 as delivery_charge, t.total::float8 as total,
  t.amount_paid::float8 as amount_paid, t.balance_owed::float8 as balance_owed, t.last_paid_on::text as last_paid_on`
const ORDER_FROM = `from order_totals t
  join orders o on o.id = t.order_id and o.user_id = t.user_id
  join customers c on c.id = t.customer_id and c.user_id = t.user_id`

// ---- list / read ---------------------------------------------------------------------------
router.get('/orders', async (req, res) => {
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
  const { rows } = await req.db.query(`select ${ORDER_COLS} ${ORDER_FROM} where ${where.join(' and ')} order by t.delivery_date desc, t.order_id desc limit 1000`, params)
  res.json({ ok: true, count: rows.length, orders: rows })
})

async function loadOrder(db, userId, oid) {
  const { rows: [order] } = await db.query(`select ${ORDER_COLS} ${ORDER_FROM} where t.user_id = $1 and t.order_id = $2`, [userId, oid])
  if (!order) throw new HttpError(404, 'Order not found.')
  const { rows: lines } = await db.query(
    `select l.id, l.crop_id, c.name as crop_name, l.unit, l.qty_ordered, l.qty_delivered, l.qty_returned, l.qty_sold,
            l.unit_price::float8 as unit_price, l.line_total::float8 as line_total, l.notes
       from order_lines l join crops c on c.id = l.crop_id
      where l.user_id = $1 and l.order_id = $2 order by c.name`, [userId, oid])
  const { rows: payments } = await db.query(
    `select id, paid_on::text as paid_on, amount::float8 as amount, method, notes
       from order_payments where user_id = $1 and order_id = $2 order by paid_on, id`, [userId, oid])
  return { ...order, lines, payments }
}

router.get('/orders/:id', async (req, res) => {
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, idOf(req.params.id, 'order')) })
})

// ---- create --------------------------------------------------------------------------------
const LINE_FIELDS = {
  crop_id: f.id('Crop').req,
  qty_ordered: f.int('Quantity ordered', { min: 1, max: 100000 }).req,
  unit: f.text('Unit', 20),
  unit_price: f.num('Unit price', { max: 100000 }),
  notes: f.text('Notes', 1000),
}

/** The price to charge: the one given, else this customer's price, else the default price list. Never guessed. */
async function priceFor(c, customerId, cropId, unit, onDate, given) {
  if (given != null) return given
  const { rows: [r] } = await c.query('select price_for($1, $2, $3, $4)::float8 as p', [customerId, cropId, unit, onDate])
  if (r.p == null) {
    const { rows: [crop] } = await c.query('select name from crops where id = $1', [cropId])
    throw new HttpError(400, `There is no price for ${crop?.name ?? 'that crop'} per ${unit}. Add one under prices, or give a unit_price.`)
  }
  return r.p
}

router.post('/orders', async (req, res) => {
  const b = body(req)
  const customerId = idOf(b.customer_id, 'customer')
  const deliveryDate = date(b.delivery_date, 'Delivery date')
  const orderDate = optDate(b.order_date, 'Order date') ?? (deliveryDate < todayIso() ? deliveryDate : todayIso())
  const status = b.status == null ? 'confirmed' : oneOf(b.status, STATUSES, 'Status')
  const charge = num(b.delivery_charge, 'Delivery charge', { max: 100000 }) ?? 0
  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 100) throw new HttpError(400, 'An order needs 1 to 100 lines.')
  const lines = b.lines.map((l) => parseFields(LINE_FIELDS, l ?? {}, { partial: false }))
  const out = await req.db.tx(async (c) => {
    const settings = await loadSettings(c, req.auth.userId)
    const { rows: [o] } = await c.query(
      `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, invoice_ref, invoiced_on, delivery_charge, notes)
       values ($1,$2,$3,$4,'ad_hoc',$5,$6,$7,$8,$9) returning id`,
      [req.auth.userId, customerId, orderDate, deliveryDate, status, text(b.invoice_ref, 'Invoice ref', 40),
        optDate(b.invoiced_on, 'Invoiced on'), charge, text(b.notes, 'Notes', 2000)])
    for (const l of lines) {
      const unit = l.unit ?? settings.default_unit
      const price = await priceFor(c, customerId, l.crop_id, unit, deliveryDate, l.unit_price)
      await c.query(
        'insert into order_lines (user_id, order_id, crop_id, qty_ordered, unit, unit_price, notes) values ($1,$2,$3,$4,$5,$6,$7)',
        [req.auth.userId, o.id, l.crop_id, l.qty_ordered, unit, price, l.notes ?? null])
    }
    return o.id
  })
  res.status(201).json({ ok: true, id: out, order: await loadOrder(req.db, req.auth.userId, out) })
})

// ---- change / delete -----------------------------------------------------------------------
const ORDER_FIELDS = {
  delivery_date: f.date('Delivery date').req, order_date: f.date('Order date').req,
  status: f.oneOf('Status', STATUSES).req, invoice_ref: f.text('Invoice ref', 40), invoiced_on: f.date('Invoiced on'),
  delivery_charge: f.num('Delivery charge', { max: 100000 }).req, notes: f.text('Notes', 2000),
}
router.patch('/orders/:id', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const v = parseFields(ORDER_FIELDS, body(req), { partial: true })
  const cols = Object.keys(v)
  if (!cols.length) throw new HttpError(400, 'Nothing to change.')
  const { rowCount } = await req.db.query(
    `update orders set ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2`,
    [oid, req.auth.userId, ...cols.map((c) => v[c])])
  if (!rowCount) throw new HttpError(404, 'Order not found.')
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, oid) })
})

router.delete('/orders/:id', async (req, res) => {
  const { rowCount } = await req.db.query('delete from orders where id = $1 and user_id = $2', [idOf(req.params.id, 'order'), req.auth.userId])
  if (!rowCount) throw new HttpError(404, 'Order not found.')
  res.json({ ok: true })
})

// Mark delivered. Optionally say what was really delivered / came back per line: { lines: [{ id, qty_delivered, qty_returned }] }.
// Lines you don't mention are taken as delivered in full.
router.post('/orders/:id/deliver', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const given = body(req).lines
  if (given != null && (!Array.isArray(given) || given.length > 100)) throw new HttpError(400, 'lines must be a list.')
  await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select status from orders where id = $1 and user_id = $2 for update', [oid, req.auth.userId])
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
    await c.query('update order_lines set qty_delivered = qty_ordered where order_id = $1 and user_id = $2 and qty_delivered is null', [oid, req.auth.userId])
    await c.query("update orders set status = 'delivered' where id = $1 and user_id = $2", [oid, req.auth.userId])
  })
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, oid) })
})

// ---- lines ---------------------------------------------------------------------------------
router.post('/orders/:id/lines', async (req, res) => {
  const oid = idOf(req.params.id, 'order')
  const l = parseFields(LINE_FIELDS, body(req), { partial: false })
  const lid = await req.db.tx(async (c) => {
    const { rows: [o] } = await c.query('select customer_id, delivery_date::text as d from orders where id = $1 and user_id = $2', [oid, req.auth.userId])
    if (!o) throw new HttpError(404, 'Order not found.')
    const unit = l.unit ?? (await loadSettings(c, req.auth.userId)).default_unit
    const price = await priceFor(c, o.customer_id, l.crop_id, unit, o.d, l.unit_price)
    const { rows: [r] } = await c.query(
      'insert into order_lines (user_id, order_id, crop_id, qty_ordered, unit, unit_price, notes) values ($1,$2,$3,$4,$5,$6,$7) returning id',
      [req.auth.userId, oid, l.crop_id, l.qty_ordered, unit, price, l.notes ?? null])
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
  const { rows: [r] } = await req.db.query(
    `update order_lines set ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2 returning order_id`,
    [idOf(req.params.id, 'line'), req.auth.userId, ...cols.map((c) => v[c])])
  if (!r) throw new HttpError(404, 'Order line not found.')
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, Number(r.order_id)) })
})
router.delete('/order-lines/:id', async (req, res) => {
  const { rows: [r] } = await req.db.query('delete from order_lines where id = $1 and user_id = $2 returning order_id', [idOf(req.params.id, 'line'), req.auth.userId])
  if (!r) throw new HttpError(404, 'Order line not found.')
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
  const { rows: [r] } = await req.db.query(
    `insert into order_payments (user_id, order_id${cols.map((c) => `, ${c}`).join('')})
     select $1, o.id${cols.map((_, i) => `, $${i + 3}`).join('')} from orders o where o.id = $2 and o.user_id = $1 returning id`,
    [req.auth.userId, oid, ...cols.map((c) => v[c])])
  if (!r) throw new HttpError(404, 'Order not found.')
  res.status(201).json({ ok: true, id: r.id, order: await loadOrder(req.db, req.auth.userId, oid) })
})
router.delete('/order-payments/:id', async (req, res) => {
  const { rows: [r] } = await req.db.query('delete from order_payments where id = $1 and user_id = $2 returning order_id', [idOf(req.params.id, 'payment'), req.auth.userId])
  if (!r) throw new HttpError(404, 'Payment not found.')
  res.json({ ok: true, order: await loadOrder(req.db, req.auth.userId, Number(r.order_id)) })
})

// ---- generate orders from the rota ---------------------------------------------------------
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/**
 * POST /orders/generate { from, to }  (at most 62 days)
 * For every date in the range, creates one order per regular customer whose rota lines fall due that day. Dates that already
 * have a rota order for that customer are skipped, so it is safe to run again. A line with no price gets price 0 and the whole
 * order is saved as a draft (listed in missing_prices) rather than inventing a price.
 */
router.post('/orders/generate', async (req, res) => {
  const b = body(req)
  const from = date(b.from, 'From')
  const to = date(b.to, 'To')
  if (to < from) throw new HttpError(400, 'To cannot be before From.')
  if (addDays(from, 62) < to) throw new HttpError(400, 'Generate at most 62 days at a time.')
  const result = await req.db.tx(async (c) => {
    const settings = await loadSettings(c, req.auth.userId)
    const { rows: [{ n }] } = await c.query(
      `select count(*)::int as n from customer_rota r join customers cu on cu.id = r.customer_id and cu.user_id = r.user_id
        where r.user_id = $1 and cu.active and r.cycle <> 'every' and (r.valid_to is null or r.valid_to >= $2) and r.valid_from <= $3`,
      [req.auth.userId, from, to])
    if (n > 0 && !settings.rota_week1_start) {
      throw new HttpError(400, 'Some customers are on alternate weeks. Set which week is week 1 (rota_week1_start) in settings first.')
    }
    const created = []
    let skipped = 0
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const { rows: due } = await c.query('select customer_id, crop_id, qty, unit from rota_due($1::date)', [d])
      const byCustomer = new Map()
      for (const r of due) {
        const k = String(r.customer_id)
        if (!byCustomer.has(k)) byCustomer.set(k, [])
        byCustomer.get(k).push(r)
      }
      for (const [cust, rows] of byCustomer) {
        const { rows: [ins] } = await c.query(
          `insert into orders (user_id, customer_id, order_date, delivery_date, source, status)
           values ($1,$2,$3,$4,'rota','confirmed') on conflict (user_id, customer_id, delivery_date) where source = 'rota' do nothing returning id`,
          [req.auth.userId, cust, d < todayIso() ? d : todayIso(), d])
        if (!ins) { skipped++; continue }
        const merged = new Map()                                   // same crop twice on one day (e.g. every-week + week1 line): add up
        const notes = []
        for (const r of rows) {
          const m = merged.get(r.crop_id)
          if (!m) merged.set(r.crop_id, { ...r })
          else if (m.unit === r.unit) m.qty += r.qty
          else notes.push(`crop ${r.crop_id} has rota lines in two different units on ${d}; only ${m.unit} was ordered`)
        }
        const missing = []
        for (const l of merged.values()) {
          const { rows: [p] } = await c.query('select price_for($1, $2, $3, $4)::float8 as p', [cust, l.crop_id, l.unit, d])
          if (p.p == null) missing.push(l.crop_id)
          await c.query(
            'insert into order_lines (user_id, order_id, crop_id, qty_ordered, unit, unit_price) values ($1,$2,$3,$4,$5,$6)',
            [req.auth.userId, ins.id, l.crop_id, l.qty, l.unit, p.p ?? 0])
        }
        if (missing.length) await c.query("update orders set status = 'draft' where id = $1 and user_id = $2", [ins.id, req.auth.userId])
        created.push({ id: ins.id, customer_id: Number(cust), delivery_date: d, status: missing.length ? 'draft' : 'confirmed', missing_prices: missing, notes })
      }
    }
    return { created, skipped }
  })
  res.status(201).json({ ok: true, created: result.created.length, skipped_existing: result.skipped, orders: result.created })
})
