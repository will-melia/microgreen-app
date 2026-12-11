import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, f, id as idOf, int, oneOf, optDate } from './input.js'
import { crud } from './crud.js'
import { upToDate } from './automatic.js'
import { todayIso } from './dates.js'

// Customers, standing-order rota, prices and pack weights. Orders are in orders.js. All per user (req.db).
export const router = Router()
router.use(scoped)

export const CUSTOMER_TYPES = ['restaurant', 'cafe', 'farm_shop', 'online', 'market', 'private', 'other']
export const PATTERNS = ['standing', 'mixed', 'random']
export const TERMS = ['invoice', 'sale_and_return', 'cash', 'prepaid']
// How far each person has got with you (db/17_customer_stage.sql). Only someone at 'customer' can be active or paused; the database keeps that true.
export const STAGES = ['researched', 'contacted', 'follow_up', 'sampled', 'customer', 'dormant', 'lost', 'do_not_contact']

// One row per customer: orders, total sold, balance owed, last delivery. (Registered before /customers/:id.)
router.get('/customers/summary', upToDate, async (req, res) => {
  const { rows } = await req.db.query(
    `select s.customer_id, s.name, s.order_pattern, c.stage, s.active, s.orders, s.total_sold::float8 as total_sold, s.balance_owed::float8 as balance_owed,
            s.last_delivery::text as last_delivery, s.oldest_unpaid_delivery::text as oldest_unpaid_delivery
       from customer_sales s join customers c on c.id = s.customer_id and c.user_id = s.user_id where s.user_id = $1 order by s.name`, [req.auth.userId])
  res.json({ ok: true, count: rows.length, customers: rows })
})

// Deleting a customer would take their orders, invoices and payments with them, so it is only allowed before they have any.
router.delete('/customers/:id', async (req, _res, next) => {
  const { rows: [r] } = await req.db.query(
    `select count(o.id)::int as n, bool_or(c.stage = 'customer') as buys from customers c left join orders o on o.customer_id = c.id and o.user_id = c.user_id
      where c.id = $1 and c.user_id = $2`, [idOf(req.params.id), req.auth.userId])
  if (r.n) throw new HttpError(409, `This customer has ${r.n} order${r.n === 1 ? '' : 's'}, so deleting them would erase your sales records.${r.buys ? ' Pause them instead.' : ''}`)
  next()
})

