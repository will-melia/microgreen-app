import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { itemIcon } from './Adding.jsx'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Chips, Empty, Err, Field, Form, Head, More, Sheet, Stat, Switch, Tag, Wait, ask, toast, tryTo, useSave } from './kit.jsx'
import { NONE, addDays, day10, grams, groupBy, isoToday, money, num, pct, plural, sum } from './lib.js'
import { Tabs, useAdd } from './nav.jsx'

const ALLERGENS = ['celery', 'gluten', 'crustaceans', 'eggs', 'fish', 'lupin', 'milk', 'molluscs', 'mustard', 'nuts', 'peanuts', 'sesame', 'soya', 'sulphites']
const KINDS = [['brassica', 'Brassica'], ['mustard', 'Mustard'], ['legume', 'Pea or bean'], ['herb', 'Herb'], ['root/leaf', 'Root or leaf'], ['flower', 'Flower'], ['grain/grass', 'Grain or grass'], ['shoot', 'Shoot'], ['mix', 'Mix of several']]

// What you grow. One card per crop, one panel with everything about it: how to grow it, what goes into a tray, what it gives and costs.
export default function Crops() {
  const res = useResource(keys.crops)
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const yields = useResource(keys.yield).data?.yield ?? NONE
  const crops = res.data?.crops ?? NONE
  const [params, setParams] = useSearchParams()
  const [adding, setAdding] = useState(false)
  const mine = crops.filter((c) => c.growing)
  const open = crops.find((c) => String(c.id) === params.get('id'))
  const show = (id) => setParams(id ? { id } : {}, { replace: true })
  return (
    <>
      <Head title="Crops" sub={mine.length ? `${plural(mine.length, 'crop')} you grow` : null}><Tabs of="/crops" /><Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>Add a crop</Btn></Head>
      <Wait res={res} />
      {res.data && !mine.length && <Empty art={<CropArt size={92} />} title="What do you grow?" action={<Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>Pick your crops</Btn>}>Tap the ones you grow. Only those show up in the rest of the app.</Empty>}
      <div className="grid" style={{ '--w': '164px' }}>
        {mine.map((c) => {
          const g = guide.find((x) => x.crop_id === c.id), y = yields.find((x) => x.crop_id === c.id)
          return (
            <button key={c.id} type="button" className="card crop" onClick={() => show(c.id)} title={c.name}>
              <CropArt crop={c} size={86} />
              <b>{shortName(c.name)}</b>
              {c.is_mix ? <small>Mix</small> : g?.days_to_harvest == null ? <Tag tone="warn">Add days</Tag> : <small>{num(g.days_to_harvest, 1)} days{(y?.avg_yield_g_per_tray || g.est_yield_g_per_tray) && <span className="block">{y?.avg_yield_g_per_tray ? `${grams(y.recent_yield_g_per_tray ?? y.avg_yield_g_per_tray)} a tray` : `about ${grams(g.est_yield_g_per_tray)} a tray`}</span>}</small>}
            </button>
          )
        })}
      </div>
      {open && <CropPanel key={open.id} crop={open} guide={guide.find((x) => x.crop_id === open.id)} crops={crops} onClose={() => show(null)} />}
      {adding && <PickCrops crops={crops} onClose={() => setAdding(false)} />}
    </>
  )
}

/** Every crop there is, as pictures: tap to switch it on or off. */
function PickCrops({ crops, onClose }) {
  const [q, setQ] = useState('')
  const [own, setOwn] = useState(false)
  const [on, setOn] = useState(() => new Set(crops.filter((c) => c.growing).map((c) => c.id)))
  const [first] = useState(on)
  const list = crops.filter((c) => `${c.name} ${c.crop_group} ${c.category}`.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => first.has(b.id) - first.has(a.id) || a.name.localeCompare(b.name))
  const flip = async (c) => {
    const growing = !on.has(c.id)
    const next = new Set(on); if (growing) next.add(c.id); else next.delete(c.id)
    setOn(next)
    if (!(await tryTo(() => write(`/api/crops/${c.id}/growing`, { method: 'PUT', body: { growing } }, CHANGES.crops)))) setOn(on)
  }
  if (own) return <Sheet title="Your own crop" tone="sow" onClose={() => setOwn(false)}><CropFields onDone={() => { setOwn(false); onClose() }} start={q} /></Sheet>
  return (
    <Sheet wide tone="sow" title="Tap the crops you grow" onClose={onClose} foot={<Btn kind="primary" icon="check" onClick={onClose}>Done</Btn>}>
      <div className="row wrap"><label className="searchbox"><Icon name="search" /><input type="search" placeholder="Find a crop" aria-label="Find a crop" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></label><Btn icon="plus" onClick={() => setOwn(true)}>Not in the list</Btn></div>
      <div className="tiles">{list.map((c) => <button key={c.id} type="button" aria-pressed={on.has(c.id)} className={`tile tile-hit${on.has(c.id) ? ' on' : ''}`} title={c.name} onClick={() => flip(c)}><CropArt crop={c} size={60} /><b>{shortName(c.name)}</b>{on.has(c.id) && <span className="picked"><Icon name="check" /></span>}</button>)}</div>
      {!list.length && <p className="muted">No match. Add it as your own crop.</p>}
    </Sheet>
  )
}

