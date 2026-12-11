import { useState } from 'react'
import { Link } from 'react-router-dom'
import { itemIcon } from './Adding.jsx'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Chips, Err, Field, Form, Head, More, Panel, Seg, Sheet, Stepper, Switch, Tag, Wait, ask, toast, tryTo, useSave } from './kit.jsx'
import { NONE, addDays, day10, fmtShort, isoToday, money, moneySign, num, numOrNull } from './lib.js'
import { Tabs, useAdd } from './nav.jsx'
import './Money.css'

const unitMoney = (v) => (v == null ? '—' : money(v, v !== 0 && v < 0.1 ? 4 : 2))
const PARTS = [['consumables_per_tray', 'Seed and compost', '#708060'], ['tray_depreciation', 'Tray wear', '#c98500'], ['overhead_per_tray', 'Running costs', '#2a78d6']]
const FREQ = [['weekly', 'a week', 365 / 7], ['monthly', 'a month', 12], ['quarterly', 'a quarter', 4], ['yearly', 'a year', 1], ['daily', 'a day', 365]]
const perDay = (o) => (o.basis === 'estimate' ? (o.watts / 1000) * o.hours_per_day * o.price_per_kwh : (o.amount * (FREQ.find(([k]) => k === o.frequency)?.[2] ?? 12)) / 365)
const done = () => invalidate(...CHANGES.costs)

/** The cost item with this name, made if it is new. */
async function itemFor(items, { name, kind, unit, category }) {
  const same = items.find((i) => i.kind === kind && i.name.toLowerCase() === name.toLowerCase())
  if (!same) return (await write('/api/costs/items', { body: { name, kind, unit, category } })).id
  if (same.archived) await write(`/api/costs/items/${same.id}`, { method: 'PATCH', body: { archived: false } })
  return same.id
}

