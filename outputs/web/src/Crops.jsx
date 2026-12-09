import { Fragment, useMemo, useState } from 'react'
import { CropForm, MixForm } from './CropForm.jsx'
import { keys, useResource, write } from './data.jsx'
import { Err, useAction } from './ui.jsx'
import './Crops.css'

export default function Crops() {
  const res = useResource(keys.crops)                 // shared cache: on screen at once, refreshed quietly behind
  const crops = useMemo(() => res.data?.crops ?? [], [res.data])
  const error = res.error
  const loading = res.loading
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [allergen, setAllergen] = useState('')
  const [open, setOpen] = useState(null)
  const [editing, setEditing] = useState(null)        // null | 'new' | crop id
  const [run, busy, err] = useAction()
  const remove = (c) => confirm(`Delete your crop “${c.name}”? This cannot be undone.`) && run(() => write(`/api/crops/${c.id}`, { method: 'DELETE' }, ['/api/crops', '/api/guide']))

  const categories = useMemo(() => [...new Set(crops.map((c) => c.category))].sort(), [crops])
  const allergens = useMemo(() => [...new Set(crops.flatMap((c) => c.allergens))].sort(), [crops])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return crops.filter(
      (c) =>
        (!needle || c.name.toLowerCase().includes(needle) || c.crop_group.toLowerCase().includes(needle)) &&
        (!category || (category === 'mine' ? c.is_custom : c.category === category)) &&
        (!allergen || (allergen === 'none' ? c.allergens.length === 0 : c.allergens.includes(allergen)))
    )
  }, [crops, q, category, allergen])

  if (loading) return <p>Loading crops…</p>
  if (error) return <p role="alert">❌ {error}</p>

  return (
    <section className="crops">
      <h2>Crops ({shown.length} of {crops.length})</h2>
      <div className="crops-filters">
        <input type="search" placeholder="Search crops…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          <option value="mine">My own crops</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select value={allergen} onChange={(e) => setAllergen(e.target.value)}>
          <option value="">Any allergens</option>
          <option value="none">No declarable allergens</option>
          {allergens.map((a) => <option key={a} value={a}>Contains {a}</option>)}
        </select>
        <button type="button" className="primary" onClick={() => setEditing('new')}>Add my own crop</button>
      </div>
      {editing === 'new' && <CropForm onDone={(id) => { setEditing(null); if (id) { setQ(''); setAllergen(''); setCategory('mine'); setOpen(id) } }} />}
      <Err msg={err} />
      <div className="crops-scroll">
        <table>
          <thead>
            <tr>
              <th>Crop</th><th>Category</th><th>Allergens</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <Fragment key={c.id}>
                <tr onClick={() => setOpen(open === c.id ? null : c.id)} className="clickable">
                  <td><button type="button" className="plain rowbtn" aria-expanded={open === c.id}>{c.name}</button>{c.is_custom && <span className="muted"> · yours</span>}</td>
                  <td>{c.category}</td>
                  <td>
                    {c.allergens.length
                      ? c.allergens.map((a) => <span key={a} className="tag">{a}</span>)
                      : <span className="muted">none declared</span>}
                    {!c.allergen_verified && <span className="muted" title="Not yet checked against supplier spec"> *</span>}
                  </td>
                </tr>
                {open === c.id && (
                  <tr className="detail">
                    <td colSpan={3}>
                      {c.allergen_notes && <p><b>Allergen notes:</b> {c.allergen_notes}</p>}
                      {c.notes && <p><b>Notes:</b> {c.notes}</p>}
                      {c.seed_sources.length > 0 && <p><b>Listed by:</b> {c.seed_sources.join(', ')}</p>}
                      {editing === c.id ? <CropForm crop={c} onDone={() => setEditing(null)} /> : c.is_custom && (
                        <p><button type="button" onClick={() => setEditing(c.id)}>Edit</button> <button type="button" className="danger" disabled={busy} onClick={() => remove(c)}>Delete</button></p>
                      )}
                      {(c.is_mix || c.category === 'mix') && <MixForm crop={c} crops={crops} />}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">Press a crop to see its details. Crops from the shared list cannot be changed; your own can. * Allergens not yet verified against supplier spec sheets.</p>
    </section>
  )
}