function CropPanel({ crop, guide, crops, onClose }) {
  const y = (useResource(keys.yield).data?.yield ?? NONE).find((x) => x.crop_id === crop.id)
  const cost = (useResource(keys.perTray).data?.crops ?? NONE).find((x) => x.crop_id === crop.id)
  const discards = (useResource(keys.discards).data?.discards ?? NONE).filter((d) => d.crop_id === crop.id)
  const sown = sum((useResource(keys.plantings).data?.plantings ?? NONE).filter((p) => p.crop_id === crop.id), (p) => p.trays)
  const [tab, setTab] = useState(crop.is_mix ? 'mix' : 'grow')
  const stop = async () => {
    if (await tryTo(() => write(`/api/crops/${crop.id}/growing`, { method: 'PUT', body: { growing: false } }, CHANGES.crops), `${shortName(crop.name)} is off your list`, { undo: async () => { await write(`/api/crops/${crop.id}/growing`, { method: 'PUT', body: { growing: true } }); invalidate(...CHANGES.crops) } })) onClose()
  }
  const lost = sum(discards, (d) => d.trays)
  return (
    <Sheet tone="sow" title={shortName(crop.name)} sub={crop.name !== shortName(crop.name) ? crop.name : KINDS.find(([k]) => k === crop.category)?.[1]} art={<CropArt crop={crop} size={58} />} onClose={onClose}>
      {!crop.is_mix && (y || cost || guide?.est_yield_g_per_tray) && <div className="stats three-s">
        <Stat label="A tray gives" value={y ? grams(y.recent_yield_g_per_tray ?? y.avg_yield_g_per_tray) : guide?.est_yield_g_per_tray ? `~${grams(guide.est_yield_g_per_tray)}` : '—'} sub={y?.recent_harvest_count ? `${plural(y.recent_harvest_count, 'harvest')}, last 6 weeks` : y ? 'none weighed for 6 weeks' : guide?.est_yield_g_per_tray ? 'your estimate' : 'weigh one'} />
        <Stat label="A tray costs" value={cost?.total_per_tray == null ? '—' : money(cost.total_per_tray)} sub={cost?.lines_missing_cost ? 'a price is missing' : cost ? 'with running costs' : 'say what goes in'} />
        <Stat label="Lost" value={sown ? pct(lost / sown) : '—'} sub={`of ${plural(sown, 'tray')}`} /></div>}
      <Chips label="Show" value={tab} onChange={setTab} options={crop.is_mix ? [['mix', 'What is in it', 'mix'], ['about', 'About', 'note']] : [['grow', 'Growing', 'sow'], ['cost', 'What goes in', 'soil'], ['about', 'About', 'note']]} />
      {/* only once its saved numbers are here: a form opened too early would be blank, and saving it would wipe them */}
      {tab === 'grow' && (guide ? <Growing crop={crop} g={guide} /> : <Wait res={{ loading: true }} />)}
      {tab === 'cost' && <Recipe crop={crop} g={guide} cost={cost} />}
      {tab === 'mix' && <Mix crop={crop} crops={crops} />}
      {tab === 'about' && <>
        <p className="say"><Icon name="alert" />{crop.allergens.length ? `Contains ${crop.allergens.join(', ')}` : 'No allergens listed'}{crop.allergen_verified ? '' : '. Not yet checked with the seed supplier'}.</p>
        {crop.allergen_notes && <p>{crop.allergen_notes}</p>}{crop.notes && <p>{crop.notes}</p>}
        {crop.seed_sources?.length > 0 && <p className="muted">Seed sold by {crop.seed_sources.join(', ')}.</p>}
        {crop.is_custom && <More label="Change this crop"><CropFields crop={crop} onDone={onClose} /></More>}
        <div><Btn icon="x" onClick={stop}>I do not grow this any more</Btn></div>
      </>}
    </Sheet>
  )
}

