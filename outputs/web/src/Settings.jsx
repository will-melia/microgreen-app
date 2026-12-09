import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api as authedFetch } from './auth.jsx'
import { invalidate } from './data.jsx'
import './Settings.css'

// The "variables" page: every cost, name and price the farm's numbers are built from, in one place.
// It adds no new server routes: it reads and writes the existing /api/costs and /api/settings routes.
//   - Seed price and seed per tray are READ from the seed batch log (one source of truth, edited on the Seed batches page).
//   - Compost, packaging, running costs, equipment and invoice details are edited here. Selling prices belong to products.
// Self-contained on purpose (own fetch wrapper, own styles prefixed `vr-`), so it does not depend on the shared data/ui helpers.

// auth.jsx's api() resolves to { ok:false, error }; this wrapper throws so forms can show the message.
async function api(path, opts) {
  const r = await authedFetch(path, opts)
  if (!r.ok) throw new Error(r.error || 'Request failed.')
  return r
}

/** The cost item with this name, made if needed. Buying the same thing again, or a new price for the water bill, reuses the item. */
async function itemFor({ name, kind, unit, category }) {
  const { items } = await api('/api/costs/items')      // asked afresh, so a retry after a half-finished save finds the item
  const same = items.find((i) => i.kind === kind && i.name.toLowerCase() === name.toLowerCase())
  if (!same) return (await api('/api/costs/items', { method: 'POST', body: { name, kind, unit, category } })).id
  if (kind === 'consumable' && same.unit !== unit) throw new Error(`“${same.name}” is already counted in ${same.unit}. Use the same unit, or give this one another name.`)
  if (same.archived) await api(`/api/costs/items/${same.id}`, { method: 'PATCH', body: { archived: false } })
  return same.id
}