// What it costs to grow: a tray of each crop, and the things behind it. All of it feeds the profit on every order by itself.
export default function Costs() {
  const trayR = useResource(keys.perTray)
  const items = useResource(keys.costItems).data?.items ?? NONE
  const purchases = useResource(keys.purchases).data?.items ?? NONE
  const overheads = useResource(keys.overheads).data?.items ?? NONE
  const equipment = useResource(keys.equipment).data?.items ?? NONE
  const settings = useResource(keys.costSettings).data?.settings
  const add = useAdd()
  const [open, setOpen] = useState(null)                         // { supply | bill | kit: row or {} }
  const today = isoToday()
  const d = trayR.data
  const crops = (d?.crops ?? NONE).filter((c) => c.consumables_per_tray > 0 || c.lines_missing_cost > 0)
  const most = Math.max(0, ...crops.map((c) => c.consumables_per_tray + c.tray_depreciation + (c.overhead_per_tray ?? 0)))
  const supplies = items.filter((i) => i.kind === 'consumable' && !i.archived && i.category !== 'seed')
  const nameOf = (id) => items.find((i) => i.id === id)
  const live = overheads.filter((o) => !o.valid_to || day10(o.valid_to) >= today), ended = overheads.filter((o) => !live.includes(o))
  const inUse = equipment.filter((e) => !e.retired_on), retired = equipment.filter((e) => e.retired_on)
  const bill = (o) => <li key={o.id}><button type="button" className="rowhit" onClick={() => setOpen({ bill: o })}><Icon name={itemIcon(nameOf(o.item_id)?.category)} /><span className="grow"><b>{nameOf(o.item_id)?.name}</b><small>{o.basis === 'estimate' ? `${num(o.watts)} W, ${num(o.hours_per_day, 1)} hours a day` : `${money(o.amount)} ${FREQ.find(([k]) => k === o.frequency)?.[1]}`}{o.valid_to ? `, until ${fmtShort(o.valid_to)}` : ''}</small></span><span className="mono">{money(perDay(o))}<small>a day</small></span></button></li>
  const kit = (e) => <li key={e.id}><button type="button" className="rowhit" onClick={() => setOpen({ kit: e })}><Icon name={itemIcon(nameOf(e.item_id)?.category)} /><span className="grow"><b>{nameOf(e.item_id)?.name}{e.quantity > 1 ? ` × ${num(e.quantity)}` : ''}</b><small>{e.method === 'per_use' ? `lasts ${num(e.life_uses)} trays` : e.method === 'straight_line' ? `lasts ${num(e.life_years, 1)} years` : `counted in full ${fmtShort(e.purchased_on)}`}{e.retired_on ? `, finished ${fmtShort(e.retired_on)}` : ''}</small></span><span className="mono">{money(e.quantity * e.price_each)}</span></button></li>
  return (
    <>
      <Head title="Costs"><Tabs of="/money" /><Btn icon="plus" kind="primary" onClick={() => add('buy', { kind: 'supply' })}>Bought something</Btn></Head>
      <Wait res={trayR} />
      <div className="cost-2">
        <div className="stack">
          <Panel title="What a tray costs" icon="trays" aside={<span className="legend" style={{ paddingTop: 0 }}>{PARTS.map(([k, t, c]) => <span key={k}><i className="swatch" style={{ background: c }} />{t}</span>)}</span>}>
            {d && !crops.length && <p className="muted">Say what goes into a tray of each crop, under <Link to="/crops">Crops</Link>, and its cost shows up here.</p>}
            <ul className="rows tight">{crops.map((c) => (
              <li key={c.crop_id}><Link className="rowhit" to={`/crops?id=${c.crop_id}`} title={PARTS.map(([k, t]) => `${t} ${money(c[k])}`).join(', ')}><CropArt id={c.crop_id} size={38} /><span className="grow"><b>{shortName(c.name)}</b><span className="parts">{PARTS.map(([k, , color]) => c[k] > 0 && <i key={k} style={{ width: `${(c[k] / most) * 100}%`, background: color }} />)}</span></span>{c.total_per_tray == null ? <Tag tone="warn">A price is missing</Tag> : <span className="mono">{money(c.total_per_tray)}</span>}</Link></li>
            ))}</ul>
            {d?.trays_sown_per_day_28d > 0 && <p className="muted" style={{ marginTop: 10 }}>Running costs are {money(d.overhead_per_day)} a day, shared over the {num(d.trays_sown_per_day_28d, 1)} trays a day you have been sowing.</p>}
          </Panel>
          <Panel title="Supplies" icon="box">
            {!supplies.length && <p className="muted">Compost, punnets, labels. Add them as you buy them.</p>}
            <ul className="rows tight">{supplies.map((i) => { const p = purchases.find((x) => x.item_id === i.id); return (
              <li key={i.id}><button type="button" className="rowhit" onClick={() => setOpen({ supply: i })}><Icon name={itemIcon(i.category)} /><span className="grow"><b>{i.name}</b><small>{p ? `${money(p.price_paid)} for ${num(p.pack_size, 1)}${i.unit === 'each' ? '' : ` ${i.unit}`}, ${fmtShort(p.purchased_on)}` : 'Never bought'}</small></span><span className="mono">{unitMoney(i.unit_cost)}<small>{i.unit === 'each' ? 'each' : `per ${i.unit}`}</small></span></button></li>
            ) })}</ul>
            <p className="muted" style={{ marginTop: 10 }}>Seed is under <Link to="/trays/seed">Trays, Seed</Link>.</p>
          </Panel>
        </div>
        <div className="stack">
          <Panel title="Running costs" icon="bolt" aside={<Btn className="small" icon="plus" onClick={() => setOpen({ bill: {} })}>Add</Btn>}>
            {!live.length && <p className="muted">Electricity, water, rent: anything you pay whether or not you sow.</p>}
            <ul className="rows tight">{live.map(bill)}</ul>
            {ended.length > 0 && <More label={`Ended (${ended.length})`}><ul className="rows tight">{ended.map(bill)}</ul></More>}
          </Panel>
          <Panel title="Equipment" icon="tool" aside={<Btn className="small" icon="plus" onClick={() => setOpen({ kit: {} })}>Add</Btn>}>
            {!inUse.length && <p className="muted">Trays, lights, shelves: things you buy once and use for a long time.</p>}
            <ul className="rows tight">{inUse.map(kit)}</ul>
            {retired.length > 0 && <More label={`Finished (${retired.length})`}><ul className="rows tight">{retired.map(kit)}</ul></More>}
          </Panel>
          {settings && <Panel title="How it is worked out" icon="scales"><div className="stack">
            <Seg label="Price used" value={settings.default_unit_cost_method} onChange={(v) => tryTo(() => write('/api/costs/settings', { method: 'PUT', body: { default_unit_cost_method: v } }, CHANGES.costs), 'Saved')} options={[['latest', 'Latest price'], ['average_recent', `Average of last ${settings.average_recent_n}`]]} />
            <Switch on={settings.include_labour} onChange={(v) => tryTo(() => write('/api/costs/settings', { method: 'PUT', body: { include_labour: v } }, CHANGES.costs), 'Saved')}>Count labour in running costs</Switch>
            <Field label="Count costs from" hint="Weeks ending before this show sales only. Empty: from your first sowing."><input type="date" key={settings.counted_from ?? ''} defaultValue={settings.counted_from ?? ''} onBlur={(e) => e.target.value !== (settings.counted_from ?? '') && tryTo(() => write('/api/costs/settings', { method: 'PUT', body: { counted_from: e.target.value } }, CHANGES.costs), 'Saved')} /></Field>
          </div></Panel>}
        </div>
      </div>
      {open?.supply && <Supply item={items.find((i) => i.id === open.supply.id) ?? open.supply} purchases={purchases.filter((p) => p.item_id === open.supply.id)} onClose={() => setOpen(null)} />}
      {open?.bill && <Bill o={open.bill} item={nameOf(open.bill.item_id)} items={items} overheads={overheads} onClose={() => setOpen(null)} />}
      {open?.kit && <Kit e={open.kit} item={nameOf(open.kit.item_id)} items={items} onClose={() => setOpen(null)} />}
    </>
  )
}