/** The planting guide. These few numbers drive everything automatic: when to sow, when to uncover, when it is ready, how much seed. */
function Growing({ crop, g }) {
  const blank = (k) => (g?.[k] == null ? '' : Number(g[k]))
  const start = { days_to_harvest: blank('days_to_harvest'), seed_g_per_tray: blank('seed_g_per_tray'), soak_hours: blank('soak_hours'), blackout_days: blank('blackout_days'), medium: g?.medium ?? '', notes: g?.notes ?? '', est_yield_g_per_tray: blank('est_yield_g_per_tray'), sow_day: g?.sow_day ?? '' }
  const [f, setF] = useState(start)
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = () => run(async () => { await write(`/api/guide/${crop.id}`, { method: 'PUT', body: f }, CHANGES.crops); toast('Saved') })
  const avg = g?.logged_days_to_harvest == null ? null : Math.round(Number(g.logged_days_to_harvest) * 10) / 10
  return (
    <Form onSave={save}>
      <div className="two">
        <Field label="Days from sowing to harvest" suffix="days" hint={avg != null && Number(f.days_to_harvest) !== avg ? `Yours have taken ${num(avg, 1)}` : null}><input type="number" inputMode="decimal" step="any" min="0" value={f.days_to_harvest} onChange={set('days_to_harvest')} /></Field>
        <Field label="Seed per tray" suffix="g"><input type="number" inputMode="decimal" step="any" min="0" value={f.seed_g_per_tray} onChange={set('seed_g_per_tray')} /></Field>
        <Field label="Days in the dark" suffix="days"><input type="number" inputMode="decimal" step="any" min="0" value={f.blackout_days} onChange={set('blackout_days')} /></Field>
        <Field label="Soak the seed" suffix="hours"><input type="number" inputMode="decimal" step="any" min="0" value={f.soak_hours} onChange={set('soak_hours')} /></Field>
        <Field label="Estimated yield per tray" suffix="g" hint={g?.logged_yield_g_per_tray != null ? `Not used: yours have weighed ${grams(g.logged_yield_g_per_tray)}` : 'Plans your sowing until you weigh a harvest'}><input type="number" inputMode="decimal" step="any" min="0" value={f.est_yield_g_per_tray} onChange={set('est_yield_g_per_tray')} /></Field>
        <Field label="Sow it on"><select value={f.sow_day} onChange={set('sow_day')}><option value="">Any sowing day</option>{['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select></Field>
      </div>
      <Field label="Grown on"><input type="text" value={f.medium} placeholder="e.g. Compost" onChange={set('medium')} maxLength={100} /></Field>
      <Field label="Notes"><textarea value={f.notes} onChange={set('notes')} maxLength={2000} /></Field>
      <Err msg={err} />
      <Btn kind="primary" icon="check" busy={busy} disabled={JSON.stringify(f) === JSON.stringify(start)} onClick={save}>Save</Btn><button type="submit" hidden />
    </Form>
  )
}

/** What one tray uses, so its cost is known. Seed follows the planting guide; the rest is an amount per tray. */
function Recipe({ crop, g, cost }) {
  const lines = (useResource(keys.recipes).data?.items ?? NONE).filter((r) => r.crop_id === crop.id && r.is_current)
  const items = (useResource(keys.costItems).data?.items ?? NONE).filter((i) => i.kind === 'consumable')
  const all = useResource(keys.recipes).data?.items ?? NONE
  const [pick, setPick] = useState('')
  const [qty, setQty] = useState('')
  const addNew = useAdd()
  const free = items.filter((i) => !i.archived && !lines.some((l) => l.item_id === i.id) && ['seed', 'compost', 'other'].includes(i.category ?? 'other') && (i.category !== 'seed' || i.name.toLowerCase().includes(shortName(crop.name).toLowerCase().split(' ')[0])))
  const chosen = items.find((i) => String(i.id) === pick)
  const seed = chosen?.category === 'seed'
  const today = isoToday()
  const add = async () => { if (await tryTo(() => write('/api/costs/recipes', { body: { crop_id: crop.id, item_id: chosen.id, ...(seed ? { from_planting_guide: true } : { qty_per_tray: Number(qty) }), valid_from: lines.length || sownBefore ? today : null } }, CHANGES.costs), `${chosen.name} added`)) { setPick(''); setQty('') } }
  const sownBefore = all.some((r) => r.crop_id === crop.id)
  // what most of your other crops are grown on, to copy with one tap
  const common = [...groupBy(all.filter((r) => r.crop_id !== crop.id && r.is_current && r.category !== 'seed' && !r.from_planting_guide && items.some((i) => i.id === r.item_id && !i.archived)), (r) => `${r.item_id}|${r.qty_per_tray}`).values()].sort((a, b) => b.length - a.length)[0]?.[0]
  const copy = () => tryTo(() => write('/api/costs/recipes', { body: { crop_id: crop.id, item_id: common.item_id, qty_per_tray: Number(common.qty_per_tray), valid_from: sownBefore ? today : null } }, CHANGES.costs), `${common.item_name} added`)
  // trays already sown keep what they were made with: the old line ends yesterday and a new one starts today
  const change = (l, v) => tryTo(async () => {
    if (!l.valid_from || day10(l.valid_from) < today) {
      await write(`/api/costs/recipes/${l.id}`, { method: 'PATCH', body: { valid_to: addDays(today, -1) } })
      if (v != null) await write('/api/costs/recipes', { body: { crop_id: crop.id, item_id: l.item_id, qty_per_tray: v, valid_from: today } })
    } else if (v == null) await write(`/api/costs/recipes/${l.id}`, { method: 'DELETE' })
    else await write(`/api/costs/recipes/${l.id}`, { method: 'PATCH', body: { qty_per_tray: v } })
    invalidate(...CHANGES.costs)
  }, v == null ? `${l.item_name} taken out` : 'Saved')
  return (
    <div className="group">
      {lines.length > 0 && <ul className="rows panel">{lines.map((l) => (
        <li key={l.id}><Icon name={itemIcon(l.category)} /><span className="grow"><b>{l.item_name}</b><small>{l.cost_per_tray == null ? <span className="bad-text">{l.qty_per_tray == null ? 'Set the seed per tray under Growing' : 'No price yet: add what you paid with the Add button'}</span> : `${money(l.cost_per_tray)} a tray`}</small></span>
          {l.from_planting_guide ? <span className="mono muted">{l.qty_per_tray == null ? '—' : `${num(l.qty_per_tray, 1)} ${l.unit}`}</span> : <Amount l={l} onSave={(v) => change(l, v)} />}
          <button type="button" className="icon-btn" onClick={() => change(l, null)}><Icon name="x" label={`Take out ${l.item_name}`} /></button></li>
      ))}</ul>}
      {!lines.length && <p className="muted">Say what one tray uses (seed, compost) and the app works out what every tray and punnet costs you.</p>}
      {common && !lines.some((l) => l.category !== 'seed') && <button type="button" className="again" onClick={copy}><Icon name="copy" /><span><b>Same as most of your crops</b><small>{num(common.qty_per_tray, 1)} {common.unit} of {common.item_name}</small></span></button>}
      {/* nothing of this kind bought yet: an empty list would be a dead end, so offer the way to add one */}
      {!lines.length && !free.length && <div><Btn icon="plus" onClick={() => addNew('buy', { kind: 'supply' })}>Add compost or another supply</Btn></div>}
      <div className="row wrap">
        <select aria-label="Add" value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: '1 1 190px', width: 'auto' }}><option value="">Add something…</option>{free.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select>
        {chosen && !seed && <span className="with-suffix" style={{ width: 130 }}><input type="number" inputMode="decimal" step="any" min="0" aria-label="Amount per tray" placeholder="Per tray" value={qty} onChange={(e) => setQty(e.target.value)} autoFocus /><i>{chosen.unit}</i></span>}
        {chosen && <Btn kind="primary" icon="plus" disabled={!seed && !(Number(qty) > 0)} onClick={add}>Add</Btn>}
      </div>
      {seed && <small className="muted">Uses {g?.seed_g_per_tray ? `${num(g.seed_g_per_tray, 1)} g, the` : 'the'} seed per tray under Growing.</small>}
      {cost && <p className="muted">{money(cost.consumables_per_tray)} of supplies, {money(cost.tray_depreciation)} tray wear{cost.overhead_per_tray != null ? ` and ${money(cost.overhead_per_tray)} of running costs` : ''}.</p>}
    </div>
  )
}
function Amount({ l, onSave }) {
  const [v, setV] = useState(Number(l.qty_per_tray_entered ?? l.qty_per_tray ?? 0))
  const done = () => Number(v) > 0 && Number(v) !== Number(l.qty_per_tray_entered) && onSave(Number(v))
  return <form onSubmit={(e) => { e.preventDefault(); done() }}><span className="with-suffix" style={{ width: 104 }}><input type="number" inputMode="decimal" step="any" min="0" aria-label={`${l.item_name} per tray`} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} /><i>{l.unit}</i></span></form>
}

