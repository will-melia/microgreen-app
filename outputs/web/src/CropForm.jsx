import { useEffect, useState } from 'react'
import { api } from './auth.jsx'
import { write } from './data.jsx'
import { AddCropHint, Err, growingCrops, useAction } from './ui.jsx'

// Add or change one of your own crops (the shared catalogue is read-only), and say what goes into a mix you blend yourself.
const CATEGORIES = ['brassica', 'mustard', 'legume', 'herb', 'root/leaf', 'flower', 'grain/grass', 'shoot', 'mix']
const ALLERGENS = ['celery', 'gluten', 'crustaceans', 'eggs', 'fish', 'lupin', 'milk', 'molluscs', 'mustard', 'nuts', 'peanuts', 'sesame', 'soya', 'sulphites']
const REFRESH = ['/api/crops', '/api/guide', '/api/products', '/api/packing', '/api/forecast', '/api/plantings']

export function CropForm({ crop, onDone }) {
  const [f, setF] = useState({ name: crop?.name ?? '', crop_group: crop?.crop_group ?? '', category: crop?.category ?? 'brassica', allergens: crop?.allergens ?? [], allergen_notes: crop?.allergen_notes ?? '', notes: crop?.notes ?? '' })
  const [run, busy, err] = useAction()
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const body = { ...f, crop_group: f.crop_group || f.name, is_mix: f.category === 'mix' }
      const r = await write(crop ? `/api/crops/${crop.id}` : '/api/crops', { method: crop ? 'PATCH' : 'POST', body }, REFRESH)
      onDone(r.id ?? crop.id)
    })
  }
  return (
    <form className="mform" onSubmit={save}>
      <label>Name<input required maxLength={120} value={f.name} onChange={set('name')} placeholder="e.g. Purple radish" /></label>
      <label>Family (blank = same as name)<input maxLength={80} value={f.crop_group} onChange={set('crop_group')} placeholder="e.g. Radish" /></label>
      <label>Type<select value={f.category} onChange={set('category')}>{CATEGORIES.map((c) => <option key={c} value={c}>{c === 'mix' ? 'mix (several greens blended)' : c}</option>)}</select></label>
      <fieldset className="lines wide-all">
        <legend>Allergens</legend>
        <div className="chk-grid">{ALLERGENS.map((a) => (
          <label key={a} className="inline"><input type="checkbox" checked={f.allergens.includes(a)} onChange={(e) => setF({ ...f, allergens: e.target.checked ? [...f.allergens, a] : f.allergens.filter((x) => x !== a) })} />{a}</label>
        ))}</div>
      </fieldset>
      <label className="wide">Allergen notes<input maxLength={2000} value={f.allergen_notes} onChange={set('allergen_notes')} /></label>
      <label className="wide">Notes<input maxLength={2000} value={f.notes} onChange={set('notes')} /></label>
      <div className="mform-act"><button type="submit" className="primary" disabled={busy}>{crop ? 'Save crop' : 'Add crop'}</button><button type="button" onClick={() => onDone(null)}>Cancel</button></div>
      <Err msg={err} />
    </form>
  )
}

export function MixForm({ crop, crops }) {
  const [parts, setParts] = useState(null)
  const [saved, setSaved] = useState(false)
  const [run, busy, err, setErr] = useAction()
  useEffect(() => {
    let live = true
    api(`/api/crops/${crop.id}/mix`).then((r) => { if (!live) return; if (r.ok) setParts(r.components.map((c) => ({ crop_id: String(c.crop_id), share_pct: c.share_pct }))); else setErr(r.error) })
    return () => { live = false }
  }, [crop.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!parts) return err ? <Err msg={err} /> : <p className="muted">Loading…</p>
  const edit = (p) => { setParts(p); setSaved(false) }
  const set = (i, v) => edit(parts.map((p, j) => (j === i ? { ...p, ...v } : p)))
  const total = parts.reduce((a, p) => a + (Number(p.share_pct) || 0), 0)
  const used = new Set(parts.map((p) => p.crop_id))
  const save = (e) => { e.preventDefault(); run(async () => { await write(`/api/crops/${crop.id}/mix`, { method: 'PUT', body: { components: parts } }, REFRESH); setSaved(true) }) }
  return (
    <form className="mform" onSubmit={save}>
      <fieldset className="lines wide-all">
        <legend>What is in this mix</legend>
        {parts.length === 0 && <p className="muted">Nothing yet. Say which greens you blend, and the packing list will tell you how much of each to cut.</p>}
        {parts.map((p, i) => (
          <div className="line-row" key={i}>
            <select required aria-label={`Green ${i + 1}`} value={p.crop_id} onChange={(e) => set(i, { crop_id: e.target.value })}>
              <option value="">Choose…</option>
              {growingCrops(crops, p.crop_id).filter((c) => c.id !== crop.id && !c.is_mix).map((c) => <option key={c.id} value={c.id} disabled={used.has(String(c.id)) && p.crop_id !== String(c.id)}>{c.name}</option>)}
            </select>
            <label className="mini">Share %<input type="number" required min="0.1" max="100" step="any" aria-label={`Share of green ${i + 1}`} value={p.share_pct} onChange={(e) => set(i, { share_pct: e.target.value })} /></label>
            <button type="button" className="plain linkbtn danger" onClick={() => edit(parts.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
        <div className="line-foot">
          <button type="button" onClick={() => edit([...parts, { crop_id: '', share_pct: '' }])}>+ Add a green</button>
          <span className={Math.abs(total - 100) < 0.01 || !parts.length ? 'muted' : 'foot warn'}>Total {Math.round(total * 10) / 10}%{parts.length > 0 && Math.abs(total - 100) >= 0.01 && ' (should be 100%)'}</span>
        </div>
      </fieldset>
      <AddCropHint />
      <div className="mform-act"><button type="submit" className="primary" disabled={busy || total > 100.01}>Save mix</button>{saved && <span className="muted" role="status"> Saved.</span>}</div>
      <Err msg={err} />
    </form>
  )
}
