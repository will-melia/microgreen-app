import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { sow, useSowPlan, wayName } from './actions.jsx'
import { Ways, sowing } from './SowRow.jsx'
import Icon from './art/icons.jsx'
import { BagArt, CropArt, ProductArt, TrayArt, shortName } from './art/art.jsx'
import OrderForm from './OrderForm.jsx'
import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Empty, Err, Field, Seg, Sheet, Tiles, When, toast, useSave } from './kit.jsx'
import { NONE, day10, fmtDay, isoToday, money, moneySign, num, plural } from './lib.js'

/** The Add button, from anywhere: sow, take an order, get paid, or write down something you bought. */
export default function Adding({ what, props = {}, onClose, go }) {
  const navigate = useNavigate()
  if (what === 'sow') return <SowForm {...props} onClose={onClose} />
  if (what === 'order') return <OrderForm {...props} onClose={onClose} />
  if (what === 'buy') return <BuyForm {...props} onClose={onClose} />
  return (
    <Sheet title="Add" onClose={onClose}>
      <div className="choose">
        <button type="button" className="tone-sow" onClick={() => go('sow')}><TrayArt grown={0.700} /><b>Sow trays</b></button>
        <button type="button" className="tone-deliver" onClick={() => go('order')}><ProductArt size={92} /><b>New order</b></button>
        <button type="button" className="tone-money" onClick={() => { onClose(); navigate('/money/owed') }}><Icon name="paid" size={72} /><b>Got paid</b></button>
        <button type="button" className="tone-harvest" onClick={() => go('buy')}><BagArt level={0.700} size={84} /><b>Bought something</b></button>
      </div>
    </Sheet>
  )
}

/**
 * Tap a crop for each tray you sowed. What the plan wants on the day it was opened for is first. A sowing can only be written down once it has
 * happened, so for a day still to come it shows the plan and waits.
 */
function SowForm({ day, onClose }) {
  const crops = (useResource(keys.crops).data?.crops ?? NONE).filter((c) => c.growing && !c.is_mix)
  const plantings = useResource(keys.plantings).data?.plantings ?? NONE
  const today = isoToday()
  const planDay = day ?? today
  const due = useSowPlan().rows.filter((r) => r.day === planDay)
  const [n, setN] = useState({})
  const [on, setOn] = useState(planDay)
  const future = on > today
  const [busy, setBusy] = useState(false)
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const perTray = (id) => { const g = guide.find((x) => x.crop_id === id)?.seed_g_per_tray; return g ? `${num(g)} g seed` : null }
  const lastSown = (id) => day10(plantings.find((p) => p.crop_id === id)?.sown_on)
  const need = (id) => due.find((d) => d.crop_id === id)?.trays ?? 0
  const list = [...crops].sort((a, b) => (need(b.id) > 0) - (need(a.id) > 0) || lastSown(b.id).localeCompare(lastSown(a.id)) || a.name.localeCompare(b.name))
  const [details, setDetails] = useState({})                                 // crop id -> what is done differently with some of its trays
  const rows = list.filter((c) => Number(n[c.id]) > 0).map((c) => sowing({ crop_id: c.id, crop_name: c.name, trays: Number(n[c.id]) }, details[c.id]))
  const setCrop = (id) => (patch) => setDetails((was) => ({ ...was, [id]: { ...was[id], ...patch } }))
  const total = rows.reduce((a, r) => a + r.trays, 0)
  const save = async () => { setBusy(true); if (await sow(rows, { on })) onClose(); else setBusy(false) }
  return (
    <Sheet wide tone="sow" title="Sow trays" sub="Tap a crop once for each tray" onClose={onClose}
      foot={<>{future ? <span className="when"><Icon name="calendar" />{fmtDay(on)}<button type="button" className="textlink" onClick={() => setOn(today)}>Sown today</button></span> : <When value={on} onChange={setOn} label="Sown on" />}
        <Btn kind="tone" icon="sow" busy={busy} disabled={!total || future} onClick={save}>{future ? `Record it on ${fmtDay(on)}` : total ? `Sow ${plural(total, 'tray')}` : 'Sow'}</Btn></>}>
      {due.length > 0 && <button type="button" className="again" onClick={() => setN(total ? {} : Object.fromEntries(due.map((d) => [d.crop_id, d.trays])))}><Icon name={total ? 'undo' : 'check'} /><span><b>{total ? 'Start again' : planDay === today ? 'Fill in what is due today' : `Fill in the plan for ${fmtDay(planDay)}`}</b><small>{total ? rows.map((r) => `${r.trays} ${shortName(r.crop_name)}`).join(', ') : due.map((d) => `${d.trays} ${shortName(d.crop_name)}`).join(', ')}</small></span></button>}
      <Tiles unit="trays" max={10000} value={n} onChange={setN} empty={<Empty title="No crops yet" art={<Icon name="crops" size={56} />}>Pick what you grow under Crops first.</Empty>}
        items={list.map((c) => ({ id: c.id, name: shortName(c.name), full: c.name, art: <CropArt crop={c} size={60} />, sub: perTray(c.id), flag: need(c.id) ? `${need(c.id)} due` : null }))} />
      {rows.length > 0 && !future && <div className="group">
        <h3><Icon name="note" />Done any differently? <small className="muted">Only if you want</small></h3>
        {rows.map((r) => {
          const st = details[r.crop_id] ?? {}, tip = guide.find((x) => x.crop_id === r.crop_id)
          const other = r.trays - r.ways.reduce((a, w) => a + w.trays, 0)
          return (
            <div key={r.crop_id} className="sow-more">
              <button type="button" className="textlink" aria-expanded={!!st.open} onClick={() => setCrop(r.crop_id)({ open: !st.open })}><Icon name="down" />{shortName(r.crop_name)}, {plural(r.trays, 'tray')}: seed, bag, compost, note</button>
              {r.ways.length > 0 && <p className="sow-plan">{r.ways.map((w) => `${plural(w.trays, 'tray')}: ${wayName(w)}`).join(' · ')}{other > 0 ? ` · ${other} as usual` : ''}</p>}
              {st.open && <Ways r={{ crop_id: r.crop_id, seed_each: Number(tip?.seed_g_per_tray) || null, medium: tip?.medium ?? '' }} trays={r.trays} st={st} set={setCrop(r.crop_id)} />}
            </div>
          )
        })}
      </div>}
    </Sheet>
  )
}

