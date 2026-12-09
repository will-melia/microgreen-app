export class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code }
}

export function normEmail(v) {
  if (typeof v !== 'string') return null
  const e = v.trim().toLowerCase()
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? e : null
}

/**
 * Phone numbers are only contact info for the AI/farm records, so they are stored exactly as typed
 * (just trimmed): no country code, no reformatting. Only text that clearly isn't a phone number is rejected.
 * Empty string => '' (meaning "clear").
 */
export function normPhone(v) {
  if (v === '' || v === null) return ''
  if (typeof v !== 'string') return null
  const typed = v.trim().replace(/\s+/g, ' ')
  if (typed === '') return ''
  const digits = typed.replace(/\D/g, '').length
  return /^[+\d\s().-]{1,30}$/.test(typed) && digits >= 6 && digits <= 20 ? typed : null
}

export function normName(v) {
  if (typeof v !== 'string') return null
  const n = v.trim().replace(/\s+/g, ' ')
  return n.length >= 1 && n.length <= 80 && !/[\u0000-\u001f<>]/.test(n) ? n : null
}

export const isString = (v, max = 2048) => typeof v === 'string' && v.length > 0 && v.length <= max
