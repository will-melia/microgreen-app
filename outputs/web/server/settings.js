import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, days, int, num, text } from './input.js'

// Per-user settings: currency, timezone, the alternate-week rota anchor, working days and tray size.
export const router = Router()
router.use(scoped)

export const DEFAULT_SETTINGS = {
  currency: 'GBP', timezone: 'Europe/London', rota_week1_start: null,
  planting_days: [], harvest_days: [], delivery_days: [],
  tray_name: null, tray_length_cm: null, tray_width_cm: null, default_unit: 'punnet',
  invoice_prefix: 'INV-', invoice_next_no: 1, payment_details: null,
  forecast_enabled: false, forecast_margin: 0, forecast_days: null,
}

/** This user's settings, or the defaults (saved: false) until they save some. */
export async function loadSettings(db, userId) {
  const { rows: [s] } = await db.query(
    `select currency, timezone, rota_week1_start::text as rota_week1_start, planting_days, harvest_days, delivery_days,
            tray_name, tray_length_cm::float8 as tray_length_cm, tray_width_cm::float8 as tray_width_cm, default_unit,
            invoice_prefix, invoice_next_no, payment_details, forecast_enabled, forecast_margin, forecast_days
       from user_settings where user_id = $1`, [userId])
  return s ? { ...s, saved: true } : { ...DEFAULT_SETTINGS, saved: false }
}

router.get('/settings', async (req, res) => {
  res.json({ ok: true, settings: await loadSettings(req.db, req.auth.userId) })
})

const PARSERS = {
  forecast_enabled: (v) => bool(v, 'Predict orders'),
  forecast_margin: (v) => int(v, 'Spare percentage', { min: 0, max: 100 }),
  forecast_days: (v) => v == null || v === '' ? null : int(v, 'Days ahead', { min: 7, max: 42 }),
  currency: (v) => {
    const c = typeof v === 'string' ? v.trim().toUpperCase() : ''
    if (!/^[A-Z]{3}$/.test(c)) throw new HttpError(400, 'Currency must be a 3-letter code such as GBP.')
    return c
  },
  timezone: (v) => {
    try { new Intl.DateTimeFormat('en', { timeZone: v }); return v } catch { throw new HttpError(400, 'Unknown timezone, e.g. Europe/London.') }
  },
  rota_week1_start: (v) => {
    if (v === '' || v == null) return null
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) {
      throw new HttpError(400, 'Week 1 start must be a date (YYYY-MM-DD).')
    }
    return v
  },
  planting_days: (v) => days(v, 'Planting days'),
  harvest_days: (v) => days(v, 'Harvest days'),
  delivery_days: (v) => days(v, 'Delivery days'),
  tray_name: (v) => text(v, 'Tray name', 60),
  tray_length_cm: (v) => num(v, 'Tray length (cm)', { min: 0, max: 1000, exclusiveMin: true }),
  tray_width_cm: (v) => num(v, 'Tray width (cm)', { min: 0, max: 1000, exclusiveMin: true }),
  invoice_prefix: (v) => text(v, 'Invoice prefix', 20) ?? '',
  invoice_next_no: (v) => int(v, 'Next invoice number', { min: 1, max: 99999999 }),
  payment_details: (v) => text(v, 'How to pay', 1000),
  default_unit: (v) => { const t = text(v, 'Selling unit', 20); if (!t) throw new HttpError(400, 'Selling unit is required.'); return t },
}

// Send only the settings you want to change; the rest keep their value.
router.put('/settings', async (req, res) => {
  const b = body(req)
  const keys = Object.keys(PARSERS).filter((k) => k in b)
  if (!keys.length) throw new HttpError(400, 'Nothing to change.')
  const vals = keys.map((k) => PARSERS[k](b[k]))
  await req.db.query(
    `insert into user_settings (user_id, ${keys.join(', ')}) values ($1, ${keys.map((_, i) => `$${i + 2}`).join(', ')})
     on conflict (user_id) do update set ${keys.map((k) => `${k} = excluded.${k}`).join(', ')}`,
    [req.auth.userId, ...vals])
  res.json({ ok: true, settings: await loadSettings(req.db, req.auth.userId) })
})
