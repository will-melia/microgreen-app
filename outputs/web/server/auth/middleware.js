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
  if (!e.entitled) throw new HttpError(402, 'A paid plan is needed to use the app.', 'plan_required')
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

/** Turns a Postgres constraint error into a message the user can act on, or null if it isn't one. */
function dbProblem(err) {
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
  const db = typeof err.code === 'string' && /^(22|23|42501)/.test(err.code) ? dbProblem(err) : null
  if (db) return res.status(db[0]).json({ ok: false, error: db[1] })
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status || 400).json({ ok: false, error: 'Invalid request body.' })
  }
  console.error(`${req.method} ${req.path}:`, err)
  res.status(500).json({ ok: false, error: 'Something went wrong.' })
}
