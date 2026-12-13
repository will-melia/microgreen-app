import { config } from '../config.js'
import { pool, userDb } from '../db.js'
import { entitlement } from '../entitlement.js'
import { verifyAccessToken } from './tokens.js'
import { HttpError } from './validate.js'

/** Verifies the Bearer access token (stateless). Sets req.auth = { userId, role }. */
export async function requireAuth(req, _res, next) {
  const m = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(req.get('authorization') || '')
  if (!m) throw new HttpError(401, 'Authentication required.')
  try {
    const p = await verifyAccessToken(m[1])
    req.auth = { userId: p.sub, role: p.role, jti: p.jti }
  } catch {
    throw new HttpError(401, 'Invalid or expired token.')
  }
  next()
}

/**
 * requireAuth + plan check + req.db. Free accounts get 402 here (they can still sign in, onboard and see /api/billing).
 * Every query through req.db runs as that user, under row-level security (see db.js).
 */
export const scoped = [requireAuth, async (req, _res, next) => {
  const e = await entitlement(req.auth.userId)
  if (!e.active) throw new HttpError(401, 'Invalid or expired token.')
  if (!e.entitled) throw new HttpError(402, 'Your subscription has ended. Subscribe to carry on.', 'plan_required')
  req.db = userDb(req.auth.userId)
  next()
}]

/**
 * For sensitive routes: re-reads the user so role changes / disabling apply immediately
 * rather than after the access token expires. Sets req.user.
 */
export const requireRole = (...roles) => async (req, res, next) => {
  await requireAuth(req, res, () => {})
  const { rows: [u] } = await pool.query("select * from users where id=$1 and status='active'", [req.auth.userId])
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  if (!roles.includes(u.role)) throw new HttpError(403, 'You do not have permission to do that.')
  req.user = u
  next()
}

/** CSRF defence for cookie-authenticated endpoints: SameSite=Strict cookie + Origin must match. */
export function sameOriginOnly(req, _res, next) {
  const origin = req.get('origin')
  if (origin && origin !== config.appOrigin) throw new HttpError(403, 'Cross-origin request refused.')
  next()
}

export function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store')
  next()
}

// What a refused value means, in words that say what to do about it. Keyed by constraint (or unique index) name.
const RULES = {
  orders_check: 'The delivery date cannot be before the order date.',
  order_lines_check: 'You cannot return more than was delivered.',
  order_lines_order_product_key: 'The same product is on this order twice. Use one line and change its quantity.',
  order_lines_order_id_crop_id_key: 'The same crop is on this order twice. Use one line and change its quantity.',
  customers_user_id_name_key: 'You already have a customer with that name.',
  products_user_id_name_key: 'You already have a product with that name.',
  cost_items_user_id_name_key: 'You already have a cost item with that name.',
  customer_rota_product_key: 'That customer already has a standing order for this product on that day. Change the quantity on the existing one.',
  customer_rota_check: 'The end date cannot be before the start date.',
  customer_rota_crop_or_product: 'Choose a product for this standing order.',
  product_prices_key: 'There is already a price for this product starting on that day. Edit that one instead.',
  product_prices_check: 'The end date cannot be before the start date.',
  prices_check: 'The end date cannot be before the start date.',
  recipe_lines_dates_check: 'The end date cannot be before the start date.',
  recipe_lines_needs_amount: 'Enter an amount per tray, or tick “Seed from planting guide”.',
  recipe_lines_not_both: 'Either enter an amount or tick “Seed from planting guide”, not both.',
  equipment_resale_below_price: 'The resale value cannot be more than the price.',
  equipment_needs_years: 'Enter how many years it will last.',
  equipment_needs_uses: 'Enter how many uses it will last.',
  overheads_dates_check: 'The end date cannot be before the start date.',
  overheads_needs_amount: 'Enter the amount and how often you pay it.',
  overheads_needs_estimate: 'Enter the watts, hours per day and price per kWh.',
  experiments_check: 'The end date cannot be before the start date.',
  mix_components_check: 'A mix cannot contain itself.',
  pack_weights_user_id_crop_id_unit_key: 'That crop already has a pack weight for this unit. Edit that one instead.',
  seed_batches_product_url_check: 'The product link must start with http:// or https://.',
}

/** Turns a Postgres constraint error into a message the user can act on, or null if it isn't one. */
function dbProblem(err) {
  if (err.constraint && RULES[err.constraint]) return [err.code === '23505' ? 409 : 400, RULES[err.constraint]]
  switch (err.code) {
    case '23505': return [409, 'That already exists.']
    case '23503': return /still referenced/.test(err.detail || '')
      ? [409, 'That is still in use, so it cannot be deleted.']
      : [400, 'That refers to something that does not exist.']
    case '23514': return err.constraint ? [400, `That value is not allowed (${err.constraint}).`] : [400, err.message]   // our triggers raise readable messages
    case '23P01': return [409, err.message]                      // our overlap trigger raises a readable message
    case '23502': return [400, 'A required field is missing.']
    case '42501': return [400, 'That refers to something that is not yours or does not exist.']      // row-level security refusal
    case '22P02': case '22003': case '22007': case '22008': return [400, 'A value is not valid.']
    default: return null
  }
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) return res.status(err.status).json({ ok: false, error: err.message, code: err.code })
  if (err.code === 'MG403') return res.status(402).json({ ok: false, error: err.message, code: 'trial_limit' })   // db/29_trial.sql
  const db = typeof err.code === 'string' && /^(22|23|42501)/.test(err.code) ? dbProblem(err) : null
  if (db) return res.status(db[0]).json({ ok: false, error: db[1] })
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status || 400).json({ ok: false, error: 'Invalid request body.' })
  }
  console.error(`${req.method} ${req.path}:`, err)
  res.status(500).json({ ok: false, error: 'Something went wrong.' })
}
