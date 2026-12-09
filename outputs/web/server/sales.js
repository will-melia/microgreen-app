import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { f, id as idOf } from './input.js'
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
  if (r.n) throw new HttpError(409, `This customer has ${r.n} order${r.n === 1 ? '' : 's'}, so deleting them would erase your sales records. Edit them and untick “Still buying” instead.`)
  next()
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

// Standing orders. The database refuses lines for 'random' customers.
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