const KIND_ICON = { seed: 'bag', compost: 'soil', packaging: 'box', label: 'tag' }
export const itemIcon = (c) => KIND_ICON[c] ?? { electricity: 'bolt', water: 'drop', rent: 'house', labour: 'person', delivery: 'deliver', tray: 'trays', light: 'light', shelving: 'shelf', tool: 'tool' }[c] ?? 'tag'

/** Bought seed or supplies: pick it, and last time's size, price and supplier are already filled in. */
export function BuyForm({ kind = 'seed', crop_id = null, item_id = null, onClose }) {
  const crops = (useResource(keys.crops).data?.crops ?? NONE).filter((c) => c.growing && !c.is_mix)
  const bags = useResource(keys.seed).data?.batches ?? NONE
  const items = (useResource(keys.costItems).data?.items ?? NONE).filter((i) => i.kind === 'consumable' && !i.archived && i.category !== 'seed')
  const purchases = useResource(keys.purchases).data?.items ?? NONE
  const lastBag = (id) => bags.filter((b) => b.crop_id === id).sort((a, b) => (b.purchased_on ?? '').localeCompare(a.purchased_on ?? '') || b.id - a.id)[0]
  const lastBuy = (id) => purchases.filter((p) => p.item_id === id).sort((a, b) => b.purchased_on.localeCompare(a.purchased_on) || b.id - a.id)[0]
  const start = (k, id) => {
    const b = k === 'seed' ? lastBag(id) : lastBuy(id)
    return { size: b ? Number(b.bought_g ?? b.pack_size) || '' : '', cost: b ? Number(b.cost ?? b.price_paid) || '' : '', supplier: b?.supplier ?? '', on: isoToday(), used: '', batch: '' }
  }
  const [what, setWhat] = useState(kind)
  const [id, setId] = useState(kind === 'seed' ? crop_id : item_id)
  const [f, setF] = useState(() => start(kind, kind === 'seed' ? crop_id : item_id))
  const [fresh, setFresh] = useState(null)                                     // a supply that is not on the list yet: { name, unit, category }
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const pick = (v) => { setId(v); setF(start(what, v)) }
  const crop = crops.find((c) => c.id === id), item = items.find((i) => i.id === id)
  const suppliers = [...new Set([...bags.map((b) => b.supplier), ...purchases.map((p) => p.supplier)].filter(Boolean))].sort()
  const unit = what === 'seed' ? 'g' : fresh ? fresh.unit : item?.unit
  const ready = (what === 'seed' ? crop && f.batch.trim() : item || fresh?.name) && Number(f.size) > 0 && f.cost !== ''
  const each = ready ? Number(f.cost) / Number(f.size) : null

  const save = () => run(async () => {
    if (what === 'seed') {
      // the bag is known by the number printed on it; a second bag with the same number gets "(2)"
      const base = f.batch.trim()
      let ref = base
      for (let i = 2; bags.some((b) => b.batch_ref === ref); i++) ref = `${base} (${i})`
      const r = await write('/api/seed-batches', { body: { batch_ref: ref, crop_id: crop.id, crop_name: crop.name, supplier: f.supplier || null, purchased_on: f.on, bought_g: Number(f.size), cost: Number(f.cost), record_purchase: true } }, CHANGES.costs)
      invalidate(...CHANGES.trays)
      toast(`${num(f.size)} g of ${shortName(crop.name)} seed added`, { undo: async () => { const b = (await write(`/api/seed-batches/${r.id}?purchase=true`, { method: 'DELETE' })); invalidate(...CHANGES.costs); return b } })
    } else {
      const itemId = item?.id ?? (await write('/api/costs/items', { body: { name: fresh.name, kind: 'consumable', unit: fresh.unit, category: fresh.category } })).id
      const r = await write('/api/costs/purchases', { body: { item_id: itemId, supplier: f.supplier || null, purchased_on: f.on, pack_size: Number(f.size), price_paid: Number(f.cost) } }, CHANGES.costs)
      toast(`${item?.name ?? fresh.name}: ${money(f.cost)}`, { undo: async () => { await write(`/api/costs/purchases/${r.id}`, { method: 'DELETE' }); invalidate(...CHANGES.costs) } })
    }
    onClose()
  })

  return (
    <Sheet tone="harvest" title={crop ? `${shortName(crop.name)} seed` : item?.name ?? (fresh ? 'New supply' : 'What did you buy?')} art={crop ? <CropArt crop={crop} size={44} /> : item ? <Icon name={itemIcon(item.category)} size={30} /> : null} onClose={onClose}
      sub={(crop || item || fresh) && <button type="button" className="textlink" onClick={() => { setId(null); setFresh(null) }}>Something else</button>}
      foot={(crop || item || fresh) && <><When value={f.on} onChange={set('on')} label="Bought on" /><Btn kind="tone" icon="check" busy={busy} disabled={!ready} onClick={save}>Save</Btn></>}>
      {!crop && !item && !fresh && <>
        <Seg label="Kind" value={what} onChange={(v) => { setWhat(v); setId(null) }} options={[['seed', 'Seed', 'bag'], ['supply', 'Supplies', 'box']]} />
        {what === 'seed' ? <div className="tiles">{crops.map((c) => <button key={c.id} type="button" className="tile tile-hit" title={c.name} onClick={() => pick(c.id)}><CropArt crop={c} size={56} /><b>{shortName(c.name)}</b></button>)}</div>
          : <div className="tiles">{items.map((i) => <button key={i.id} type="button" className="tile tile-hit" onClick={() => pick(i.id)}><Icon name={itemIcon(i.category)} size={40} /><b>{i.name}</b></button>)}
            <button type="button" className="tile tile-hit" onClick={() => { setFresh({ name: '', unit: 'each', category: 'packaging' }); setF(start('supply', null)) }}><Icon name="plus" size={40} /><b>Something new</b></button></div>}
      </>}
      {(crop || item || fresh) && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); if (ready) save() }}>
          {fresh && <><Field label="What is it?"><input type="text" value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} autoFocus /></Field>
            <div className="two"><Field label="Used for"><select value={fresh.category} onChange={(e) => setFresh({ ...fresh, category: e.target.value, unit: { packaging: 'each', label: 'each', compost: 'L' }[e.target.value] ?? fresh.unit })}><option value="packaging">Packaging</option><option value="label">Labels</option><option value="compost">Growing medium</option><option value="other">Other</option></select></Field>
              <Field label="Counted in"><select value={fresh.unit} onChange={(e) => setFresh({ ...fresh, unit: e.target.value })}><option value="each">each</option><option value="L">litres</option><option value="g">grams</option><option value="ml">ml</option><option value="m">metres</option></select></Field></div></>}
          {what === 'seed' && <Field label="Batch number" hint="On the seed bag. Environmental health ask for it"><input type="text" maxLength={90} value={f.batch} onChange={set('batch')} autoFocus /></Field>}
          <div className="two">
            <Field label={unit === 'each' ? 'How many in the pack' : 'How much'} suffix={unit === 'each' ? '' : unit}><input type="number" inputMode="decimal" step="any" min="0" value={f.size} onChange={set('size')} autoFocus={!fresh && what !== 'seed'} /></Field>
            <Field label={`What you paid (${moneySign()})`}><input type="number" inputMode="decimal" step="any" min="0" value={f.cost} onChange={set('cost')} /></Field>
          </div>
          <Field label="From"><input type="text" list="suppliers" value={f.supplier} onChange={set('supplier')} placeholder="Supplier" /></Field>
          <datalist id="suppliers">{suppliers.map((s) => <option key={s} value={s} />)}</datalist>
          {each != null && <p className="muted">{what === 'seed' ? `${money(each * 1000)} a kilo` : `${money(each, each < 0.1 ? 4 : 2)} ${unit === 'each' ? 'each' : `per ${unit}`}`}</p>}
          <Err msg={err} />
          <button type="submit" hidden />
        </form>
      )}
    </Sheet>
  )
}
