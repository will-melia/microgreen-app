import { useMemo, useState } from 'react'
import { api as authedFetch } from './auth.jsx'
import Trials from './Trials.jsx'
import { AddCropHint, growingCrops } from './ui.jsx'
import { invalidate, useResource } from './data.jsx'
import './Grow.css'

// auth.jsx's api() resolves to { ok:false, error } on failure; the tabs below expect a thrown Error.
async function api(path, opts) {
  const r = await authedFetch(path, opts)
  if (!r.ok) throw new Error(r.error || 'Request failed.')
  return r
}

// All data here is the signed-in user's own; the server scopes every request by the access token.

const TABS = [
  ['guide', 'Planting guide'],
  ['yield', 'Yield'],
  ['trials', 'Trials'],
]
const today = () => new Date().toISOString().slice(0, 10)
const n1 = (v) => (v == null || v === '' ? '—' : String(Math.round(Number(v) * 10) / 10))
const d = (v) => (v ? String(v).slice(0, 10) : '—')
const gbp = (v, dp = 2) => (v == null ? '—' : `£${Number(v).toFixed(dp)}`)
const grams = (v) => (v == null ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: 0 }) + ' g')

// Cached loader (see data.jsx): shows what is already cached at once and refreshes quietly behind it. Returns [data, error, reload].
function useLoad(path, key) {
  const res = useResource(path)
  return [res.data?.[key], res.error, res.refresh]
}

export function useCrops() {
  const [crops] = useLoad('/api/crops', 'crops')
  return crops || []
}

const Err = ({ msg }) => (msg ? <p role="alert" className="grow-err">❌ {msg}</p> : null)

function CropSelect({ crops, value, onChange, required = true }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} required={required}>
      <option value="">Choose crop…</option>
      {growingCrops(crops, value).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  )
}