function Mix({ crop, crops }) {
  const res = useResource(`/api/crops/${crop.id}/mix`)
  return res.data ? <MixForm crop={crop} crops={crops} saved={res.data.components} /> : <Wait res={res} />
}
function MixForm({ crop, crops, saved }) {
  const [v, setV] = useState(Object.fromEntries(saved.map((c) => [c.crop_id, c.share_pct])))
  const [run, busy, err] = useSave()
  const total = sum(Object.values(v), (x) => x)
  const ids = Object.keys(v)
  const flip = (id) => {                                                           // equal shares until you say otherwise
    const equal = new Set(Object.values(v).map(Number)).size <= 1
    const next = { ...v }
    if (next[id] !== undefined) delete next[id]; else next[id] = Math.max(1, Math.round(100 - total)) || 1
    const n = Object.keys(next).length
    setV(equal && n ? Object.fromEntries(Object.keys(next).map((k, i) => [k, i === 0 ? Math.round((100 - Math.floor(100 / n) * (n - 1)) * 10) / 10 : Math.floor(100 / n)])) : next)
  }
  const save = () => run(async () => { await write(`/api/crops/${crop.id}/mix`, { method: 'PUT', body: { components: ids.map((id) => ({ crop_id: Number(id), share_pct: Number(v[id]) })) } }, CHANGES.crops); toast('Saved') })
  const offered = crops.filter((c) => !c.is_mix && c.id !== crop.id && (c.growing || v[c.id] !== undefined))
  return (
    <Form onSave={save}>
      <ul className="tiles pick">{offered.map((c) => <li key={c.id} className={`tile${v[c.id] !== undefined ? ' on' : ''}`}><button type="button" className="tile-hit" aria-pressed={v[c.id] !== undefined} onClick={() => flip(c.id)}><CropArt crop={c} size={50} /><b>{shortName(c.name)}</b></button>
        {v[c.id] !== undefined && <span className="with-suffix"><input type="number" inputMode="decimal" step="any" min="0" max="100" aria-label={`${c.name}, per cent`} value={v[c.id]} onChange={(e) => setV({ ...v, [c.id]: e.target.value })} /><i>%</i></span>}</li>)}</ul>
      {ids.length > 0 && Math.abs(total - 100) > 0.05 && <p className="say warn"><Icon name="alert" />That adds up to {num(total, 1)}%. It should be 100%.</p>}
      <Err msg={err} />
      <Btn kind="primary" icon="check" busy={busy} disabled={!ids.length || total > 100.01} onClick={save}>Save mix</Btn><button type="submit" hidden />
    </Form>
  )
}

