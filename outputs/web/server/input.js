// Input validation helpers shared by every route file. Each throws HttpError(400) with a message fit to show the user.
import { HttpError } from './auth/validate.js'

export const body = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {})

export function date(v, field) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))
      || new Date(v).toISOString().slice(0, 10) !== v) throw new HttpError(400, `${field} must be a date (YYYY-MM-DD).`)
  return v
}
/** Optional date: '' / null / undefined => null. */
export const optDate = (v, field) => (v === '' || v == null ? null : date(v, field))

export function int(v, field, { min = 1, max = 10000 } = {}) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${field} must be a whole number from ${min} to ${max}.`)
  return n
}
/** Optional number: '' / null / undefined => null. */
export function num(v, field, { min = 0, max = 1e7, exclusiveMin = false } = {}) {
  if (v === '' || v == null) return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n > max || (exclusiveMin ? n <= min : n < min)) {
    throw new HttpError(400, `${field} must be a number${exclusiveMin ? ' above' : ' from'} ${min} to ${max}.`)
  }
  return n
}
export function text(v, field, max) {
  if (v === '' || v == null) return null
  if (typeof v !== 'string' || v.length > max) throw new HttpError(400, `${field} must be text up to ${max} characters.`)
  const t = v.trim()
  return t === '' ? null : t
}
export const id = (v, field = 'id') => {
  if (!/^\d{1,15}$/.test(String(v))) throw new HttpError(400, `Invalid ${field}.`)
  return Number(v)
}
/** Optional id: '' / null / undefined => null. */
export const optId = (v, field) => (v === '' || v == null ? null : id(v, field))
export function oneOf(v, list, field) {
  if (!list.includes(v)) throw new HttpError(400, `${field} must be one of: ${list.join(', ')}.`)
  return v
}
export function bool(v, field) {
  if (v === true || v === 'true') return true
  if (v === false || v === 'false') return false
  throw new HttpError(400, `${field} must be true or false.`)
}
/** Array of ISO weekdays (1 = Monday ... 7 = Sunday), de-duplicated and sorted. */
export function days(v, field) {
  if (v == null || v === '') return []
  if (!Array.isArray(v) || v.length > 7) throw new HttpError(400, `${field} must be a list of weekdays 1 to 7.`)
  const out = [...new Set(v.map((d) => int(d, field, { min: 1, max: 7 })))]
  return out.sort((a, b) => a - b)
}
export const required = (v, field) => {
  if (v === null || v === undefined || v === '') throw new HttpError(400, `${field} is required.`)
  return v
}

// Field builders for crud.js. f.text('Name', 120) is an optional field; f.text('Name', 120).req must be given and non-empty.
const field = (label, parse, required = false) => ({ label, parse, required, get req() { return field(label, parse, true) } })
export const f = {
  text: (label, max) => field(label, (v) => text(v, label, max)),
  int: (label, opts) => field(label, (v) => (v === '' || v == null ? null : int(v, label, opts))),
  num: (label, opts) => field(label, (v) => num(v, label, opts)),
  date: (label) => field(label, (v) => optDate(v, label)),
  id: (label) => field(label, (v) => optId(v, label)),
  oneOf: (label, list) => field(label, (v) => (v === '' || v == null ? null : oneOf(v, list, label))),
  bool: (label) => field(label, (v) => (v === '' || v == null ? null : bool(v, label))),
}
