// Dates, money and numbers. Dates are ISO 'YYYY-MM-DD' strings: calendar days, so the arithmetic on them is done in UTC. "Today" is the day at the farm.
/** One shared empty list, so `data ?? NONE` keeps the same identity between renders (memo-friendly). */
/** Stock for a sale-or-return shop, not yet left there: still to be taken. */
export const toLeave = (o) => o.shop_stock && !o.shop_left && o.status === 'draft'
/** Gone: delivered, or left with its shop. */
export const gone = (o) => o.status === 'delivered' || (o.shop_stock && o.shop_left && o.status === 'draft')

export const NONE = Object.freeze([])
const FARM_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' })
let testDays = 0                                                    // the account that is testing can move its day (TestClock.jsx)
export const setTestDays = (n) => { testDays = n }
export const isoToday = () => addDays(FARM_DAY.format(new Date()), testDays)
export const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
export const daysBetween = (a, b) => Math.round((Date.parse(`${day10(b)}T00:00:00Z`) - Date.parse(`${day10(a)}T00:00:00Z`)) / 86400000)
export const isoDow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1                   // 1 = Monday ... 7 = Sunday
export const mondayOf = (iso) => addDays(iso, 1 - isoDow(iso))
// Rolling months, including the whole week at the boundary. Clamp to shorter months.
export function moneyRangeStart(today, range) {
  if (range === 'all') return '0001-01-01'
  const [year, month, day] = today.split('-').map(Number)
  const target = month - 1 - Number(range)
  const last = new Date(Date.UTC(year, target + 1, 0)).getUTCDate()
  return mondayOf(new Date(Date.UTC(year, target, Math.min(day, last) + 1)).toISOString().slice(0, 10))
}
export const day10 = (v) => (v ? String(v).slice(0, 10) : '')
export const fmt = (iso, opts) => (iso ? new Date(`${day10(iso)}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts }) : '—')
export const fmtDay = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' })
export const fmtShort = (iso) => fmt(iso, { day: 'numeric', month: 'short' })
export const fmtLong = (iso) => fmt(iso, { weekday: 'long', day: 'numeric', month: 'long' })
export const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']]
export const DAY_LONG = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** "Today", "Tomorrow", "Fri", "Fri 19 Dec": the shortest name that is still clear. */
export function dayName(iso) {
  const n = daysBetween(isoToday(), iso)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n === -1) return 'Yesterday'
  if (n > 1 && n < 7) return fmt(iso, { weekday: 'long' })
  return fmtDay(iso)
}

/** The same, for the middle of a sentence: "today", "tomorrow", "Friday". */
export const midDay = (iso) => dayName(iso).replace(/^(Today|Tomorrow|Yesterday)$/, (d) => d.toLowerCase())

let sign = '£'
/** The farm's currency sign (Setup). */
export const setCurrency = (code) => {
  try { sign = new Intl.NumberFormat('en-GB', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find((p) => p.type === 'currency').value } catch { sign = '£' }
}
export const moneySign = () => sign
export const money = (v, dp = 2) => {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  return `${n < 0 ? '−' : ''}${sign}${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`
}
/** A price as it goes in a box to be changed: 3.2 -> "3.20", 0.125 stays as it is, nothing stays empty. */
export const priceText = (v) => (v == null || v === '' ? '' : Number.isInteger(Math.round(Number(v) * 1e6) / 1e4) ? Number(v).toFixed(2) : String(Number(v)))
export const money0 = (v) => money(v, 0)
export const num = (v, dp = 0) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: dp }))
export const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(Math.abs(v) < 0.1 ? 1 : 0)}%`)
/** 850 g, 1.2 kg */
export const grams = (g) => (g == null ? '—' : Math.abs(g) >= 1000 ? `${num(g / 1000, g >= 10000 ? 0 : 1)} kg` : `${num(g)} g`)
export const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`

/** '' -> null, '12' -> 12: what a number box holds, ready to send. */
export const numOrNull = (v) => (v === '' || v == null ? null : Number(v))
export const groupBy = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r) } return m }
export const sum = (rows, f) => rows.reduce((a, r) => a + (Number(f(r)) || 0), 0)
