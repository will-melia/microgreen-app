import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, f, id as idOf, int, oneOf, optDate } from './input.js'
import { crud } from './crud.js'

// Customers, standing-order rota, prices and pack weights. Orders are in orders.js. All per user (req.db).
export const router = Router()
router.use(scoped)

export const CUSTOMER_TYPES = ['restaurant', 'cafe', 'farm_shop', 'online', 'market', 'private', 'other']
export const PATTERNS = ['standing', 'mixed', 'random']
export const TERMS = ['invoice', 'sale_and_return', 'cash', 'prepaid']

// One row per customer: orders, total sold, balance owed, last delivery. (Registered before /customers/:id.)
router.get('/customers/summary', async (req, res) => {
  const { rows } = await req.db.query(
    `select customer_id, name, order_pattern, active, orders, total_sold::float8 as total_sold, balance_owed::float8 as balance_owed,
            last_delivery::text as last_delivery, oldest_unpaid_delivery::text as oldest_unpaid_delivery
       from customer_sales where user_id = $1 order by name`, [req.auth.userId])
  res.json({ ok: true, count: rows.length, customers: rows })
})

// Deleting a customer would take their orders, invoices and payments with them, so it is only allowed before they have any.
router.delete('/customers/:id', async (req, _res, next) => {
  const { rows: [r] } = await req.db.query('select count(*)::int as n from orders where customer_id = $1 and user_id = $2', [idOf(req.params.id), req.auth.userId])
  if (r.n) throw new HttpError(409, `This customer has ${r.n} order${r.n === 1 ? '' : 's'}, so deleting them would erase your sales records. Pause them instead.`)
  next()
})

// Pause or resume a customer: { paused }. Pausing takes their coming standing orders off the orders and packing lists, and resuming puts back
// the ones still to come (db/07_sales.sql, customer_pause). Nothing is deleted.
router.post('/customers/:id/pause', async (req, res) => {
  const cid = idOf(req.params.id, 'customer')
  const paused = bool(body(req).paused, 'Paused')
  const uid = req.auth.userId
  const out = await req.db.tx(async (c) => {
    const { rows: [cu] } = await c.query('select active from customers where id = $1 and user_id = $2 for update', [cid, uid])
    if (!cu) throw new HttpError(404, 'Customer not found.')
    const held = async () => (await c.query(
      `select (count(*) filter (where paused_status is not null))::int as held, (count(*) filter (where status in ('draft','confirmed')))::int as still_on
         from orders where customer_id = $1 and user_id = $2 and delivery_date >= current_date`, [cid, uid])).rows[0]
    const before = await held()
    await c.query('update customers set active = $3 where id = $1 and user_id = $2', [cid, uid, !paused])
    const after = await held()
    return { taken_off: Math.max(0, after.held - before.held), put_back: Math.max(0, before.held - after.held), still_on: after.still_on }
  })
  res.json({ ok: true, paused, ...out })
})

crud(router, '/customers', {
  table: 'customers', order: 'name', filters: ['active', 'order_pattern', 'customer_type'],
  fields: {
    name: f.text('Name', 120).req,
    customer_type: f.oneOf('Customer type', CUSTOMER_TYPES),
    order_pattern: f.oneOf('Order pattern', PATTERNS),          // random = orders when they feel like it, no set amount, no rota
    terms: f.oneOf('Payment terms', TERMS),
    payment_days: f.int('Payment days', { min: 0, max: 365 }),
    contact_name: f.text('Contact name', 120), email: f.text('Email', 254), phone: f.text('Phone', 30),
    address_line1: f.text('Address', 120), town: f.text('Town', 80), postcode: f.text('Postcode', 12),
    delivery_notes: f.text('Delivery notes', 1000), notes: f.text('Notes', 2000), active: f.bool('Active'),
  },
})

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