function Supply({ item, purchases, onClose }) {
  const add = useAdd()
  const [name, setName] = useState(item.name)
  const rename = () => name.trim() && name !== item.name && tryTo(() => write(`/api/costs/items/${item.id}`, { method: 'PATCH', body: { name: name.trim() } }, CHANGES.costs), 'Saved')
  const hide = async () => { if (await tryTo(() => write(`/api/costs/items/${item.id}`, { method: 'PATCH', body: { archived: true } }, CHANGES.costs), `${item.name} is off the list`, { undo: async () => { await write(`/api/costs/items/${item.id}`, { method: 'PATCH', body: { archived: false } }); done() } })) onClose() }
  return (
    <Sheet title={item.name} tone="harvest" art={<Icon name={itemIcon(item.category)} size={30} />} sub={item.unit_cost == null ? 'No price yet' : `${unitMoney(item.unit_cost)} ${item.unit === 'each' ? 'each' : `per ${item.unit}`}`} onClose={onClose}
      foot={<Btn kind="tone" icon="plus" onClick={() => { onClose(); add('buy', { kind: 'supply', item_id: item.id }) }}>Bought more</Btn>}>
      <div className="group"><h3><Icon name="history" />Bought</h3>{purchases.length ? <ul className="rows panel">{purchases.map((p) => <Purchase key={p.id} p={p} unit={item.unit} />)}</ul> : <p className="muted">Nothing yet.</p>}</div>
      <form className="row" onSubmit={(e) => { e.preventDefault(); rename() }}><input type="text" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /><Btn disabled={!name.trim() || name === item.name} onClick={rename}>Rename</Btn></form>
      <div><Btn icon="x" onClick={hide}>I do not use this any more</Btn></div>
    </Sheet>
  )
}
function Purchase({ p, unit }) {
  const [edit, setEdit] = useState(false)
  const [f, setF] = useState({ purchased_on: day10(p.purchased_on), pack_size: Number(p.pack_size), price_paid: Number(p.price_paid), supplier: p.supplier ?? '' })
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = async () => { if (await tryTo(() => write(`/api/costs/purchases/${p.id}`, { method: 'PATCH', body: { ...f, pack_size: Number(f.pack_size), price_paid: Number(f.price_paid) } }, CHANGES.costs), 'Saved')) setEdit(false) }
  const remove = async () => { if (await ask({ title: 'Delete this purchase?', yes: 'Delete', danger: true })) tryTo(() => write(`/api/costs/purchases/${p.id}`, { method: 'DELETE' }, CHANGES.costs), 'Deleted') }
  if (!edit) return <li><button type="button" className="rowhit" onClick={() => setEdit(true)}><span className="grow"><b>{fmtShort(p.purchased_on)}</b><small>{num(p.pack_size, 1)}{unit === 'each' ? '' : ` ${unit}`}{p.supplier ? ` from ${p.supplier}` : ''}</small></span><span className="mono">{money(p.price_paid)}</span><Icon name="edit" /></button></li>
  return <li><div className="grow"><Form onSave={save}><div className="two"><Field label="How much" suffix={unit === 'each' ? '' : unit}><input type="number" step="any" min="0" value={f.pack_size} onChange={set('pack_size')} /></Field><Field label={`Paid (${moneySign()})`}><input type="number" step="any" min="0" value={f.price_paid} onChange={set('price_paid')} /></Field><Field label="From"><input type="text" value={f.supplier} onChange={set('supplier')} /></Field><Field label="Day"><input type="date" max={isoToday()} value={f.purchased_on} onChange={set('purchased_on')} /></Field></div>
    <div className="row"><Btn className="small" kind="primary" icon="check" onClick={save}>Save</Btn><Btn className="small" onClick={() => setEdit(false)}>Cancel</Btn><span className="grow" /><Btn className="small" kind="danger" icon="trash" onClick={remove}>Delete</Btn></div><button type="submit" hidden /></Form></div></li>
}

