import { useState } from 'react'
import { Link } from 'react-router-dom'

// Small shared pieces for the pages: number/date formatting, the card frame, and form helpers. Dates are ISO 'YYYY-MM-DD' strings in UTC.
/** One shared empty list, so `data ?? NONE` keeps the same identity between renders (memo-friendly). */
export const NONE = Object.freeze([])
export const isoToday = () => new Date().toISOString().slice(0, 10)
export const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
export const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7))
export const day10 = (v) => (v ? String(v).slice(0, 10) : '')
export const fmt = (iso, opts) => (iso ? new Date(`${day10(iso)}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts }) : '—')
export const fmtDay = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' })
export const fmtShort = (iso) => fmt(iso, { day: 'numeric', month: 'short' })
export const fmtMonth = (iso) => fmt(iso, { month: 'short', year: '2-digit' })

export const gbp = (v, dp = 2) => {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  return `${n < 0 ? '−' : ''}£${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`
}
export const gbp0 = (v) => gbp(v, 0)
export const num = (v, dp = 0) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: dp }))
export const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`)

export function Card({ title, aside, children, className = '', id }) {
  return (
    <section className={`card ${className}`} aria-labelledby={id}>
      <header className="card-head">
        <h2 id={id}>{title}</h2>
        {aside && <div className="card-aside">{aside}</div>}
      </header>
      {children}
    </section>
  )
}

export function PageHead({ title, sub, children }) {
  return (
    <div className="dash-head">
      <div>
        <h1>{title}</h1>
        {sub && <p className="lede" style={{ margin: '4px 0 0' }}>{sub}</p>}
      </div>
      {children && <div className="head-actions">{children}</div>}
    </div>
  )
}

/** Shows the first-ever load or an error. Cached data never shows "loading": see data.jsx. */
export const Status = ({ res, empty, emptyText }) => {
  if (res?.error) return <p className="state err" role="alert">{res.error}</p>
  if (res?.loading) return <p className="state">Loading…</p>
  if (empty) return <p className="state">{emptyText}</p>
  return null
}

export function Seg({ value, onChange, options, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([k, text]) => (
        <button key={k} type="button" className={`plain${value === k ? ' on' : ''}`} aria-pressed={value === k} onClick={() => onChange(k)}>{text}</button>
      ))}
    </div>
  )
}

/** Runs an async action and keeps the error message for a form: const [run, busy, err] = useAction(). */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const run = async (fn) => {
    setBusy(true); setErr(null)
    try { return await fn() } catch (e) { setErr(e.message || 'Something went wrong.') } finally { setBusy(false) }
  }
  return [run, busy, err, setErr]
}

export const Err = ({ msg }) => (msg ? <p role="alert" className="form-err">{msg}</p> : null)

export const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']]

/** Cost cell: a logged number, or why there isn't one. */
export function CostCell({ value, snapshot }) {
  if (value != null) return <span className="mono" title={`Logged ${snapshot?.as_of ?? ''}`}>{gbp(value)}</span>
  return <span className="chip wait" title={(snapshot?.missing ?? []).join('; ') || 'No cost logged'}>No cost</span>
}

/** The crops a dropdown offers: the ones switched on as growing (Crops page), plus any already chosen in the form being edited. */
export const growingCrops = (crops, ...chosen) => crops.filter((c) => c.growing || chosen.some((id) => String(id) === String(c.id)))
export const AddCropHint = () => <p className="foot">Only crops you grow are listed. <Link to="/crops">Add another crop</Link> on the Crops page.</p>

/** Show a long list a page at a time: const [shown, moreButton] = useMore(rows, 30, filterKey). A new filterKey starts from the top again. */
export function useMore(rows, size = Infinity, resetKey = '') {
  const [at, setAt] = useState({ key: resetKey, pages: 1 })
  const pages = at.key === resetKey ? at.pages : 1
  const left = rows.length - pages * size
  return [size === Infinity ? rows : rows.slice(0, pages * size),
    left > 0 ? <p className="foot more"><button type="button" onClick={() => setAt({ key: resetKey, pages: pages + 1 })}>Load another {Math.min(left, size)}</button> <span>{rows.length - left} of {rows.length} shown</span></p> : null]
}