// A whole standing order in one go: one customer, one delivery day, a start date, an optional end date and several products. It becomes one
// rota line per product. A 'random' customer has no standing order by definition, so they must be changed to 'mixed' first: make_regular does it.
router.post('/standing-orders', async (req, res) => {
  const b = body(req)
  const uid = req.auth.userId
  const customerId = idOf(b.customer_id, 'customer')
  const weekday = int(b.weekday, 'Delivery day', { min: 1, max: 7 })
  const cycle = b.cycle == null || b.cycle === '' ? 'every' : oneOf(b.cycle, ['every', 'week1', 'week2'], 'Which weeks')
  const from = date(b.valid_from, 'Start date')
  const to = optDate(b.valid_to, 'End date')
  if (to && to < from) throw new HttpError(400, 'The end date cannot be before the start date.')
  if (!Array.isArray(b.lines) || b.lines.length < 1 || b.lines.length > 100) throw new HttpError(400, 'A standing order needs 1 to 100 products.')
  const lines = b.lines.map((l) => ({ product: idOf(l?.product_id, 'product'), qty: int(l?.qty, 'Quantity', { min: 1, max: 100000 }) }))
  if (new Set(lines.map((l) => l.product)).size !== lines.length) throw new HttpError(400, 'The same product is on this standing order twice. Use one line and change its quantity.')
  const ids = await req.db.tx(async (c) => {
    const { rows: [cu] } = await c.query('select name, order_pattern, active from customers where id = $1 and user_id = $2 for update', [customerId, uid])
    if (!cu) throw new HttpError(404, 'Customer not found.')
    if (!cu.active) throw new HttpError(409, `${cu.name} is paused. Press Resume on the customer first.`)
    if (cu.order_pattern === 'random') {
      if (b.make_regular !== true) throw new HttpError(409, `${cu.name} is set to “Random”, so they cannot have a standing order. Change how they order first.`)
      await c.query("update customers set order_pattern = 'mixed' where id = $1 and user_id = $2", [customerId, uid])
    }
    const out = []
    for (const l of lines) {
      const { rows: [p] } = await c.query('select name from products where id = $1 and user_id = $2', [l.product, uid])
      if (!p) throw new HttpError(404, 'Product not found.')
      // two lines for the same product, day and weeks would both be delivered
      const { rowCount: clash } = await c.query(
        `select 1 from customer_rota where user_id = $1 and customer_id = $2 and product_id = $3 and weekday = $4 and cycle = $5
            and (valid_to is null or valid_to >= $6::date) and ($7::date is null or valid_from <= $7::date)`, [uid, customerId, l.product, weekday, cycle, from, to])
      if (clash) throw new HttpError(409, `${cu.name} already has ${p.name} on standing order for ${DAY_NAMES[weekday]} in that period. Change the quantity on that one, or end it first.`)
      const { rows: [r] } = await c.query(
        'insert into customer_rota (user_id, customer_id, product_id, weekday, cycle, qty, unit, valid_from, valid_to) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id',
        [uid, customerId, l.product, weekday, cycle, l.qty, 'each', from, to])
      out.push(r.id)
    }
    return out
  })
  res.status(201).json({ ok: true, count: ids.length, ids })
})

// Standing orders, line by line. The database refuses lines for 'random' customers.
crud(router, '/rota', {
  table: 'customer_rota', order: 'weekday, customer_id, crop_id', filters: ['customer_id', 'crop_id', 'weekday'],
  fields: {
    customer_id: f.id('Customer').req, product_id: f.id('Product'), crop_id: f.id('Crop'),     // a product (or, for older data, a crop): exactly one
    weekday: f.int('Weekday', { min: 1, max: 7 }).req,                         // 1 = Monday ... 7 = Sunday
    cycle: f.oneOf('Cycle', ['every', 'week1', 'week2']),
    qty: f.int('Quantity', { min: 1, max: 100000 }).req, unit: f.text('Unit', 20),
    valid_from: f.date('Valid from'), valid_to: f.date('Valid to'), notes: f.text('Notes', 1000),
  },
})

// Prices: no customer_id = your default price list; with a customer_id = that customer's own price.
crud(router, '/prices', {
  table: 'prices', order: 'crop_id, customer_id, valid_from desc', filters: ['customer_id', 'crop_id'],
  fields: {
    customer_id: f.id('Customer'), crop_id: f.id('Crop').req, unit: f.text('Unit', 20),
    unit_price: f.num('Price', { max: 100000 }).req, valid_from: f.date('Valid from'), valid_to: f.date('Valid to'),
    notes: f.text('Notes', 1000),
  },
})

// Grams in one unit sold, per crop (a punnet of radish = 50 g). Lets the forecast turn orders into trays.
crud(router, '/pack-weights', {
  table: 'pack_weights', order: 'crop_id, unit', filters: ['crop_id'],
  fields: { crop_id: f.id('Crop').req, unit: f.text('Unit', 20), grams: f.num('Grams', { min: 0, max: 100000, exclusiveMin: true }).req },
})