function CropFields({ crop, onDone, start = '' }) {
  const [f, setF] = useState({ name: crop?.name ?? start, category: crop?.category ?? 'brassica', allergens: crop?.allergens ?? NONE, allergen_notes: crop?.allergen_notes ?? '', notes: crop?.notes ?? '', crop_group: crop?.crop_group ?? '' })
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const save = () => run(async () => { await write(crop ? `/api/crops/${crop.id}` : '/api/crops', { method: crop ? 'PATCH' : 'POST', body: { ...f, crop_group: f.crop_group || f.name, is_mix: f.category === 'mix' } }, CHANGES.crops); toast(crop ? 'Saved' : `${f.name} added`); onDone() })
  const remove = async () => { if (await ask({ title: `Delete ${crop.name}?`, text: 'Only possible while nothing uses it.', yes: 'Delete', danger: true }) && await tryTo(() => write(`/api/crops/${crop.id}`, { method: 'DELETE' }, CHANGES.crops), 'Deleted')) onDone() }
  return (
    <Form onSave={save}>
      <Field label="Name"><input type="text" value={f.name} onChange={set('name')} required autoFocus={!crop} maxLength={120} /></Field>
      <Chips label="Kind" value={f.category} onChange={set('category')} options={KINDS} />
      <div className="group"><h3><Icon name="alert" />Allergens</h3><div className="row wrap">{ALLERGENS.map((a) => <Switch key={a} on={f.allergens.includes(a)} onChange={(on) => set('allergens')(on ? [...f.allergens, a] : f.allergens.filter((x) => x !== a))}>{a}</Switch>)}</div></div>
      <Field label="Notes"><textarea value={f.notes} onChange={set('notes')} /></Field>
      <Err msg={err} />
      <div className="row"><Btn kind="primary" icon="check" busy={busy} disabled={!f.name.trim()} onClick={save}>{crop ? 'Save' : 'Add crop'}</Btn>{crop && <Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn>}</div><button type="submit" hidden />
    </Form>
  )
}
