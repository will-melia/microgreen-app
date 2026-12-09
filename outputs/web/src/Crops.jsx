import { Fragment, useEffect, useMemo, useState } from 'react'
import { api } from './auth.jsx'
import './Crops.css'

export default function Crops() {
  const [crops, setCrops] = useState([])
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [allergen, setAllergen] = useState('')
  const [open, setOpen] = useState(null)

  useEffect(() => {
    api('/api/crops')
      .then((d) => (d.ok ? setCrops(d.crops) : setError(d.error)))
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  const categories = useMemo(() => [...new Set(crops.map((c) => c.category))].sort(), [crops])
  const allergens = useMemo(() => [...new Set(crops.flatMap((c) => c.allergens))].sort(), [crops])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return crops.filter(
      (c) =>
        (!needle || c.name.toLowerCase().includes(needle) || c.crop_group.toLowerCase().includes(needle)) &&
        (!category || c.category === category) &&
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
          {categories.map((c) => <option key={c}>{c}</option>)}
        </select>
        <select value={allergen} onChange={(e) => setAllergen(e.target.value)}>
          <option value="">Any allergens</option>
          <option value="none">No declarable allergens</option>
          {allergens.map((a) => <option key={a} value={a}>Contains {a}</option>)}
        </select>
      </div>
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
                  <td>{c.name}</td>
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
                      <p><b>Listed by:</b> {c.seed_sources.join(', ')}</p>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">* Allergens not yet verified against supplier spec sheets.</p>
    </section>
  )
}