// Pause or resume a customer: { paused }. Pausing takes their coming standing orders off the orders and packing lists, and resuming puts back
// the ones still to come (db/07_sales.sql, customer_pause). Nothing is deleted. Only a customer can be paused: anyone else is moved by their stage
// (PATCH /customers/:id { stage }), which takes standing orders off and puts them back in the same way.
router.post('/customers/:id/pause', async (req, res) => {
  const cid = idOf(req.params.id, 'customer')
  const paused = bool(body(req).paused, 'Paused')
  const uid = req.auth.userId
  const out = await req.db.tx(async (c) => {
    const { rows: [cu] } = await c.query('select name, stage from customers where id = $1 and user_id = $2 for update', [cid, uid])
    if (!cu) throw new HttpError(404, 'Customer not found.')
    if (cu.stage !== 'customer') throw new HttpError(409, `${cu.name} is not a customer at the moment, so there is nothing to pause. Make them a customer first.`)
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
  table: 'customers', order: 'name', filters: ['active', 'stage', 'order_pattern', 'customer_type'],
  fields: {
    name: f.text('Name', 120).req,
    customer_type: f.oneOf('Customer type', CUSTOMER_TYPES),
    order_pattern: f.oneOf('Order pattern', PATTERNS),          // random = orders when they feel like it, no set amount, no rota
    terms: f.oneOf('Payment terms', TERMS),
    payment_days: f.int('Payment days', { min: 0, max: 365 }),
    contact_name: f.text('Contact name', 120), email: f.text('Email', 254), phone: f.text('Phone', 30),
    address_line1: f.text('Address', 120), town: f.text('Town', 80), postcode: f.text('Postcode', 12),
    delivery_notes: f.text('Delivery notes', 1000), notes: f.text('Notes', 2000), active: f.bool('Active'),
    stage: f.oneOf('Stage', STAGES),                             // a new one is a customer unless you say otherwise; moving someone in or out of 'customer' sets active
  },
})

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

// A whole standing order in one go: one customer, one delivery day, a start date, an optional end date and several products. It becomes one
// rota line per product. Someone who was not a customer yet becomes one (the database does that). A 'random' customer has no standing order by
// definition, so they must be changed to 'mixed' first: make_regular does it.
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
    const { rows: [cu] } = await c.query('select name, order_pattern, active, stage from customers where id = $1 and user_id = $2 for update', [customerId, uid])
    if (!cu) throw new HttpError(404, 'Customer not found.')
    if (cu.stage === 'customer' && !cu.active) throw new HttpError(409, `${cu.name} is paused. Press Resume on the customer first.`)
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

// Change a standing order: "from now on, this customer gets exactly this on this day". What was on it before is ended yesterday and what is
// on it now starts today, so past weeks keep what they had. No products = the standing order ends.
//   { customer_id, weekday, cycle, lines: [{ product_id, qty }], was?: { weekday, cycle } (when the day or weeks change), ends_on? }
// cycle: 'every' week, or 'fortnight' with first_on = the first delivery day (the app works out which alternate week that is).
router.put('/standing-orders', async (req, res) => {
  const b = body(req)
  const uid = req.auth.userId
  const customerId = idOf(b.customer_id, 'customer')
  const weekday = int(b.weekday, 'Delivery day', { min: 1, max: 7 })
  const asked = b.cycle == null || b.cycle === '' ? 'every' : oneOf(b.cycle, ['every', 'fortnight', 'week1', 'week2'], 'Which weeks')
  const firstOn = asked === 'fortnight' ? date(b.first_on, 'First delivery') : null
  const endsOn = optDate(b.ends_on, 'End date')
  const startsOn = optDate(b.starts_on, 'Start date')
  const today = todayIso()
  if (endsOn && endsOn < today) throw new HttpError(400, 'The end date has already passed.')
  if (endsOn && startsOn && endsOn < startsOn) throw new HttpError(400, 'The end date is before the start date.')
  if (!Array.isArray(b.lines) || b.lines.length > 100) throw new HttpError(400, 'A standing order can have up to 100 products.')
  const lines = b.lines.map((l) => ({ product: idOf(l?.product_id, 'product'), qty: int(l?.qty, 'Quantity', { min: 1, max: 100000 }) }))
  if (new Set(lines.map((l) => l.product)).size !== lines.length) throw new HttpError(400, 'The same product is on this standing order twice. Use one line and change its quantity.')
  const out = await req.db.tx(async (c) => {
    const { rows: [cu] } = await c.query('select name, order_pattern from customers where id = $1 and user_id = $2 for update', [customerId, uid])
    if (!cu) throw new HttpError(404, 'Customer not found.')
    let cycle = asked
    if (asked === 'fortnight') {
      await c.query('insert into user_settings (user_id, rota_week1_start) values ($1, $2) on conflict (user_id) do update set rota_week1_start = coalesce(user_settings.rota_week1_start, excluded.rota_week1_start)', [uid, firstOn])
      const { rows: [w] } = await c.query('select rota_week_of($2::date, rota_week1_start) as n from user_settings where user_id = $1', [uid, firstOn])
      cycle = `week${w.n}`
    }
    const was = b.was == null ? { weekday, cycle } : { weekday: int(b.was.weekday, 'Delivery day', { min: 1, max: 7 }), cycle: oneOf(b.was.cycle, ['every', 'week1', 'week2'], 'Which weeks') }
    if (lines.length && cu.order_pattern === 'random') await c.query("update customers set order_pattern = 'mixed' where id = $1 and user_id = $2", [customerId, uid])
    const { rows: had } = await c.query(
      `select id, product_id, qty, valid_from::text as valid_from, valid_to::text as valid_to from customer_rota
        where user_id = $1 and customer_id = $2 and weekday = $3 and cycle = $4 and product_id is not null and (valid_to is null or valid_to >= $5::date) for update`,
      [uid, customerId, was.weekday, was.cycle, today])
    const stays = was.weekday === weekday && was.cycle === cycle
    const until = 'ends_on' in b ? endsOn : had.find((h) => h.valid_to)?.valid_to ?? null
    // a start date still to come is kept when only the amounts change
    const from = 'starts_on' in b ? (startsOn && startsOn > today ? startsOn : today)
      : had.length && had.every((h) => h.valid_from > today) ? had.map((h) => h.valid_from).sort()[0] : today
    const done = new Set()
    for (const h of had) {
      const want = lines.find((l) => l.product === h.product_id)
      if (stays && want && want.qty === h.qty && h.valid_to === until && (from === today ? h.valid_from <= today : h.valid_from === from) && !done.has(want.product)) { done.add(want.product); continue }
      if (h.valid_from >= today) await c.query('delete from customer_rota where id = $1 and user_id = $2', [h.id, uid])
      else await c.query('update customer_rota set valid_to = $3::date - 1 where id = $1 and user_id = $2', [h.id, uid, today])
    }
    for (const l of lines) {
      if (done.has(l.product)) continue
      const { rows: [p] } = await c.query('select name from products where id = $1 and user_id = $2', [l.product, uid])
      if (!p) throw new HttpError(404, 'Product not found.')
      const { rowCount: clash } = await c.query(
        `select 1 from customer_rota where user_id = $1 and customer_id = $2 and product_id = $3 and weekday = $4 and cycle = $5 and (valid_to is null or valid_to >= $6::date)`,
        [uid, customerId, l.product, weekday, cycle, today])
      if (clash) throw new HttpError(409, `${cu.name} already has ${p.name} on standing order for ${DAY_NAMES[weekday]}. Change it there instead.`)
      await c.query('insert into customer_rota (user_id, customer_id, product_id, weekday, cycle, qty, unit, valid_from, valid_to) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [uid, customerId, l.product, weekday, cycle, l.qty, 'each', from, until])
    }
    return { cycle }
  })
  res.json({ ok: true, weekday, cycle: out.cycle, count: lines.length })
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
