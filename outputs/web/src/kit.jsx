import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import Icon from './art/icons.jsx'
import { dayName, fmtDay, isoToday, num } from './lib.js'
import { at } from './base.js'

// The pieces every page is built from. Learn one of each and you know the whole app: a panel slides in from the side, a tile is tapped to add one,
// a stepper changes a number, and anything done with one tap can be undone from the message at the bottom.

// ---- messages with undo, and "are you sure" ------------------------------------------------------------------------
const bus = { toasts: [], ask: null, sheets: [], subs: new Set(), n: 0 }
const change = (patch) => { Object.assign(bus, patch); bus.snap = { toasts: bus.toasts, ask: bus.ask, sheets: bus.sheets }; bus.subs.forEach((f) => f()) }
bus.snap = { toasts: bus.toasts, ask: null, sheets: bus.sheets }
const useBus = () => useSyncExternalStore((f) => { bus.subs.add(f); return () => bus.subs.delete(f) }, () => bus.snap)

const drop = (id) => change({ toasts: bus.toasts.filter((t) => t.id !== id) })
/** Say what just happened. `undo` puts it back; `bad` is for something that went wrong. */
export function toast(text, { undo, action, bad = false } = {}) {
  const id = ++bus.n
  if (bad && !action && /\bupgrade\b/i.test(text)) action = { label: 'Upgrade', run: () => window.location.assign(at('/setup/billing')) }      // a trial limit
  change({ toasts: [...bus.toasts.slice(-2), { id, text, undo, action, bad }] })
  setTimeout(() => drop(id), undo || action ? 9000 : bad ? 7000 : 3500)
}
/** const yes = await ask({ title, text, yes: 'Delete', danger: true }) */
export const ask = (q) => new Promise((done) => change({ ask: { ...q, done } }))

/** Run a save, and say so if it fails. Returns the answer, or undefined when it failed. */
export async function tryTo(fn, done, opts) {
  try { const r = await fn(); if (done) toast(done, opts); return r ?? true } catch (e) { toast(e.message || 'That did not save. Try again.', { bad: true }) }
}

