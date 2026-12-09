import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { f } from './input.js'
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
    customer_id: f.id('Customer').req, crop_id: f.id('Crop').req,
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