const BILLS = [['electricity', 'Electricity', 'bolt'], ['water', 'Water', 'drop'], ['rent', 'Rent', 'house'], ['labour', 'Labour', 'person'], ['delivery', 'Deliveries', 'deliver'], ['other', 'Other', 'tag']]
/** A bill: pick what it is, type the amount. A new price ends the old one the day before, so past weeks keep what they really cost. */
function Bill({ o, item, items, overheads, onClose }) {
  const fresh = !o.id
  const today = isoToday()
  const [f, setF] = useState({ category: item?.category ?? 'electricity', name: item?.name ?? '', basis: o.basis ?? 'amount', amount: o.amount == null ? '' : Number(o.amount), frequency: o.frequency ?? 'monthly', watts: o.watts == null ? '' : Number(o.watts), hours: o.hours_per_day == null ? '' : Number(o.hours_per_day), kwh: o.price_per_kwh == null ? '' : Number(o.price_per_kwh), valid_from: day10(o.valid_from) || today, valid_to: day10(o.valid_to) })
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const est = f.basis === 'estimate'
  const name = f.name.trim() || BILLS.find(([k]) => k === f.category)?.[1] || 'Other'
  const body = { basis: f.basis, amount: est ? null : numOrNull(f.amount), frequency: est ? null : f.frequency, watts: est ? numOrNull(f.watts) : null, hours_per_day: est ? numOrNull(f.hours) : null, price_per_kwh: est ? numOrNull(f.kwh) : null }
  const ready = est ? Number(f.watts) > 0 && Number(f.hours) > 0 && f.kwh !== '' : f.amount !== ''
  const priceMoved = !fresh && Object.keys(body).some((k) => String(body[k] ?? '') !== String(o[k] == null ? '' : typeof body[k] === 'number' ? Number(o[k]) : o[k]))
  const save = () => run(async () => {
    const itemId = fresh ? await itemFor(items, { name, kind: 'overhead', unit: 'each', category: f.category }) : o.item_id
    if (!fresh && (name !== item.name || f.category !== item.category)) await write(`/api/costs/items/${itemId}`, { method: 'PATCH', body: { name, category: f.category } })
    const old = fresh ? overheads.find((x) => x.item_id === itemId && (!x.valid_to || day10(x.valid_to) >= f.valid_from)) : null
    const moved = priceMoved && f.valid_from === day10(o.valid_from) && day10(o.valid_from) < today
    if (old && day10(old.valid_from) >= f.valid_from) await write(`/api/costs/overheads/${old.id}`, { method: 'PATCH', body })
    else if (fresh || moved) {
      const prev = old ?? (moved ? o : null), from = moved ? today : f.valid_from
      if (prev) await write(`/api/costs/overheads/${prev.id}`, { method: 'PATCH', body: { valid_to: addDays(from, -1) } })
      await write('/api/costs/overheads', { body: { item_id: itemId, ...body, valid_from: from, valid_to: f.valid_to || null } })
    } else await write(`/api/costs/overheads/${o.id}`, { method: 'PATCH', body: { ...body, valid_from: f.valid_from, valid_to: f.valid_to || null } })
    done(); toast('Saved'); onClose()
  })
  const remove = async () => { if (await ask({ title: `Delete ${item.name}?`, text: 'Past weeks lose this cost too. If you only stopped paying it, give it a last day instead.', yes: 'Delete', danger: true }) && await tryTo(() => write(`/api/costs/overheads/${o.id}`, { method: 'DELETE' }, CHANGES.costs), 'Deleted')) onClose() }
  return (
    <Sheet title={fresh ? 'New running cost' : item?.name} tone="harvest" onClose={onClose} foot={<Btn kind="tone" icon="check" busy={busy} disabled={!ready} onClick={save}>Save</Btn>}>
      <Form onSave={save}>
        <Chips label="What" value={f.category} onChange={set('category')} options={BILLS} />
        <Seg label="Worked out from" value={f.basis} onChange={set('basis')} options={[['amount', 'A bill'], ['estimate', 'Power used']]} />
        {est ? <div className="three"><Field label="Power" suffix="W"><input type="number" step="any" min="0" value={f.watts} onChange={set('watts')} /></Field><Field label="Hours a day"><input type="number" step="any" min="0" max="24" value={f.hours} onChange={set('hours')} /></Field><Field label={`Price per kWh (${moneySign()})`}><input type="number" step="any" min="0" value={f.kwh} onChange={set('kwh')} /></Field></div>
          : <div className="two"><Field label={`Amount (${moneySign()})`}><input type="number" inputMode="decimal" step="any" min="0" value={f.amount} onChange={set('amount')} autoFocus={fresh} /></Field><Field label="How often"><select value={f.frequency} onChange={set('frequency')}>{FREQ.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field></div>}
        {ready && <p className="muted">{money(perDay({ ...body }))} a day.{priceMoved ? ' The new price counts from today; earlier days keep the old one.' : ''}</p>}
        <More label="Name, dates"><Field label="Name"><input type="text" value={f.name} placeholder={name} onChange={set('name')} maxLength={120} /></Field><div className="two"><Field label="From"><input type="date" value={f.valid_from} onChange={set('valid_from')} required /></Field><Field label="Last day, if it has ended"><input type="date" value={f.valid_to} onChange={set('valid_to')} /></Field></div></More>
        <Err msg={err} />{!fresh && <div><Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn></div>}<button type="submit" hidden />
      </Form>
    </Sheet>
  )
}

const KIT = [['tray', 'Trays', 'trays'], ['light', 'Lights', 'light'], ['shelving', 'Shelves', 'shelf'], ['tool', 'Tools', 'tool'], ['other', 'Other', 'tag']]
function Kit({ e, item, items, onClose }) {
  const fresh = !e.id
  const [f, setF] = useState({ category: item?.category ?? 'tray', name: item?.name ?? '', quantity: e.quantity ?? 1, price_each: e.price_each == null ? '' : Number(e.price_each), resale_each: Number(e.resale_each) || '', method: e.method ?? 'per_use', life_years: e.life_years == null ? '' : Number(e.life_years), life_uses: e.life_uses ?? '', purchased_on: day10(e.purchased_on) || isoToday(), retired_on: day10(e.retired_on) })
  const [run, busy, err] = useSave()
  const set = (k) => (x) => setF({ ...f, [k]: x?.target ? x.target.value : x })
  const kind = (category) => setF({ ...f, category, ...(fresh ? { method: category === 'tray' ? 'per_use' : 'straight_line' } : {}) })
  const name = f.name.trim() || KIT.find(([k]) => k === f.category)?.[1] || 'Other'
  const ready = f.price_each !== '' && (f.method === 'expense_now' || (f.method === 'per_use' ? Number(f.life_uses) > 0 : Number(f.life_years) > 0))
  const save = () => run(async () => {
    const itemId = fresh ? await itemFor(items, { name, kind: 'equipment', unit: 'each', category: f.category }) : e.item_id
    if (!fresh && (name !== item.name || f.category !== item.category)) await write(`/api/costs/items/${itemId}`, { method: 'PATCH', body: { name, category: f.category } })
    const body = { quantity: Number(f.quantity) || 1, price_each: Number(f.price_each), resale_each: Number(f.resale_each) || 0, method: f.method, life_years: f.method === 'straight_line' ? Number(f.life_years) : null, life_uses: f.method === 'per_use' ? Number(f.life_uses) : null, purchased_on: f.purchased_on, retired_on: f.retired_on || null }
    await write(fresh ? '/api/costs/equipment' : `/api/costs/equipment/${e.id}`, { method: fresh ? 'POST' : 'PATCH', body: fresh ? { item_id: itemId, ...body } : body }, CHANGES.costs)
    toast('Saved'); onClose()
  })
  const remove = async () => { if (await ask({ title: `Delete ${item.name}?`, text: 'Past weeks lose this cost too. If it only wore out, give it a last day instead.', yes: 'Delete', danger: true }) && await tryTo(() => write(`/api/costs/equipment/${e.id}`, { method: 'DELETE' }, CHANGES.costs), 'Deleted')) onClose() }
  return (
    <Sheet title={fresh ? 'New equipment' : item?.name} tone="harvest" onClose={onClose} foot={<Btn kind="tone" icon="check" busy={busy} disabled={!ready} onClick={save}>Save</Btn>}>
      <Form onSave={save}>
        <Chips label="What" value={f.category} onChange={kind} options={KIT} />
        <div className="two"><div className="field"><span>How many</span><Stepper value={f.quantity} min={1} label="how many" onChange={set('quantity')} /></div><Field label={`Price each (${moneySign()})`}><input type="number" inputMode="decimal" step="any" min="0" value={f.price_each} onChange={set('price_each')} autoFocus={fresh} /></Field></div>
        <Seg label="Counted" value={f.method} onChange={set('method')} options={[['per_use', 'Per tray'], ['straight_line', 'Over years'], ['expense_now', 'All at once']]} />
        {f.method === 'per_use' && <Field label="One lasts about" suffix="trays"><input type="number" step="1" min="1" value={f.life_uses} onChange={set('life_uses')} /></Field>}
        {f.method === 'straight_line' && <Field label="Lasts about" suffix="years"><input type="number" step="any" min="0" value={f.life_years} onChange={set('life_years')} /></Field>}
        <More label="Name, dates, resale value"><div className="two"><Field label="Name"><input type="text" value={f.name} placeholder={name} onChange={set('name')} maxLength={120} /></Field><Field label={`Worth at the end, each (${moneySign()})`}><input type="number" step="any" min="0" value={f.resale_each} onChange={set('resale_each')} /></Field><Field label="Bought on"><input type="date" max={isoToday()} value={f.purchased_on} onChange={set('purchased_on')} required /></Field><Field label="Last day used, if finished"><input type="date" value={f.retired_on} onChange={set('retired_on')} /></Field></div></More>
        <Err msg={err} />{!fresh && <div><Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn></div>}<button type="submit" hidden />
      </Form>
    </Sheet>
  )
}