export function Messages() {
  const { toasts, ask: q, sheets } = useBus()
  // nothing outside an open panel can be tapped, so while one is open the messages live inside it
  return (
    <>
      {createPortal(<div className="toasts noprint" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`}>
            <Icon name={t.bad ? 'alert' : 'check'} /><span>{t.text}</span>
            {t.action && <button type="button" onClick={() => { drop(t.id); t.action.run() }}>{t.action.label}</button>}
            {t.undo && <button type="button" onClick={async () => { drop(t.id); await tryTo(t.undo, 'Put back') }}><Icon name="undo" />Undo</button>}
          </div>
        ))}
      </div>, sheets.at(-1) ?? document.body)}
      {q && <Asking q={q} />}
    </>
  )
}
function Asking({ q }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const end = (v) => { change({ ask: null }); q.done(v) }
  return (
    <dialog ref={ref} className="ask" onCancel={(e) => { e.preventDefault(); end(false) }} aria-labelledby="ask-t">
      <h2 id="ask-t">{q.title}</h2>
      {q.text && <p>{q.text}</p>}
      <div className="ask-go">
        <button type="button" className="btn" onClick={() => end(false)}>{q.no ?? 'Keep it'}</button>
        <button type="button" className={`btn ${q.danger ? 'danger' : 'primary'}`} onClick={() => end(true)} autoFocus>{q.danger && <Icon name="trash" />}{q.yes ?? 'Yes'}</button>
      </div>
    </dialog>
  )
}

// ---- panel ---------------------------------------------------------------------------------------------------------
/** Slides in from the right (from the bottom on a phone). Escape, the cross and a tap outside all close it. */
export function Sheet({ title, sub, art, onClose, children, foot, wide, tone }) {
  const ref = useRef(null)
  const id = useId()
  useEffect(() => {
    const d = ref.current
    if (!d.open) d.showModal()
    change({ sheets: [...bus.sheets, d] })
    return () => change({ sheets: bus.sheets.filter((x) => x !== d) })
  }, [])
  return (
    <dialog ref={ref} className={`sheet${wide ? ' wide' : ''}${tone ? ` tone-${tone}` : ''}`} aria-labelledby={id}
      onCancel={(e) => { if (e.target !== ref.current) return; e.preventDefault(); onClose() }} onMouseDown={(e) => { if (e.target === ref.current) onClose() }}>
      <div className="sheet-in">
        <header>
          {art}
          <div className="sheet-t"><h2 id={id}>{title}</h2>{sub && <p>{sub}</p>}</div>
          <button type="button" className="icon-btn" onClick={onClose}><Icon name="x" label="Close" /></button>
        </header>
        <div className="sheet-body">{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </dialog>
  )
}

// ---- buttons and choices -------------------------------------------------------------------------------------------
export function Btn({ icon, children, kind = '', busy, className = '', ...rest }) {
  return <button type="button" className={`btn ${kind} ${className}`} {...rest} disabled={rest.disabled || busy}>{icon && <Icon name={icon} />}{children && <span>{children}</span>}</button>
}

/** The big round tick. It fills in the moment it is pressed, then the row goes once it is saved. */
export function Tick({ label, onDo, tone = 'sow', disabled }) {
  const [on, setOn] = useState(false)
  const go = async () => { setOn(true); const ok = await onDo(); if (!ok) setOn(false) }
  return <button type="button" className={`tick tone-${tone}${on ? ' on' : ''}`} aria-label={label} title={label} disabled={on || disabled} onClick={go}><Icon name="check" /></button>
}

export function Seg({ value, onChange, options, label }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map(([k, text, icon]) => (
        <button key={k} type="button" className={value === k ? 'on' : ''} aria-pressed={value === k} onClick={() => onChange(k)}>{icon && <Icon name={icon} />}{text}</button>
      ))}
    </div>
  )
}

/** − 3 + : tap, or type the number. */
export function Stepper({ value, onChange, min = 0, max = 100000, step = 1, label, suffix, small }) {
  const n = Number(value) || 0
  const set = (v) => onChange(Math.max(min, Math.min(max, v)))
  return (
    <span className={`stepper${small ? ' small' : ''}${n > 0 ? ' has' : ''}`}>
      <button type="button" aria-label={`One less ${label ?? ''}`} disabled={n <= min} onClick={() => set(n - step)}><Icon name="minus" /></button>
      <input type="number" inputMode="numeric" min={min} max={max} aria-label={label} value={value ?? ''} onFocus={(e) => e.target.select()}
        onChange={(e) => onChange(e.target.value === '' ? '' : Math.max(0, Math.min(max, Math.round(Number(e.target.value)))))} onBlur={(e) => { if (e.target.value === '' || Number(e.target.value) < min) onChange(min) }} />
      <button type="button" aria-label={`One more ${label ?? ''}`} disabled={n >= max} onClick={() => set(n + step)}><Icon name="plus" /></button>
      {suffix && <i>{suffix}</i>}
    </span>
  )
}

/**
 * Tap a picture to add one; − and + then appear on it. items = [{ id, art, name, sub, flag }], value = { [id]: qty }.
 * Used wherever you say "how many of these": trays to sow, products in an order, a standing order.
 */
export function Tiles({ items, value, onChange, unit = '', max, empty }) {
  if (!items.length) return empty ?? null
  const set = (id, q) => { const next = { ...value }; if (q === 0) delete next[id]; else next[id] = q; onChange(next) }
  return (
    <ul className="tiles">
      {items.map((it) => {
        const q = value[it.id]
        const on = q != null
        return (
          <li key={it.id} className={`tile${on ? ' on' : ''}`}>
            <button type="button" className="tile-hit" title={it.full ?? it.name} aria-label={`Add one ${it.name}`} onClick={() => set(it.id, Math.min(max ?? 1e5, (Number(q) || 0) + 1))}>
              {it.art}<b>{it.name}</b>{!on && <small>{it.sub}</small>}
              {it.flag && !on && <em>{it.flag}</em>}
            </button>
            {on && <Stepper small value={q} max={max} label={`${it.name} ${unit}`} onChange={(v) => set(it.id, v)} />}
            {on && it.under}
          </li>
        )
      })}
    </ul>
  )
}

/** One-of-many chips. options = [[value, label, icon?]] */
export function Chips({ value, onChange, options, label }) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {options.map(([k, text, icon]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} className={value === k ? 'on' : ''} onClick={() => onChange(k)}>{icon && <Icon name={icon} />}{text}</button>
      ))}
    </div>
  )
}

/** Today unless you say otherwise: a small "Today" that opens a date box only when tapped. */
export function When({ value, onChange, label = 'Day', max = isoToday(), min }) {
  const [open, setOpen] = useState(value !== isoToday())
  if (!open) return <button type="button" className="when" onClick={() => setOpen(true)}><Icon name="calendar" />Today<i>change</i></button>
  return <label className="when"><Icon name="calendar" /><input type="date" aria-label={label} value={value} max={max} min={min} onChange={(e) => e.target.value && onChange(e.target.value)} autoFocus={value === isoToday()} /></label>
}

/** Delivery days as chips, with a calendar for anything else. */
export function DayPick({ value, onChange, days, label = 'Delivery day' }) {
  const list = days.includes(value) || !value ? days : [...days, value].sort()
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {list.map((d) => <button key={d} type="button" role="radio" aria-checked={value === d} className={value === d ? 'on' : ''} onClick={() => onChange(d)} title={fmtDay(d)}>{dayName(d)}</button>)}
      <label className="chip-date" title="Another day"><Icon name="calendar" /><span>Other</span><input type="date" aria-label={`${label}: another day`} value={value ?? ''} onChange={(e) => e.target.value && onChange(e.target.value)} /></label>
    </div>
  )
}

export function Field({ label, hint, children, wide, suffix }) {
  return <label className={`field${wide ? ' wide' : ''}`}><span>{label}</span>{suffix ? <span className="with-suffix">{children}<i>{suffix}</i></span> : children}{hint && <small>{hint}</small>}</label>
}
export function Switch({ on, onChange, children, disabled }) {
  return <button type="button" role="switch" aria-checked={on} disabled={disabled} className={`switch${on ? ' on' : ''}`} onClick={() => onChange(!on)}><i />{children && <span>{children}</span>}</button>
}
/** Details most people never need, one tap away. */
export function More({ label = 'More', children, open }) {
  return <details className="more" open={open}><summary><Icon name="down" />{label}</summary><div>{children}</div></details>
}

// ---- page furniture ------------------------------------------------------------------------------------------------
export function Head({ title, children, sub }) {
  return <header className="head"><div><h1>{title}</h1>{sub && <p>{sub}</p>}</div>{children && <div className="head-do">{children}</div>}</header>
}
export function Panel({ title, icon, tone, aside, children, className = '' }) {
  return (
    <section className={`panel ${tone ? `tone-${tone}` : ''} ${className}`}>
      {title && <header><h2>{icon && <Icon name={icon} />}{title}</h2>{aside}</header>}
      {children}
    </section>
  )
}
/** The first load, or an error. Cached data never shows "loading". */
export function Wait({ res }) {
  if (res?.error) return <p className="say bad" role="alert"><Icon name="alert" />{res.error}</p>
  if (res?.loading) return <div className="skeleton" aria-label="Loading" role="status"><i /><i /><i /></div>
  return null
}
/** Nothing here yet: a picture, what it is for, and the button that starts it. */
export function Empty({ art, title, children, action }) {
  return <div className="empty">{art}<b>{title}</b>{children && <p>{children}</p>}{action}</div>
}
export const Stat = ({ label, value, sub, tone }) => <div className={`stat${tone ? ` tone-${tone}` : ''}`}><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</div>
export const Tag = ({ tone = '', icon, children, title }) => <span className={`tag ${tone}`} title={title}>{icon && <Icon name={icon} />}{children}</span>

/** Show a long list a part at a time: const [shown, more] = useSome(rows, 30, filterKey) */
export function useSome(rows, size, resetKey = '') {
  const [at, setAt] = useState({ key: resetKey, pages: 1 })
  const pages = at.key === resetKey ? at.pages : 1
  const left = rows.length - pages * size
  return [rows.slice(0, pages * size), left > 0 ? <p className="show-more"><Btn onClick={() => setAt({ key: resetKey, pages: pages + 1 })}>Show {Math.min(left, size)} more</Btn><span>{num(rows.length - left)} of {num(rows.length)}</span></p> : null]
}
/** Busy + error for a form: const [run, busy, err] = useSave() */
export function useSave() {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const run = async (fn) => { setBusy(true); setErr(null); try { return (await fn()) ?? true } catch (e) { setErr(e.message || 'That did not save.') } finally { setBusy(false) } }
  return [run, busy, err, setErr]
}
export const Err = ({ msg }) => (msg ? <p role="alert" className="say bad"><Icon name="alert" />{msg}{/\bupgrade\b/i.test(msg) && <a href={at('/setup/billing')}>Upgrade</a>}</p> : null)
/** <form> whose Enter key saves. */
export const Form = ({ onSave, children, id }) => <form id={id} className="form" onSubmit={(e) => { e.preventDefault(); onSave() }}>{children}</form>