// ------------------------------------------------------------------ Planting guide
export function Guide() {
  const [rows, error, reload] = useLoad('/api/guide', 'guide')
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState(null)
  const [form, setForm] = useState({})
  const [err, setErr] = useState(null)

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return (rows || []).filter((r) => r.growing && (!n || r.name.toLowerCase().includes(n) || r.crop_group.toLowerCase().includes(n)))
  }, [rows, q])

  const edit = (r) => {
    setEditing(r.crop_id); setErr(null)
    setForm({
      seed_g_per_tray: r.seed_g_per_tray ?? '', soak_hours: r.soak_hours ?? '', blackout_days: r.blackout_days ?? '',
      days_to_harvest: r.days_to_harvest ?? '', medium: r.medium ?? '', notes: r.notes ?? '',
    })
  }
  const save = async (e) => {
    e.preventDefault()
    try { await api(`/api/guide/${editing}`, { method: 'PUT', body: form }); setEditing(null); reload(); invalidate('/api/costs', '/api/products/costs', '/api/plantings', '/api/harvests', '/api/seed-batches', '/api/forecast') } catch (x) { setErr(x.message) }
  }
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  if (error) return <Err msg={error} />
  if (!rows) return <p>Loading…</p>
  return (
    <>
      <p className="muted">Your own sowing notes per crop. Nothing is pre-filled: “Your logged avg” comes from your harvest log.</p>
      <AddCropHint />
      <input type="search" placeholder="Search crops…" value={q} onChange={(e) => setQ(e.target.value)} />
      {shown.length === 0 && <p className="muted">{q ? 'None of the crops you grow match.' : 'No crops yet. Add the crops you grow on the Crops page and they appear here.'}</p>}
      {shown.length > 0 && <div className="grow-scroll">
        <table>
          <thead><tr><th>Crop</th><th>Seed g/tray</th><th>Soak h</th><th>Blackout d</th><th>Days</th><th>Medium</th><th>Your logged avg</th><th /></tr></thead>
          <tbody>
            {shown.map((r) => editing === r.crop_id ? (
              <tr key={r.crop_id} className="editing"><td colSpan={8}>
                <form onSubmit={save} className="grow-form">
                  <strong>{r.name}</strong>
                  <label>Seed g/tray<input type="number" step="any" min="0" value={form.seed_g_per_tray} onChange={set('seed_g_per_tray')} /></label>
                  <label>Soak hours<input type="number" step="any" min="0" value={form.soak_hours} onChange={set('soak_hours')} /></label>
                  <label>Blackout days<input type="number" step="any" min="0" value={form.blackout_days} onChange={set('blackout_days')} /></label>
                  <label>Days to harvest<input type="number" step="any" min="0" value={form.days_to_harvest} onChange={set('days_to_harvest')} /></label>
                  <label>Medium<input maxLength={100} value={form.medium} onChange={set('medium')} /></label>
                  <label className="wide">Notes<textarea maxLength={2000} value={form.notes} onChange={set('notes')} /></label>
                  <Err msg={err} />
                  <span><button type="submit">Save</button> <button type="button" onClick={() => setEditing(null)}>Cancel</button></span>
                </form>
              </td></tr>
            ) : (
              <tr key={r.crop_id} className={r.has_entry ? '' : 'faint'}>
                <td>{r.name}{r.notes && <div className="muted">{r.notes}</div>}</td>
                <td>{n1(r.seed_g_per_tray)}</td><td>{n1(r.soak_hours)}</td><td>{n1(r.blackout_days)}</td>
                <td>{n1(r.days_to_harvest)}</td><td>{r.medium || '—'}</td>
                <td>{r.logged_yield_g_per_tray != null
                  ? `${n1(r.logged_yield_g_per_tray)} g/tray · ${n1(r.logged_days_to_harvest)} d` : '—'}</td>
                <td><button onClick={() => edit(r)}>{r.has_entry ? 'Edit' : 'Add'}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </>
  )
}

// ------------------------------------------------------------------ Seed batches
const BATCH_BLANK = {
  batch_ref: '', crop_id: '', crop_name: '', variety: '', supplier: '', product_url: '', purchased_on: '',
  bought_g: '', cost: '', tracking: 'waiting', start_used_on: '', end_used_on: '', seed_g_per_tray: '', used_before_g: '', notes: '', record_purchase: true,
}
const STATUS_CLASS = { TRACKING: 'ok', FINISHED: 'done', 'WAITING TO START': 'wait', IGNORED: 'faint' }

/** The bags that matter day to day: for each crop, the newest one in use and the newest one waiting to be opened. (`rows` is newest first.) */
function currentBags(rows) {
  const seen = new Set()
  return rows.filter((r) => {
    if (r.status !== 'TRACKING' && r.status !== 'WAITING TO START') return false
    const key = `${r.crop_name.trim().toLowerCase()}|${r.status}`
    return !seen.has(key) && seen.add(key)
  })
}

export function SeedBatches({ crops }) {
  const [rows, error, reload] = useLoad('/api/seed-batches', 'batches')
  const [form, setForm] = useState(BATCH_BLANK)
  const [editing, setEditing] = useState(null)       // batch id, or 'new'
  const [err, setErr] = useState(null)
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)
  const [note, setNote] = useState(null)
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  const current = useMemo(() => currentBags(rows || []), [rows])
  const hidden = (rows?.length ?? 0) - current.length
  const uncounted = (rows || []).filter((r) => !r.purchase_id && r.bought_g != null && r.cost != null && r.purchased_on).length
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    if (!n) return all ? [...current, ...(rows || []).filter((r) => !current.includes(r))] : current
    return (rows || []).filter((r) => [r.batch_ref, r.crop_name, r.variety, r.supplier].some((x) => (x || '').toLowerCase().includes(n)))
  }, [rows, q, all, current])

  const pickCrop = (v) => {
    const c = crops.find((x) => String(x.id) === v)
    setForm({ ...form, crop_id: v, crop_name: c && !form.crop_name ? c.name : form.crop_name })
  }
  const open = (r) => {
    setErr(null); setEditing(r ? r.id : 'new')
    setForm(r ? {
      batch_ref: r.batch_ref, crop_id: r.crop_id ?? '', crop_name: r.crop_name, variety: r.variety ?? '', supplier: r.supplier ?? '',
      product_url: r.product_url ?? '', purchased_on: r.purchased_on ?? '', bought_g: r.bought_g ?? '', cost: r.cost ?? '',
      tracking: r.tracking, start_used_on: r.start_override ?? '', end_used_on: r.end_override ?? '',
      seed_g_per_tray: r.seed_g_per_tray ?? '', used_before_g: r.used_before_g || '', notes: r.notes ?? '', record_purchase: !r.purchase_id, linked: !!r.purchase_id,
    } : BATCH_BLANK)
  }
  const save = async (e) => {
    e.preventDefault()
    const { linked: _linked, ...f } = form
    const body = { ...f, record_purchase: !!f.record_purchase && f.bought_g !== '' && f.cost !== '' }
    try {
      await api(editing === 'new' ? '/api/seed-batches' : `/api/seed-batches/${editing}`,
        { method: editing === 'new' ? 'POST' : 'PATCH', body })
      setEditing(null); setErr(null); reload(); invalidate('/api/costs', '/api/products/costs', '/api/forecast')
    } catch (x) { setErr(x.message) }
  }
  const del = async (r) => {
    if (!confirm(`Delete seed batch ${r.batch_ref}? Plantings that used it are kept but lose the link.`)) return
    try { await api(`/api/seed-batches/${r.id}`, { method: 'DELETE' }); reload() } catch (x) { setErr(x.message) }
  }
  const count = async () => {
    if (!confirm(`Record ${uncounted} ${uncounted === 1 ? 'bag' : 'bags'} as purchases, using the price, size and date on each?\n\nYour cost items and what a tray costs will then use them. Costs already logged on trays and orders do not change.`)) return
    try {
      const r = await api('/api/seed-batches/record-purchases', { method: 'POST', body: {} })
      setErr(null); setNote(`${r.count} ${r.count === 1 ? 'bag' : 'bags'} recorded under Costs, Purchases.`); reload(); invalidate('/api/costs', '/api/products/costs', '/api/forecast')
    } catch (x) { setErr(x.message) }
  }
  const start = async (r) => {
    try { await api(`/api/seed-batches/${r.id}`, { method: 'PATCH', body: { tracking: 'tracking' } }); reload() } catch (x) { setErr(x.message) }
  }

  const formEl = (
    <form onSubmit={save} className="grow-form">
      <label>Batch ref<input required maxLength={100} value={form.batch_ref} onChange={set('batch_ref')} /></label>
      <label>Crop you grow<CropSelect crops={crops} value={form.crop_id} onChange={pickCrop} required={false} /></label>
      <label>Crop name<input required maxLength={100} value={form.crop_name} onChange={set('crop_name')} /></label>
      <label>Variety<input maxLength={100} value={form.variety} onChange={set('variety')} /></label>
      <label>Supplier<input maxLength={100} value={form.supplier} onChange={set('supplier')} /></label>
      <label>Purchased<input type="date" max={today()} value={form.purchased_on} onChange={set('purchased_on')} /></label>
      <label>Bought (g)<input type="number" min="0" step="any" value={form.bought_g} onChange={set('bought_g')} /></label>
      <label>Cost (£)<input type="number" min="0" step="any" value={form.cost} onChange={set('cost')} /></label>
      <label>Stock tracking
        <select value={form.tracking} onChange={set('tracking')}>
          <option value="waiting">Waiting (unopened)</option>
          <option value="tracking">Tracking use</option>
          <option value="ignored">Ignored (balance unknown)</option>
        </select>
      </label>
      <label>Start use date<input type="date" value={form.start_used_on} onChange={set('start_used_on')} /></label>
      <label>End use date<input type="date" value={form.end_used_on} onChange={set('end_used_on')} /></label>
      <label>Seed g/tray<input type="number" min="0" step="any" value={form.seed_g_per_tray} onChange={set('seed_g_per_tray')} /></label>
      <label>Used before logging (g)<input type="number" min="0" step="any" value={form.used_before_g} onChange={set('used_before_g')} /></label>
      <label className="wide">Product link<input type="url" maxLength={500} placeholder="https://…" value={form.product_url} onChange={set('product_url')} /></label>
      <label className="wide">Notes<input maxLength={2000} value={form.notes} onChange={set('notes')} /></label>
      {form.linked
        ? <p className="muted" style={{ flexBasis: '100%' }}>This bag is also in your purchases. Changing its size, cost, date or supplier here changes it there too.</p>
        : <label className="batch-buy"><input type="checkbox" checked={!!form.record_purchase} onChange={(e) => setForm({ ...form, record_purchase: e.target.checked })} /> Also record it as a purchase, so this price is used in your tray costs (needs grams and cost)</label>}
      <Err msg={err} />
      <span><button type="submit">{editing === 'new' ? 'Add batch' : 'Save'}</button> <button type="button" onClick={() => setEditing(null)}>Cancel</button></span>
    </form>
  )

  if (error) return <Err msg={error} />
  return (
    <>
      <p className="muted">
        One row per bag of seed. Used, left and trays left come from the plantings you link to a batch (pick the seed batch when logging a planting).
        Start/end use dates fill in from those plantings unless you set them. Trays left = seed left ÷ the batch’s seed g/tray (falls back to your planting guide).
      </p>
      {editing === 'new' ? formEl : <p><button onClick={() => open(null)}>Add seed batch</button></p>}
      <input type="search" placeholder="Search batch, crop, supplier…" value={q} onChange={(e) => setQ(e.target.value)} />
      {!editing || editing === 'new' ? <Err msg={editing ? null : err} /> : null}
      {uncounted > 0 && <p className="foot warn">{uncounted} {uncounted === 1 ? 'bag has a price that is' : 'bags have a price that is'} not in your costs yet. <button type="button" className="plain linkbtn" onClick={count}>Count {uncounted === 1 ? 'it' : 'them'}</button></p>}
      {note && <p className="foot" role="status">{note}</p>}
      {rows?.length > 0 && !q && !all && <p className="muted">Showing the newest bag in use and the newest one waiting, for each crop.</p>}
      {!rows ? <p>Loading…</p> : !rows.length ? <p className="muted">No seed batches yet.</p> : (
        <div className="grow-scroll"><table>
          <thead><tr>
            <th>Batch</th><th>Crop</th><th>Supplier</th><th>Purchased</th><th>Bought</th><th>Cost</th><th>£/g</th>
            <th>Start use</th><th>End use</th><th>Seed left</th><th>Trays left</th><th>Trays sown</th><th>Status</th><th>Link</th><th />
          </tr></thead>
          <tbody>{shown.map((r) => editing === r.id ? (
            <tr key={r.id} className="editing"><td colSpan={15}>{formEl}</td></tr>
          ) : (
            <tr key={r.id} className={r.status === 'IGNORED' ? 'faint' : ''}>
              <td><strong>{r.batch_ref}</strong>{r.notes && <div className="muted seed-notes">{r.notes}</div>}</td>
              <td>{r.crop_name}{r.variety && <div className="muted">{r.variety}</div>}</td>
              <td>{r.supplier || '—'}</td><td>{d(r.purchased_on)}</td><td>{grams(r.bought_g)}</td>
              <td>{gbp(r.cost)}</td><td>{gbp(r.cost_per_g, 3)}</td>
              <td>{d(r.start_used_on)}</td><td>{d(r.end_used_on)}</td>
              <td>{r.left_g == null ? '—' : <>{grams(r.left_g)}{r.bought_g ? <div className="muted">{Math.round((r.left_g / r.bought_g) * 100)}% of bag</div> : null}</>}</td>
              <td>{r.trays_left ?? '—'}</td><td>{r.status === 'IGNORED' ? '—' : r.trays_sown}</td>
              <td><span className={`seed-status ${STATUS_CLASS[r.status] || ''}`}>{r.status}</span></td>
              <td>{r.product_url ? <a href={r.product_url} target="_blank" rel="noopener noreferrer">Product</a> : '—'}</td>
              <td className="nowrap">
                {r.tracking === 'waiting' && <button onClick={() => start(r)}>Start</button>}{' '}
                <button onClick={() => open(r)}>Edit</button> <button onClick={() => del(r)}>Delete</button>
              </td>
            </tr>))}</tbody>
        </table></div>
      )}
      {rows?.length > 0 && !shown.length && <p className="muted">{q ? 'No bags match.' : 'No bags are in use or waiting.'}</p>}
      {!q && hidden > 0 && <p><button type="button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `Show more (${hidden})`}</button></p>}
    </>
  )
}

// ------------------------------------------------------------------ Yield (stored per-user stats)
export function Yield() {
  const res = useResource('/api/yield')
  const data = res.data
  if (res.error) return <Err msg={res.error} />
  if (!data) return <p>Loading…</p>
  if (!data.yield.length) return <p className="muted">Your yield stats appear here once you log harvests.</p>
  return (
    <>
      <p className="muted">
        Your averages from {data.totals.harvests} logged harvest(s): {data.totals.trays} trays, {n1(data.totals.grams)} g in total.
        Yield per tray is total grams ÷ total trays, so big harvests count for more.
      </p>
      <div className="grow-scroll"><table>
        <thead><tr><th>Crop</th><th>Avg yield g/tray</th><th>Avg seed g/tray</th><th>Avg days to harvest</th><th>Harvests</th><th>Trays</th><th>Total g</th></tr></thead>
        <tbody>{data.yield.map((r) => (
          <tr key={r.crop_id}>
            <td>{r.crop_name}</td><td><strong>{n1(r.avg_yield_g_per_tray)}</strong></td><td>{n1(r.avg_seed_g_per_tray)}</td>
            <td>{n1(r.avg_days_to_harvest)}</td><td>{r.harvest_count}</td><td>{r.total_trays}</td><td>{n1(r.total_yield_g)}</td>
          </tr>))}</tbody>
      </table></div>
    </>
  )
}

export default function Grow() {
  const [tab, setTab] = useState('guide')
  return (
    <section className="grow">
      <nav className="grow-tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </nav>
      {tab === 'guide' && <Guide />}
      {tab === 'yield' && <Yield />}
      {tab === 'trials' && <Trials />}
    </section>
  )
}