const today = () => new Date().toISOString().slice(0, 10)
const dayBefore = (iso) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10) }
const day = (v) => (v ? String(v).slice(0, 10) : '')
const dmy = (v) => (v ? new Date(`${day(v)}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const num = (v, dp = 2) => (v == null || v === '' ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: dp }))

/** Money formatter in the farm's currency. Small unit costs (a penny of compost per litre) keep their extra decimals. */
function moneyFor(currency) {
  const make = (max) => { try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: max }) } catch { return new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: max }) } }
  const f2 = make(2), f4 = make(4), f6 = make(6)
  // m(v) keeps extra decimals for tiny unit costs; m(v, true) is always whole pence (costs per tray, totals)
  return (v, pence) => {
    if (v == null || v === '' || Number.isNaN(Number(v))) return '—'
    const n = Number(v), a = Math.abs(n)
    return (pence || a === 0 || a >= 1 ? f2 : a >= 0.01 ? f4 : f6).format(n)
  }
}

const CAT = {
  seed: 'Seed', compost: 'Compost', packaging: 'Packaging', label: 'Label', tray: 'Trays', tool: 'Tools', light: 'Lights',
  shelving: 'Shelving', electricity: 'Electricity', water: 'Water', rent: 'Rent', labour: 'Labour', delivery: 'Delivery', other: 'Other',
}
const catOptions = (list) => (draft, row) => {
  const all = new Set(list); if (row?.category) all.add(row.category)
  return [...all].map((c) => [c, CAT[c] ?? c])
}
const METHOD = { latest: 'Latest purchase price', average_recent: 'Average of recent purchases' }
const DEPRECIATION = { straight_line: 'Spread over years', per_use: 'Per tray sown', expense_now: 'Cost in full when bought' }
const FREQ = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']

// ------------------------------------------------------------------ small building blocks
function Section({ id, title, lede, children }) {
  return (
    <section className="st-card" id={`st-${id}`} aria-labelledby={`st-${id}-h`}>
      <h2 id={`st-${id}-h`}>{title}</h2>
      {lede && <p className="st-lede">{lede}</p>}
      {children}
    </section>
  )
}

/**
 * A table whose rows can be edited in place, with a "new" row at the bottom.
 * cols: { head, view(row), key?, type?, options?, ph?, lockOnEdit?, newView?, cls?, edit?(draft, set, row, keys) }
 *   - a column with `key` (or `edit`) becomes an input in edit mode; other columns stay as text.
 * onSave(draft, row|null) saves (throw an Error to show a message); onRemove(row) deletes.
 */
function EditTable({ cols, rows, toDraft, blank, onSave, onRemove, removeLabel = 'Remove', confirmRemove, addLabel, empty }) {
  const [editing, setEditing] = useState(null)   // null | 'new' | a row id
  const [draft, setDraft] = useState({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = (k, v) => setDraft((d) => ({ ...d, [k]: v }))
  const start = (r) => { setErr(null); setEditing(r ? r.id : 'new'); setDraft(r ? toDraft(r) : blank()) }
  const cancel = () => { setEditing(null); setErr(null) }
  const save = async () => {
    setBusy(true); setErr(null)
    try { await onSave(draft, editing === 'new' ? null : rows.find((r) => r.id === editing)); setEditing(null) }
    catch (x) { setErr(x.message) } finally { setBusy(false) }
  }
  const remove = async (r) => {
    if (confirmRemove && !window.confirm(confirmRemove(r))) return
    setErr(null)
    try { await onRemove(r) } catch (x) { setErr(x.message) }
  }
  const keys = (e) => { if (e.key === 'Enter') { e.preventDefault(); save() } else if (e.key === 'Escape') cancel() }

  const field = (c, r) => {
    if (c.edit) return c.edit(draft, set, r, keys)
    const common = { value: draft[c.key] ?? '', onChange: (e) => set(c.key, e.target.value), 'aria-label': c.head, onKeyDown: keys }
    if (c.options) {
      const opts = typeof c.options === 'function' ? c.options(draft, r) : c.options
      return <select {...common}>{c.blankOption && <option value="">{c.blankOption}</option>}{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    }
    return <input {...common} type={c.type || 'text'} step={c.type === 'number' ? 'any' : undefined} min={c.type === 'number' ? 0 : undefined}
      placeholder={r && c.phEdit != null ? c.phEdit : c.ph} />
  }
  const editRow = (r) => (
    <tr key={r ? r.id : 'new'} className="st-editing">
      {cols.map((c, i) => (
        <td key={i} className={c.cls}>
          {(c.key || c.edit) && !(r && c.lockOnEdit) ? field(c, r) : r ? c.view(r) : (c.newView ?? '')}
        </td>
      ))}
      <td className="st-actions">
        <button type="button" className="st-primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={cancel} disabled={busy}>Cancel</button>
      </td>
    </tr>
  )

  const showTable = rows.length > 0 || editing === 'new'
  return (
    <>
      {!showTable && <p className="st-empty">{empty}</p>}
      {showTable && (
        <div className="st-scroll">
          <table className="st-table">
            <thead><tr>{cols.map((c, i) => <th key={i} className={c.cls}>{c.head}</th>)}<th /></tr></thead>
            <tbody>
              {rows.map((r) => (editing === r.id ? editRow(r) : (
                <tr key={r.id} className={r.faint ? 'st-faint' : undefined}>
                  {cols.map((c, i) => <td key={i} className={c.cls}>{c.view(r)}</td>)}
                  <td className="st-actions">
                    {onSave && <button type="button" onClick={() => start(r)} disabled={editing !== null}>Edit</button>}
                    {onRemove && <button type="button" className="st-link" onClick={() => remove(r)} disabled={editing !== null}>{removeLabel}</button>}
                  </td>
                </tr>
              )))}
              {editing === 'new' && editRow(null)}
            </tbody>
          </table>
        </div>
      )}
      {err && <p role="alert" className="st-err">{err}</p>}
      {onSave && addLabel && editing === null && <p><button type="button" onClick={() => start(null)}>{addLabel}</button></p>}
    </>
  )
}

// ------------------------------------------------------------------ 1. general
function General({ data, reload, msg, setMsg }) {
  const s = data.settings.settings, c = data.costSettings.settings
  const fresh = () => ({
    currency: s.currency, tray_name: s.tray_name ?? '', tray_length_cm: s.tray_length_cm ?? '', tray_width_cm: s.tray_width_cm ?? '',
    default_unit: s.default_unit, default_unit_cost_method: c.default_unit_cost_method, average_recent_n: c.average_recent_n, include_labour: c.include_labour,
  })
  const [f, setF] = useState(fresh)   // the page remounts this form (key) whenever the saved values change
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => { setMsg(null); setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }) }
  const dirty = JSON.stringify(f) !== JSON.stringify(fresh())

  const save = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null)
    try {
      await api('/api/settings', { method: 'PUT', body: {
        currency: f.currency, tray_name: f.tray_name, tray_length_cm: f.tray_length_cm, tray_width_cm: f.tray_width_cm, default_unit: f.default_unit } })
      await api('/api/costs/settings', { method: 'PUT', body: {
        default_unit_cost_method: f.default_unit_cost_method, average_recent_n: Number(f.average_recent_n), include_labour: f.include_labour } })
      await reload(); setMsg({ ok: true, text: 'Saved.' })
    } catch (x) { setMsg({ ok: false, text: x.message }) } finally { setBusy(false) }
  }
  return (
    <Section id="general" title="General" lede="Currency, the tray you grow in, and how a unit cost is worked out from your purchases.">
      <form className="st-form" onSubmit={save}>
        <label>Currency (3 letters)<input value={f.currency} onChange={set('currency')} maxLength={3} size={5} required /></label>
        <label>Selling unit<input value={f.default_unit} onChange={set('default_unit')} maxLength={20} size={10} required placeholder="punnet" /></label>
        <label>Tray name<input value={f.tray_name} onChange={set('tray_name')} maxLength={60} placeholder="e.g. 1020 tray" /></label>
        <label>Tray length (cm)<input type="number" min="0" step="any" value={f.tray_length_cm} onChange={set('tray_length_cm')} /></label>
        <label>Tray width (cm)<input type="number" min="0" step="any" value={f.tray_width_cm} onChange={set('tray_width_cm')} /></label>
        <label>Unit cost is the
          <select value={f.default_unit_cost_method} onChange={set('default_unit_cost_method')}>
            {Object.entries(METHOD).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        {f.default_unit_cost_method === 'average_recent' && (
          <label>Purchases to average<input type="number" min="1" max="50" step="1" value={f.average_recent_n} onChange={set('average_recent_n')} /></label>
        )}
        <label className="st-check"><input type="checkbox" checked={f.include_labour} onChange={set('include_labour')} /> Include labour in running costs</label>
        <div className="st-formbar">
          <button className="st-primary" disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save changes'}</button>
          {dirty && !busy && <button type="button" onClick={() => { setF(fresh()); setMsg(null) }}>Discard</button>}
          {msg && <span role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'st-ok' : 'st-err'}>{msg.text}</span>}
        </div>
      </form>
    </Section>
  )
}

// ------------------------------------------------------------------ crops you grow: how long each takes
// Saved to the planting guide (the one place days to harvest live). Trays older than this are marked harvested automatically.
function CropTimes({ data, reload }) {
  const rows = useMemo(() => data.guide.guide.filter((g) => g.growing && g.category !== 'mix'), [data.guide])
  const saved = (r) => (r.days_to_harvest == null ? '' : String(Number(r.days_to_harvest)))
  const [draft, setDraft] = useState({})              // crop id -> what is typed, only for the ones changed
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const changed = rows.filter((r) => r.crop_id in draft && draft[r.crop_id] !== saved(r))
  const unset = rows.filter((r) => r.days_to_harvest == null)
  const type = (id, v) => { setMsg(null); setDraft((d) => ({ ...d, [id]: v })) }
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null)
    try {
      for (const r of changed) await api(`/api/guide/${r.crop_id}`, { method: 'PATCH', body: { days_to_harvest: draft[r.crop_id] } })
      setDraft({}); await reload(); setMsg({ ok: true, text: 'Saved.' })
    } catch (x) { setMsg({ ok: false, text: x.message }); await reload() } finally { setBusy(false) }
  }
  return (
    <Section id="crops" title="Crops you grow" lede="How many days each crop takes from sowing to harvest. Once a tray is older than this it is marked as harvested for you; leave it blank and its trays stay on the shelves until you log the harvest yourself.">
      {rows.length === 0 ? <p className="st-empty">No crops yet. <Link className="st-link" to="/crops">Add the crops you grow</Link> first.</p> : (
        <form onSubmit={save}>
          {unset.length > 0 && <p className="st-note">{unset.length} {unset.length === 1 ? 'crop has' : 'crops have'} no time set, so {unset.length === 1 ? 'its' : 'their'} trays are never harvested automatically.</p>}
          <div className="st-scroll"><table className="st-table">
            <thead><tr><th>Crop</th><th>Average days to harvest</th><th>From your harvest log</th></tr></thead>
            <tbody>{rows.map((r) => {
              const avg = r.logged_days_to_harvest == null ? null : Math.round(Number(r.logged_days_to_harvest))
              const now = draft[r.crop_id] ?? saved(r)
              return (
                <tr key={r.crop_id}>
                  <td><strong>{r.name}</strong></td>
                  <td><input className="st-days" type="number" min="0.5" max="120" step="any" placeholder="not set" aria-label={`Days to harvest for ${r.name}`} value={now} onChange={(e) => type(r.crop_id, e.target.value)} /></td>
                  <td>{avg == null ? <span className="st-muted">no weighed harvests yet</span> : <>{num(r.logged_days_to_harvest, 1)} days{String(avg) !== now && avg > 0 && <> <button type="button" className="st-link" onClick={() => type(r.crop_id, String(avg))}>Use {avg}</button></>}</>}</td>
                </tr>
              )
            })}</tbody>
          </table></div>
          <div className="st-formbar">
            <button className="st-primary" disabled={busy || !changed.length}>{busy ? 'Saving…' : 'Save days to harvest'}</button>
            {msg && <span role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'st-ok' : 'st-err'}>{msg.text}</span>}
          </div>
        </form>
      )}
      <p className="st-note"><Link className="st-link" to="/crops">Add or remove crops</Link> on the Crops page. Seed weight, soaking and blackout are in the <Link className="st-link" to="/growing">Planting guide</Link>.</p>
    </Section>
  )
}

// ------------------------------------------------------------------ 2. seed (read from the seed batch log)
const statusClass = { TRACKING: 'ok', 'WAITING TO START': 'wait', FINISHED: 'done', IGNORED: 'done' }
const rank = (b) => (b.status === 'TRACKING' ? 3 : b.status === 'WAITING TO START' ? 2 : 1)

function Seed({ data, m }) {
  const batches = data.batches.batches
  const guide = useMemo(() => new Map(data.guide.guide.map((g) => [g.crop_id, g])), [data.guide])

  // The current bag for each crop: the one being used, else the next one waiting, else the most recent finished one.
  const current = useMemo(() => {
    const by = new Map()
    for (const b of batches) {
      if (b.tracking === 'ignored') continue
      const k = b.crop_id ?? `n:${b.crop_name}`
      const cur = by.get(k)
      if (!cur || rank(b) > rank(cur) || (rank(b) === rank(cur) && (b.purchased_on || '') > (cur.purchased_on || ''))) by.set(k, b)
    }
    return [...by.values()].sort((a, b) => a.crop_name.localeCompare(b.crop_name))
  }, [batches])

  /** Seed g per tray: the batch's own rate, else your planting guide, else your logged average. */
  const rateOf = (b) => {
    if (b.seed_g_per_tray != null) return { g: b.seed_g_per_tray, from: 'batch log' }
    const g = guide.get(b.crop_id)
    if (g?.seed_g_per_tray != null) return { g: Number(g.seed_g_per_tray), from: 'planting guide' }
    if (g?.logged_seed_g_per_tray != null) return { g: Number(g.logged_seed_g_per_tray), from: 'logged average' }
    return { g: null, from: null }
  }

  const all = [...batches].sort((a, b) => (b.purchased_on || '').localeCompare(a.purchased_on || '') || b.id - a.id)
  return (
    <Section id="seed" title="Seed"
      lede="Price of the bag you are on now and the seed each tray takes, straight from your seed batch log. To change a price or amount, edit the batch in the log so the two never disagree.">
      {current.length === 0 ? <p className="st-empty">No seed batches logged yet.</p> : (
        <div className="st-scroll">
          <table className="st-table">
            <thead><tr><th>Crop</th><th>Current batch</th><th>Supplier</th><th className="r">Bag size</th><th className="r">Price paid</th><th className="r">Per kg</th><th className="r">Seed per tray</th><th className="r">Seed cost per tray</th></tr></thead>
            <tbody>
              {current.map((b) => {
                const rate = rateOf(b)
                const perTray = b.cost_per_g != null && rate.g != null ? b.cost_per_g * rate.g : null
                return (
                  <tr key={b.id}>
                    <td><strong>{b.crop_name}</strong>{b.variety && <div className="st-muted">{b.variety}</div>}</td>
                    <td>{b.batch_ref} <span className={`st-chip ${statusClass[b.status] || ''}`}>{b.status.toLowerCase()}</span><div className="st-muted">bought {dmy(b.purchased_on)}</div></td>
                    <td>{b.supplier || '—'}</td>
                    <td className="r">{b.bought_g != null ? `${num(b.bought_g, 0)} g` : '—'}</td>
                    <td className="r">{m(b.cost)}</td>
                    <td className="r">{b.cost_per_g != null ? m(b.cost_per_g * 1000) : '—'}</td>
                    <td className="r">{rate.g != null ? <>{num(rate.g, 1)} g<div className="st-muted">{rate.from}</div></> : <span className="st-muted">not set</span>}</td>
                    <td className="r"><strong>{m(perTray, true)}</strong></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="st-note">
        Seed per tray falls back to your planting guide when a batch has no rate of its own. <Link className="st-link" to="/seed-batches">Open Seed batches</Link> to change a batch.
      </p>
      {all.length > 0 && (
        <details className="st-details">
          <summary>Every seed batch ({all.length})</summary>
          <div className="st-scroll">
            <table className="st-table">
              <thead><tr><th>Batch</th><th>Crop</th><th>Bought</th><th>Status</th><th className="r">Bag size</th><th className="r">Price paid</th><th className="r">Per kg</th><th className="r">Seed per tray</th></tr></thead>
              <tbody>
                {all.map((b) => (
                  <tr key={b.id} className={b.status === 'FINISHED' || b.status === 'IGNORED' ? 'st-faint' : undefined}>
                    <td>{b.batch_ref}</td><td>{b.crop_name}</td><td>{dmy(b.purchased_on)}</td>
                    <td><span className={`st-chip ${statusClass[b.status] || ''}`}>{b.status.toLowerCase()}</span></td>
                    <td className="r">{b.bought_g != null ? `${num(b.bought_g, 0)} g` : '—'}</td>
                    <td className="r">{m(b.cost)}</td>
                    <td className="r">{b.cost_per_g != null ? m(b.cost_per_g * 1000) : '—'}</td>
                    <td className="r">{rateOf(b).g != null ? `${num(rateOf(b).g, 1)} g` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </Section>
  )
}

// ------------------------------------------------------------------ 3 + 4. consumable items (compost, packaging, labels, …)
/** One section listing cost items in `cats` ('*' = every consumable except seed and compost). Editing the price logs a purchase dated
 *  today, so earlier costs keep the price they had. */
function Items({ id, title, lede, cats, defaultUnit, noun, data, m, reload }) {
  const purchases = data.purchases.items
  const recipes = data.recipes.items
  const last = useMemo(() => {   // purchases come newest first
    const by = new Map()
    for (const p of purchases) if (!by.has(p.item_id)) by.set(p.item_id, p)
    return by
  }, [purchases])
  const usedBy = useMemo(() => {
    const by = new Map()
    for (const r of recipes) {
      if (!r.is_current) continue
      by.set(r.item_id, [...(by.get(r.item_id) || []), `${r.crop_name} ${num(r.qty_per_tray, 3)} ${r.unit}`])
    }
    return by
  }, [recipes])

  const rows = data.items.items
    .filter((i) => i.kind === 'consumable' && (cats.includes('*') ? !['seed', 'compost'].includes(i.category) : cats.includes(i.category)))
    .map((i) => ({ id: i.id, name: i.name, unit: i.unit, category: i.category || (cats.includes('*') ? 'other' : cats[0]), unit_cost: i.unit_cost, last: last.get(i.id), used: usedBy.get(i.id) || [] }))
  const addable = cats.includes('*') ? ['packaging', 'label', 'other'] : cats
  const multi = cats.includes('*') || cats.length > 1

  const cols = [
    { head: 'Name', key: 'name', ph: `e.g. ${noun}`, view: (r) => <strong>{r.name}</strong> },
    ...(multi ? [{ head: 'Type', key: 'category', options: catOptions(addable), view: (r) => CAT[r.category] ?? r.category }] : []),
    { head: 'Counted in', key: 'unit', ph: 'L, kg, each…', cls: 'narrow', view: (r) => r.unit },
    { head: 'Price paid', key: 'price_paid', type: 'number', ph: '0.00', phEdit: 'new price', cls: 'r', view: (r) => (r.last ? m(r.last.price_paid) : <span className="st-muted">no price yet</span>) },
    { head: 'For a pack of', key: 'pack_size', type: 'number', ph: 'amount', cls: 'r', view: (r) => (r.last ? `${num(r.last.pack_size, 3)} ${r.unit}` : '—') },
    { head: 'Cost per unit', cls: 'r', view: (r) => (r.unit_cost != null ? <strong>{m(r.unit_cost)} <span className="st-muted">/ {r.unit}</span></strong> : '—') },
    { head: 'Last bought', view: (r) => (r.last ? <>{dmy(r.last.purchased_on)}{r.last.supplier && <div className="st-muted">{r.last.supplier}</div>}</> : '—') },
    { head: 'Used per tray', view: (r) => (r.used.length ? <span className="st-small">{r.used.join(' · ')}</span> : <span className="st-muted">not in a recipe</span>) },
  ]

  const onSave = async (d, row) => {
    const name = d.name.trim(), unit = d.unit.trim()
    if (!name) throw new Error('Give it a name.')
    if (!unit) throw new Error('Say what it is counted in (L, kg, each…).')
    const buying = d.price_paid !== ''
    if (buying && !(Number(d.pack_size) > 0)) throw new Error('Enter the pack size that price covers.')
    const category = multi ? d.category : cats[0]
    let itemId = row?.id
    if (!row) itemId = await itemFor({ name, kind: 'consumable', unit, category })
    else if (name !== row.name || unit !== row.unit || category !== row.category) {
      await api(`/api/costs/items/${row.id}`, { method: 'PATCH', body: { name, unit, category } })
    }
    if (buying) await api('/api/costs/purchases', { method: 'POST', body: { item_id: itemId, purchased_on: today(), price_paid: d.price_paid, pack_size: d.pack_size } })
    await reload()
  }
  const onRemove = async (r) => { await api(`/api/costs/items/${r.id}`, { method: 'PATCH', body: { archived: true } }); await reload() }

  return (
    <Section id={id} title={title} lede={lede}>
      <EditTable cols={cols} rows={rows} onSave={onSave} onRemove={onRemove} removeLabel="Archive"
        confirmRemove={(r) => `Archive “${r.name}”? It is hidden from this list; past costs and recipes keep working.`}
        blank={() => ({ name: '', category: addable[0], unit: defaultUnit, price_paid: '', pack_size: '' })}
        toDraft={(r) => ({ name: r.name, category: r.category, unit: r.unit, price_paid: '', pack_size: r.last?.pack_size ?? '' })}
        addLabel={`+ Add ${noun}`} empty={`No ${noun} added yet.`} />
      <p className="st-note">To record a new price, press Edit and type it in “Price paid”. It is saved as a purchase dated today, so earlier harvests keep the price they were costed at.</p>
    </Section>
  )
}

// ------------------------------------------------------------------ 5. running costs + equipment
function Overheads({ data, m, reload }) {
  const itemOf = useMemo(() => new Map(data.allItems.items.map((i) => [i.id, i])), [data.allItems])
  const perDay = useMemo(() => new Map(data.daily.items.map((d) => [d.item_id, d.per_day])), [data.daily])
  const t = today()
  const rows = data.overheads.items.map((o) => {
    const it = itemOf.get(o.item_id)
    return { ...o, name: it?.name ?? '—', category: it?.category ?? 'other', perDay: perDay.get(o.item_id), faint: o.valid_to && day(o.valid_to) < t }
  })
  const costText = (r) => (r.basis === 'estimate'
    ? `${num(r.watts, 0)} W × ${num(r.hours_per_day, 2)} h/day × ${m(r.price_per_kwh)}/kWh`
    : `${m(r.amount)} ${r.frequency || ''}`)

  const cols = [
    { head: 'Name', key: 'name', ph: 'e.g. Electricity', view: (r) => <strong>{r.name}</strong> },
    { head: 'Type', key: 'category', options: catOptions(['electricity', 'water', 'rent', 'labour', 'delivery', 'light', 'other']), view: (r) => CAT[r.category] ?? r.category },
    {
      head: 'Cost', cls: 'wide', view: costText, newView: '',
      edit: (d, set, _r, keys) => (
        <div className="st-stack">
          <select value={d.basis} onChange={(e) => set('basis', e.target.value)} aria-label="How it is worked out" onKeyDown={keys}>
            <option value="amount">A fixed amount</option><option value="estimate">Worked out from power use</option>
          </select>
          {d.basis === 'amount' ? (
            <span className="st-inline">
              <input type="number" min="0" step="any" placeholder="amount" value={d.amount} onChange={(e) => set('amount', e.target.value)} aria-label="Amount" onKeyDown={keys} />
              <select value={d.frequency} onChange={(e) => set('frequency', e.target.value)} aria-label="How often" onKeyDown={keys}>{FREQ.map((x) => <option key={x}>{x}</option>)}</select>
            </span>
          ) : (
            <span className="st-inline">
              <input type="number" min="0" step="any" placeholder="watts" value={d.watts} onChange={(e) => set('watts', e.target.value)} aria-label="Watts" onKeyDown={keys} />
              <input type="number" min="0" max="24" step="any" placeholder="h/day" value={d.hours_per_day} onChange={(e) => set('hours_per_day', e.target.value)} aria-label="Hours per day" onKeyDown={keys} />
              <input type="number" min="0" step="any" placeholder="per kWh" value={d.price_per_kwh} onChange={(e) => set('price_per_kwh', e.target.value)} aria-label="Price per kWh" onKeyDown={keys} />
            </span>
          )}
        </div>
      ),
    },
    { head: 'Per day', cls: 'r', view: (r) => (r.perDay != null && !r.faint ? m(r.perDay) : '—') },
    { head: 'From', key: 'valid_from', type: 'date', view: (r) => dmy(r.valid_from) },
    { head: 'To', key: 'valid_to', type: 'date', view: (r) => (r.valid_to ? dmy(r.valid_to) : <span className="st-muted">ongoing</span>) },
  ]
  const toDraft = (r) => ({
    name: r.name, category: r.category, basis: r.basis || 'amount', amount: r.amount ?? '', frequency: r.frequency || 'monthly',
    watts: r.watts ?? '', hours_per_day: r.hours_per_day ?? '', price_per_kwh: r.price_per_kwh ?? '', valid_from: day(r.valid_from), valid_to: day(r.valid_to),
  })
  const onSave = async (d, row) => {
    const name = d.name.trim()
    if (!name) throw new Error('Give it a name.')
    if (!d.valid_from) throw new Error('Say the date it starts from.')
    const est = d.basis === 'estimate'
    const body = {
      basis: d.basis, amount: est ? null : d.amount, frequency: est ? null : d.frequency,
      watts: est ? d.watts : null, hours_per_day: est ? d.hours_per_day : null, price_per_kwh: est ? d.price_per_kwh : null,
      valid_from: d.valid_from, valid_to: d.valid_to || null,
    }
    // a new price for a bill you already have: end the old one the day before, or both would be counted
    const old = row ? null : rows.find((r) => r.name.toLowerCase() === name.toLowerCase() && (!r.valid_to || day(r.valid_to) >= d.valid_from))
    if (old && day(old.valid_from) >= d.valid_from) throw new Error(`“${old.name}” already has a cost from ${dmy(old.valid_from)}. Edit that one instead.`)
    if (old && !window.confirm(`You already have “${old.name}” at ${costText(old)}. Replace it with this one from ${dmy(d.valid_from)}? The old one is kept for earlier days.`)) throw new Error('Not saved. Use a different name if this is a separate bill.')
    let itemId = row?.item_id
    if (!row) itemId = await itemFor({ name, kind: 'overhead', unit: 'each', category: d.category })
    else if (name !== row.name || d.category !== row.category) await api(`/api/costs/items/${itemId}`, { method: 'PATCH', body: { name, category: d.category } })
    if (old) await api(`/api/costs/overheads/${old.id}`, { method: 'PATCH', body: { valid_to: dayBefore(d.valid_from) } })
    if (row) await api(`/api/costs/overheads/${row.id}`, { method: 'PATCH', body })
    else await api('/api/costs/overheads', { method: 'POST', body: { item_id: itemId, ...body } })
    await reload()
  }
  const onRemove = async (r) => {
    await api(`/api/costs/overheads/${r.id}`, { method: 'DELETE' })
    await api(`/api/costs/items/${r.item_id}`, { method: 'DELETE' }).catch(() => {})   // tidy the now-empty item; ignore if still in use
    await reload()
  }
  const total = data.daily.per_day
  return (
    <Section id="running" title="Running costs"
      lede="Electricity, water, rent and anything else that costs money whether or not you sow. Each is spread over the trays you sow to give an overhead share per tray.">
      <EditTable cols={cols} rows={rows} onSave={onSave} onRemove={onRemove} removeLabel="Delete"
        confirmRemove={(r) => `Delete “${r.name}”? To keep past profit figures, set an end date on it instead.`}
        blank={() => ({ name: '', category: 'electricity', basis: 'amount', amount: '', frequency: 'monthly', watts: '', hours_per_day: '', price_per_kwh: '', valid_from: today(), valid_to: '' })}
        toDraft={toDraft} addLabel="+ Add running cost" empty="No running costs added yet." />
      <p className="st-note">Total today: <strong>{m(total)}</strong> a day (labour counts only if switched on under General).</p>
    </Section>
  )
}

function Equipment({ data, m, reload }) {
  const itemOf = useMemo(() => new Map(data.allItems.items.map((i) => [i.id, i])), [data.allItems])
  const rows = data.equipment.items.map((e) => {
    const it = itemOf.get(e.item_id)
    return { ...e, name: it?.name ?? '—', category: it?.category ?? 'other', faint: !!e.retired_on }
  })
  const life = (r) => (r.method === 'straight_line' ? `${num(r.life_years, 2)} years` : r.method === 'per_use' ? `${num(r.life_uses, 0)} trays` : '')
  const cols = [
    { head: 'Name', key: 'name', ph: 'e.g. Seedling tray', view: (r) => <strong>{r.name}</strong> },
    { head: 'Type', key: 'category', options: catOptions(['tray', 'tool', 'light', 'shelving', 'other']), view: (r) => CAT[r.category] ?? r.category },
    { head: 'Bought', key: 'purchased_on', type: 'date', view: (r) => dmy(r.purchased_on) },
    { head: 'Qty', key: 'quantity', type: 'number', cls: 'narrow r', view: (r) => r.quantity },
    { head: 'Price each', key: 'price_each', type: 'number', cls: 'r', view: (r) => m(r.price_each) },
    { head: 'Resale each', key: 'resale_each', type: 'number', ph: '0', cls: 'r', view: (r) => m(r.resale_each) },
    {
      head: 'Written off', cls: 'wide', view: (r) => <>{DEPRECIATION[r.method]}{life(r) && <div className="st-muted">over {life(r)}</div>}</>,
      edit: (d, set, _r, keys) => (
        <div className="st-stack">
          <select value={d.method} onChange={(e) => set('method', e.target.value)} aria-label="How it is written off" onKeyDown={keys}>
            {Object.entries(DEPRECIATION).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {d.method === 'straight_line' && <input type="number" min="0" step="any" placeholder="years of life" value={d.life_years} onChange={(e) => set('life_years', e.target.value)} aria-label="Life in years" onKeyDown={keys} />}
          {d.method === 'per_use' && <input type="number" min="0" step="1" placeholder="trays it lasts" value={d.life_uses} onChange={(e) => set('life_uses', e.target.value)} aria-label="Life in uses" onKeyDown={keys} />}
        </div>
      ),
    },
    { head: 'Retired', key: 'retired_on', type: 'date', view: (r) => (r.retired_on ? dmy(r.retired_on) : <span className="st-muted">in use</span>) },
  ]
  const toDraft = (r) => ({
    name: r.name, category: r.category, purchased_on: day(r.purchased_on), quantity: r.quantity, price_each: r.price_each, resale_each: r.resale_each ?? '',
    method: r.method, life_years: r.life_years ?? '', life_uses: r.life_uses ?? '', retired_on: day(r.retired_on),
  })
  const onSave = async (d, row) => {
    const name = d.name.trim()
    if (!name) throw new Error('Give it a name.')
    if (d.price_each === '') throw new Error('Enter the price each.')
    const body = {
      purchased_on: d.purchased_on || today(), quantity: d.quantity === '' ? 1 : d.quantity, price_each: d.price_each, resale_each: d.resale_each === '' ? 0 : d.resale_each,
      method: d.method, life_years: d.method === 'straight_line' ? d.life_years : null, life_uses: d.method === 'per_use' ? d.life_uses : null,
      retired_on: d.retired_on || null,
    }
    let itemId = row?.item_id
    if (!row) itemId = await itemFor({ name, kind: 'equipment', unit: 'each', category: d.category })
    else if (name !== row.name || d.category !== row.category) await api(`/api/costs/items/${itemId}`, { method: 'PATCH', body: { name, category: d.category } })
    if (row) await api(`/api/costs/equipment/${row.id}`, { method: 'PATCH', body })
    else await api('/api/costs/equipment', { method: 'POST', body: { item_id: itemId, ...body } })
    await reload()
  }
  const onRemove = async (r) => {
    await api(`/api/costs/equipment/${r.id}`, { method: 'DELETE' })
    await api(`/api/costs/items/${r.item_id}`, { method: 'DELETE' }).catch(() => {})
    await reload()
  }
  return (
    <Section id="equipment" title="Equipment & trays"
      lede="Things you buy once. Trays written off “per tray sown” add a small charge to every tray; the rest are spread over their life as a daily running cost.">
      <EditTable cols={cols} rows={rows} onSave={onSave} onRemove={onRemove} removeLabel="Delete"
        confirmRemove={(r) => `Delete “${r.name}”? To keep past profit figures, mark it retired instead.`}
        blank={() => ({ name: '', category: 'tray', purchased_on: today(), quantity: 1, price_each: '', resale_each: '', method: 'per_use', life_years: '', life_uses: '', retired_on: '' })}
        toDraft={toDraft} addLabel="+ Add equipment" empty="No equipment added yet." />
    </Section>
  )
}

// ------------------------------------------------------------------ 6. invoices
function Invoices({ data, reload }) {
  const s = data.settings.settings
  const [f, setF] = useState({ invoice_prefix: s.invoice_prefix ?? '', invoice_next_no: s.invoice_next_no, payment_details: s.payment_details ?? '' })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const set = (k) => (e) => { setMsg(null); setF({ ...f, [k]: e.target.value }) }
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setMsg(null)
    try { await api('/api/settings', { method: 'PUT', body: f }); await reload(); invalidate('/api/settings'); setMsg({ ok: true, text: 'Saved.' }) }
    catch (x) { setMsg({ ok: false, text: x.message }) } finally { setBusy(false) }
  }
  return (
    <Section id="invoices" title="Invoices" lede="Press “Make invoice” on an order and it gets the next number. Your name and address come from your Farm profile.">
      <form className="st-form" onSubmit={save}>
        <label>Starts with<input value={f.invoice_prefix} onChange={set('invoice_prefix')} maxLength={20} size={8} placeholder="INV-" /></label>
        <label>Next number<input type="number" required min="1" step="1" value={f.invoice_next_no} onChange={set('invoice_next_no')} /></label>
        <label style={{ flex: '1 1 320px' }}>How to pay (printed on every invoice)<textarea rows={4} maxLength={1000} value={f.payment_details} onChange={set('payment_details')} placeholder={'Account name, sort code and account number'} /></label>
        <div className="st-formbar">
          <button className="st-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <span className="st-muted">The next one will be {f.invoice_prefix}{String(f.invoice_next_no).padStart(4, '0')}</span>
          {msg && <span role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'st-ok' : 'st-err'}>{msg.text}</span>}
        </div>
      </form>
      <p className="st-note">Selling prices are on the <Link className="st-link" to="/products">Products</Link> page. Invoices do not add VAT.</p>
    </Section>
  )
}

// ------------------------------------------------------------------ 7. what it all adds up to
function PerTray({ data, m }) {
  const p = data.perTray
  const rows = p.crops.filter((c) => c.total_per_tray != null || c.consumables_per_tray > 0 || c.lines_missing_cost > 0)
  return (
    <Section id="pertray" title="Cost per tray"
      lede="Worked out from everything above (it is not typed in). Crops with no recipe yet are left out.">
      {rows.length === 0 ? <p className="st-empty">Nothing to show until a crop has a recipe (compost, seed and so on per tray).</p> : (
        <div className="st-scroll">
          <table className="st-table">
            <thead><tr><th>Crop</th><th className="r">Seed, compost &amp; packaging</th><th className="r">Tray wear</th><th className="r">Running costs share</th><th className="r">Total per tray</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.crop_id}>
                  <td><strong>{c.name}</strong></td>
                  <td className="r">{m(c.consumables_per_tray, true)}{c.lines_missing_cost > 0 && <div className="st-muted">{c.lines_missing_cost} item{c.lines_missing_cost > 1 ? 's' : ''} need a price</div>}</td>
                  <td className="r">{m(c.tray_depreciation, true)}</td>
                  <td className="r">{c.overhead_per_tray != null ? m(c.overhead_per_tray, true) : '—'}</td>
                  <td className="r"><strong>{c.total_per_tray != null ? m(c.total_per_tray, true) : 'needs price'}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="st-note">
        {p.trays_sown_per_day_28d > 0
          ? <>Running costs ({m(p.overhead_per_day)} a day) are shared over the {num(p.trays_sown_per_day_28d, 1)} trays a day you have sown over the last 4 weeks.</>
          : 'The running-costs share appears once you have logged some plantings.'}
      </p>
    </Section>
  )
}

// ------------------------------------------------------------------ page
const SOURCES = [
  ['settings', '/api/settings'], ['costSettings', '/api/costs/settings'], ['guide', '/api/guide'],
  ['batches', '/api/seed-batches'], ['items', '/api/costs/items?archived=false'], ['allItems', '/api/costs/items'],
  ['purchases', '/api/costs/purchases'], ['recipes', '/api/costs/recipes'], ['overheads', '/api/costs/overheads'],
  ['equipment', '/api/costs/equipment'], ['daily', '/api/costs/daily-overheads'], ['perTray', '/api/costs/per-tray'],
]
const JUMPS = [['general', 'General'], ['crops', 'Crops'], ['seed', 'Seed'], ['compost', 'Compost'], ['other', 'Packaging & other'], ['running', 'Running costs'], ['equipment', 'Equipment'], ['invoices', 'Invoices'], ['pertray', 'Cost per tray']]

export default function Settings() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [msg, setMsg] = useState(null)   // General's "Saved." note lives here because that form remounts after a save

  const reload = useCallback(async () => {
    const res = await Promise.all(SOURCES.map(([, path]) => authedFetch(path)))
    const bad = res.find((r) => !r.ok)
    if (bad) { setError(bad.error || 'Could not load your settings.'); return }
    setError(null)
    setData(Object.fromEntries(SOURCES.map(([k], i) => [k, res[i]])))
  }, [])
  useEffect(() => { reload() }, [reload])
  // after a change here, refresh what the other pages have already loaded
  const changed = useCallback(async () => { await reload(); invalidate('/api/costs', '/api/settings', '/api/products', '/api/forecast', '/api/guide', '/api/plantings', '/api/harvests') }, [reload])

  const m = useMemo(() => moneyFor(data?.settings.settings.currency || 'GBP'), [data])
  const jump = (id) => document.getElementById(`st-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  // a link such as /settings#crops opens at that section, once there is something to scroll to
  const { hash } = useLocation()
  const ready = !!data
  useEffect(() => { if (ready && hash) document.getElementById(`st-${hash.slice(1)}`)?.scrollIntoView({ block: 'start' }) }, [ready, hash])

  if (!data) return <section className="st">{error ? <p role="alert" className="st-err">{error}</p> : <p>Loading…</p>}</section>
  const common = { data, m, reload: changed }
  return (
    <section className="st">
      <header className="st-head">
        <h1>Settings</h1>
        <p className="st-sub">Costs, equipment, invoice details and general settings. Changes apply from now on; orders and trays already logged keep the cost they had.</p>
        <nav className="st-jump" aria-label="Jump to a section">
          {JUMPS.map(([id, label]) => <button key={id} type="button" className="plain" onClick={() => jump(id)}>{label}</button>)}
        </nav>
      </header>
      {error && <p role="alert" className="st-err">{error}</p>}
      <General key={JSON.stringify([data.settings.settings, data.costSettings.settings])} {...common} msg={msg} setMsg={setMsg} />
      <CropTimes {...common} />
      <Seed {...common} />
      <Items {...common} id="compost" title="Compost & growing medium" cats={['compost']} defaultUnit="L" noun="compost"
        lede="The names and prices of the composts or mats you grow in. Quantities per tray live in each crop's recipe." />
      <Items {...common} id="other" title="Packaging, labels & other supplies" cats={['*']} defaultUnit="each" noun="supply"
        lede="Punnets, bags, boxes, labels and any other consumable. Packaging used in a product is costed from these prices." />
      <Overheads {...common} />
      <Equipment {...common} />
      <Invoices {...common} />
      <PerTray {...common} />
    </section>
  )
}
