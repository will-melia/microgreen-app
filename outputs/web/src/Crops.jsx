import { Fragment, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CropForm, MixForm } from './CropForm.jsx'
import { keys, useResource, write } from './data.jsx'
import { Card, Err, NONE, PageHead, Status, num, useAction } from './ui.jsx'
import './Crops.css'

// The crops you grow. These, and only these, are offered wherever the app asks you to pick a crop. "Add crop" opens the full list to
// scroll through (or make your own). Removing a crop only takes it out of the lists: nothing already logged changes.
const REFRESH = ['/api/crops', '/api/guide']

const Allergens = ({ c }) => (
  <>{c.allergens.length ? c.allergens.map((a) => <span key={a} className="tag">{a}</span>) : <span className="muted">none declared</span>}
    {!c.allergen_verified && <span className="muted" title="Not yet checked against supplier spec"> *</span>}</>
)

function AddCrop({ crops, onAdded, onClose }) {
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [allergen, setAllergen] = useState('')
  const [own, setOwn] = useState(false)
  const [run, busy, err] = useAction()
  const rest = useMemo(() => crops.filter((c) => !c.growing), [crops])
  const categories = useMemo(() => [...new Set(rest.map((c) => c.category))].sort(), [rest])
  const allergens = useMemo(() => [...new Set(rest.flatMap((c) => c.allergens))].sort(), [rest])
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return rest.filter((c) => (!n || c.name.toLowerCase().includes(n) || c.crop_group.toLowerCase().includes(n))
      && (!category || c.category === category) && (!allergen || (allergen === 'none' ? !c.allergens.length : c.allergens.includes(allergen))))
  }, [rest, q, category, allergen])
  const add = (c) => run(async () => { await write(`/api/crops/${c.id}/growing`, { method: 'PUT', body: { growing: true } }, REFRESH); onAdded(c.name) })

  return (
    <Card id="add-crop-h" title={own ? 'Make my own crop' : 'Add a crop'} aside={<button type="button" onClick={onClose}>Done</button>}>
      {own ? <CropForm onDone={(id) => { setOwn(false); if (id) onAdded('Your crop') }} /> : <>
        <div className="crops-filters">
          <input type="search" placeholder="Search crops…" aria-label="Search crops" value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c}>{c}</option>)}
          </select>
          <select aria-label="Allergens" value={allergen} onChange={(e) => setAllergen(e.target.value)}>
            <option value="">Any allergens</option><option value="none">No declarable allergens</option>
            {allergens.map((a) => <option key={a} value={a}>Contains {a}</option>)}
          </select>
        </div>
        <ul className="crop-pick" aria-label="Crops you can add">
          {shown.map((c) => (
            <li key={c.id}>
              <span><b>{c.name}</b> <span className="muted">{c.category}{c.is_custom && ' · yours'}</span></span>
              <button type="button" disabled={busy} aria-label={`Add ${c.name}`} onClick={() => add(c)}>Add</button>
            </li>
          ))}
          {shown.length === 0 && <li className="muted">No crops match.</li>}
        </ul>
        <p className="foot">{shown.length} to choose from. Not in the list? <button type="button" className="plain linkbtn" onClick={() => setOwn(true)}>Make my own crop</button></p>
      </>}
      <Err msg={err} />
    </Card>
  )
}

export default function Crops() {
  const res = useResource(keys.crops)                 // shared cache: on screen at once, refreshed quietly behind
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const crops = useMemo(() => res.data?.crops ?? [], [res.data])
  const days = useMemo(() => new Map(guide.map((g) => [g.crop_id, g.days_to_harvest])), [guide])
  const mine = useMemo(() => crops.filter((c) => c.growing), [crops])
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState(null)
  const [editing, setEditing] = useState(null)
  const [note, setNote] = useState(null)
  const [run, busy, err] = useAction()
  const remove = (c) => run(async () => { await write(`/api/crops/${c.id}/growing`, { method: 'PUT', body: { growing: false } }, REFRESH); setNote(`${c.name} removed from your crops. Anything already logged is kept.`) })
  const del = (c) => confirm(`Delete your crop “${c.name}”? This cannot be undone.`) && run(() => write(`/api/crops/${c.id}`, { method: 'DELETE' }, REFRESH))

  return (
    <div className="dash crops">
      <PageHead title="Crops" sub="The crops you grow. Only these show up when you pick a crop anywhere in the app.">
        {!adding && <button type="button" className="primary" onClick={() => { setNote(null); setAdding(true) }}>+ Add crop</button>}
      </PageHead>
      {note && <p className="foot" role="status">{note}</p>}
      <Err msg={err} />
      {adding && <AddCrop crops={crops} onClose={() => setAdding(false)} onAdded={(name) => setNote(<>{name} added. Set how long it takes to grow under <Link to="/settings#crops">Settings</Link>, so its trays are marked harvested on time.</>)} />}
      <Card id="crops-h" title={`Crops you grow (${mine.length})`}>
        <Status res={res} empty={res.data && mine.length === 0} emptyText="No crops yet. Press Add crop to choose what you grow." />
        {mine.length > 0 && (
          <div className="scroll"><table className="tbl">
            <thead><tr><th>Crop</th><th>Category</th><th>Allergens</th><th className="r">Days to harvest</th><th /></tr></thead>
            <tbody>{mine.map((c) => (
              <Fragment key={c.id}>
                <tr>
                  <td className="cust"><button type="button" className="plain rowbtn" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>{c.name}</button>{c.is_custom && <span className="muted"> · yours</span>}</td>
                  <td>{c.category}</td>
                  <td><Allergens c={c} /></td>
                  <td className="r mono">{days.get(c.id) != null ? num(days.get(c.id), 1) : c.is_mix ? '—' : <Link to="/settings#crops">Set</Link>}</td>
                  <td className="r act"><button type="button" className="plain linkbtn danger" disabled={busy} aria-label={`Remove ${c.name}`} onClick={() => remove(c)}>Remove</button></td>
                </tr>
                {open === c.id && (
                  <tr className="detail"><td colSpan={5}>
                    {c.allergen_notes && <p><b>Allergen notes:</b> {c.allergen_notes}</p>}
                    {c.notes && <p><b>Notes:</b> {c.notes}</p>}
                    {c.seed_sources.length > 0 && <p><b>Listed by:</b> {c.seed_sources.join(', ')}</p>}
                    {!c.allergen_notes && !c.notes && !c.seed_sources.length && !c.is_custom && <p className="muted">No more details.</p>}
                    {editing === c.id ? <CropForm crop={c} onDone={() => setEditing(null)} /> : c.is_custom && (
                      <p><button type="button" onClick={() => setEditing(c.id)}>Edit</button> <button type="button" className="danger" disabled={busy} onClick={() => del(c)}>Delete</button></p>
                    )}
                    {(c.is_mix || c.category === 'mix') && <MixForm crop={c} crops={crops} />}
                  </td></tr>
                )}
              </Fragment>
            ))}</tbody>
          </table></div>
        )}
        {mine.length > 0 && <p className="foot">Press a crop to see its details. * Allergens not yet checked against supplier spec sheets.</p>}
      </Card>
    </div>
  )
}
