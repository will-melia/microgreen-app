import { useState } from 'react'
import { orderWords, pay, useOwed } from './actions.jsx'
import Icon from './art/icons.jsx'
import { ProductArt, shortName } from './art/art.jsx'
import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Chips, Err, Field, Form, More, Sheet, ask, toast, tryTo, useSave } from './kit.jsx'
import { DAY_LONG, NONE, dayName, fmtShort, groupBy, isoToday, money, money0, numOrNull, plural, priceText } from './lib.js'
import { useAdd } from './nav.jsx'
import OrderForm, { isCurrent } from './OrderForm.jsx'
import { OrderPanel, State } from './Orders.jsx'
import { PickPaid } from './Paid.jsx'
import { BreakList } from './Breaks.jsx'
import ShopVisit from './ShopVisit.jsx'
import { PIPELINE, STAGES, TYPES, about, isCustomer, makeCustomer, moveTo, notesToEdit, notesToSave, readNotes, stageName, stopBuying } from './stages.js'

const TERMS = [['invoice', 'Invoice'], ['cash', 'Cash'], ['prepaid', 'Pays first'], ['sale_and_return', 'Sale or return']]

/** Everything about one person. Someone who buys gets the customer panel, anyone else the prospect one, and it changes over when they do. */
export default function Person({ c, onClose }) {
  return isCustomer(c) ? <CustomerPanel c={c} onClose={onClose} /> : <ProspectPanel c={c} onClose={onClose} />
}

export function NewPerson({ prospect, onClose, onOpen }) {
  const people = useResource(keys.customers).data?.items ?? NONE
  const [f, setF] = useState({ name: '', customer_type: 'restaurant', phone: '', email: '', address_line1: '', town: '', postcode: '', ...(prospect ? { stage: 'researched', notes: '' } : {}) })
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const same = people.find((c) => c.name.toLowerCase() === f.name.trim().toLowerCase())
  const save = () => run(async () => { const r = await write('/api/customers', { body: f }); await invalidate('/api/customers'); toast(`${f.name.trim()} added`); onOpen(r.id, f.stage) })
  return (
    <Sheet title={prospect ? 'New prospect' : 'New customer'} tone="deliver" onClose={onClose} foot={<Btn kind="primary" icon="check" busy={busy} disabled={!f.name.trim() || !!same} onClick={save}>Add</Btn>}>
      <Form onSave={() => !same && f.name.trim() && save()}>
        <Field label="Name"><input type="text" value={f.name} onChange={set('name')} required autoFocus maxLength={120} /></Field>
        {same && <p className="say warn"><Icon name="alert" />They are already here, under {stageName(same)}.<button type="button" onClick={() => onOpen(same.id, same.stage)}>Open</button></p>}
        {prospect && <Chips label="Stage" value={f.stage} onChange={set('stage')} options={PIPELINE} />}
        <Chips label="Type" value={f.customer_type} onChange={set('customer_type')} options={TYPES} />
        <div className="two"><Field label="Phone"><input type="tel" value={f.phone} onChange={set('phone')} /></Field><Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field></div>
        {prospect && <Field label="Notes"><textarea value={f.notes} onChange={set('notes')} maxLength={2000} /></Field>}
        <Field label="Address"><input type="text" value={f.address_line1} onChange={set('address_line1')} /></Field>
        <div className="two"><Field label="Town"><input type="text" value={f.town} onChange={set('town')} /></Field><Field label="Postcode"><input type="text" value={f.postcode} onChange={set('postcode')} /></Field></div>
        <Err msg={err} /><button type="submit" hidden />
      </Form>
    </Sheet>
  )
}

/** Call, email, map: only the ones there is something for. */
function Reach({ c }) {
  const where = [c.address_line1, c.town, c.postcode].filter(Boolean).join(', ')
  if (!c.phone && !c.email && !where) return null
  return (
    <div className="contact">
      {c.phone && <a className="btn" href={`tel:${c.phone}`}><Icon name="phone" /><span>Call</span></a>}
      {c.email && <a className="btn" href={`mailto:${c.email}`}><Icon name="mail" /><span>Email</span></a>}
      {/* a town alone would open the map on the town, so the name goes with it */}
      {where && <a className="btn" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address_line1 ? where : `${c.name}, ${where}`)}`} target="_blank" rel="noreferrer"><Icon name="pin" /><span>Map</span></a>}
    </div>
  )
}

/** Their notes, easy to read, and one tap to change. */
function Notes({ c }) {
  const [text, setText] = useState(null)
  const [run, busy, err] = useSave()
  const at = ['Next', 'Due', undefined, 'Type', 'Sold as', 'Website']                             // what to do first, the small print last
  const notes = readNotes(c.notes).sort((a, b) => at.indexOf(a.key) - at.indexOf(b.key))
  const was = notesToEdit(c.notes)
  const save = () => run(async () => {
    if (text.trim() !== was) { await write(`/api/customers/${c.id}`, { method: 'PATCH', body: { notes: notesToSave(text, c.notes) } }, ['/api/customers']); toast('Notes saved') }
    setText(null)
  })
  return (
    <div className="group">
      <h3><Icon name="note" />Notes{text == null && <button type="button" className="textlink" onClick={() => setText(was)}>{notes.length ? 'Change' : 'Add a note'}</button>}</h3>
      {text == null ? notes.length > 0 && (
        <ul className="panel notes">{notes.map((n, i) => (
          <li key={i} className={n.key ? `fact-row${n.key === 'Next' ? ' next' : ''}` : ''}>{n.key && <small>{n.key}</small>}{n.href ? <a href={n.href} target="_blank" rel="noreferrer">{n.text}</a> : <span>{n.key === 'Due' ? fmtShort(n.text) : n.text}</span>}</li>
        ))}</ul>
      ) : <>
        <textarea aria-label={`Notes about ${c.name}`} value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(12, Math.max(4, text.split('\n').length + 2))} maxLength={1900} autoFocus />
        <Err msg={err} />
        <div className="row"><Btn kind="primary" icon="check" busy={busy} onClick={save}>Save notes</Btn><Btn onClick={() => setText(null)}>Cancel</Btn></div>
      </>}
    </div>
  )
}

const OrderRow = ({ o, onOpen }) => <li><button type="button" className="rowhit" onClick={() => onOpen(o.id)}><span className="grow"><b>{dayName(o.delivery_date)}</b><small>{orderWords(o)}</small></span><State o={o} /><span className="mono">{o.shop_stock ? '' : money(o.total)}</span></button></li>
const useOrders = (id) => (useResource(keys.orders).data?.orders ?? NONE).filter((o) => o.customer_id === id)
const useTotals = (id) => (useResource(keys.customerSummary).data?.customers ?? NONE).find((s) => s.customer_id === id)
// done already, so it is history even when it was today
const happened = (o, today) => o.delivery_date < today || (o.delivery_date === today && (o.status === 'delivered' || o.shop_stock))
const pastOf = (orders) => { const today = isoToday(); return orders.filter((o) => happened(o, today) && !(o.status === 'cancelled' && o.held_status)).sort((a, b) => b.delivery_date.localeCompare(a.delivery_date)).slice(0, 8) }
const comingOf = (orders) => { const today = isoToday(); return orders.filter((o) => o.delivery_date >= today && !happened(o, today) && o.status !== 'cancelled').sort((a, b) => a.delivery_date.localeCompare(b.delivery_date)).slice(0, 4) }
const Totals = ({ sum, owed }) => (sum?.orders > 0 ? <p className="muted">{plural(sum.orders, 'order')}, {money0(sum.total_sold)} in all{owed ? `, ${money(owed.owed)} owed` : ''}.</p> : null)

// ---- someone you are trying to win ---------------------------------------------------------------------------------
function ProspectPanel({ c, onClose }) {
  const add = useAdd()
  const orders = useOrders(c.id)
  const sum = useTotals(c.id)
  const owed = useOwed().find((o) => o.customer_id === c.id)
  const [open, setOpen] = useState(null)
  const [pick, setPick] = useState(null)
  const coming = comingOf(orders), past = pastOf(orders)
  return (
    <Sheet tone="deliver" title={c.name} sub={[c.contact_name, about(c)].filter(Boolean).join(' · ')} onClose={onClose}
      foot={<>{owed && <Btn className="tone-money" kind="tone" icon="paid" onClick={() => pay(owed)}>{owed.rows.length > 1 ? 'All paid' : 'Paid'} {money(owed.owed)}</Btn>}{owed && <Btn onClick={() => setPick(owed)}>{owed.rows.length > 1 ? 'Choose' : 'Part'}</Btn>}<Btn kind="primary" icon="check" onClick={() => makeCustomer(c)}>They are a customer now</Btn></>}>
      <div className="group"><h3><Icon name="person" />Where you are with them</h3><Chips label="Stage" value={c.stage} onChange={(s) => s !== c.stage && moveTo(c, s)} options={STAGES} /></div>
      <Reach c={c} />
      <Notes c={c} />
      {coming.length > 0 && <div className="group"><h3><Icon name="calendar" />Coming</h3><ul className="rows panel">{coming.map((o) => <OrderRow key={o.id} o={o} onOpen={setOpen} />)}</ul></div>}
      {past.length > 0 && <div className="group"><h3><Icon name="history" />What they bought<button type="button" className="textlink" onClick={() => { onClose(); add('order', { customer_id: c.id }) }}>New order</button></h3><Totals sum={sum} owed={owed} /><ul className="rows panel">{past.map((o) => <OrderRow key={o.id} o={o} onOpen={setOpen} />)}</ul></div>}
      <More label="Name, address, phone"><Details c={c} onClose={onClose} hasOrders={orders.length > 0} /></More>
      {open && <OrderPanel id={open} onClose={() => setOpen(null)} />}
      {pick && <PickPaid o={pick} onClose={() => setPick(null)} />}
    </Sheet>
  )
}

// ---- someone who buys from you -------------------------------------------------------------------------------------
function CustomerPanel({ c, onClose }) {
  const add = useAdd()
  const orders = useOrders(c.id)
  const products = useResource(keys.products).data?.items ?? NONE
  const rota = (useResource(keys.rota).data?.items ?? NONE).filter((r) => r.customer_id === c.id && isCurrent(r))
  const sum = useTotals(c.id)
  const owed = useOwed().find((o) => o.customer_id === c.id)
  const [tab, setTab] = useState('now')
  const [open, setOpen] = useState(null)
  const [edit, setEdit] = useState(null)
  const [pick, setPick] = useState(null)
  const [visit, setVisit] = useState(false)
  const shop = c.terms === 'sale_and_return' || orders.some((o) => o.shop_stock)
  const coming = comingOf(orders), past = pastOf(orders)
  const standing = [...groupBy(rota, (r) => `${r.weekday}|${r.cycle}`).values()].sort((a, b) => a[0].weekday - b[0].weekday)
  const pause = () => tryTo(async () => {
    const r = await write(`/api/customers/${c.id}/pause`, { body: { paused: c.active } }, CHANGES.standing)
    toast(c.active ? `${c.name} is paused${r.taken_off ? `, ${plural(r.taken_off, 'coming order')} taken off` : ''}` : `${c.name} is back on${r.put_back ? `, ${plural(r.put_back, 'order')} put back` : ''}`,
      { undo: async () => { await write(`/api/customers/${c.id}/pause`, { body: { paused: !c.active } }); invalidate(...CHANGES.standing) } })
  })
  return (
    <Sheet tone="deliver" title={c.name} sub={[c.active ? null : 'Paused', c.contact_name].filter(Boolean).join(' · ') || about(c)} onClose={onClose}
      foot={<>{owed && <Btn className="tone-money" kind="tone" icon="paid" onClick={() => pay(owed)}>{owed.rows.length > 1 ? 'All paid' : 'Paid'} {money(owed.owed)}</Btn>}{owed && <Btn onClick={() => setPick(owed)}>{owed.rows.length > 1 ? 'Choose' : 'Part'}</Btn>}<Btn kind="primary" icon="plus" onClick={() => { onClose(); add('order', { customer_id: c.id }) }}>New order</Btn></>}>
      <Reach c={c} />
      <div className="two contact-2"><Btn icon={c.active ? 'pause' : 'play'} onClick={pause}>{c.active ? 'Pause' : 'Resume'}</Btn><Btn icon="x" onClick={() => stopBuying(c, orders)}>Stopped buying</Btn></div>
      {shop && <Btn kind="tone" icon="box" onClick={() => setVisit(true)}>Shop visit: count and restock</Btn>}
      <Chips label="Show" value={tab} onChange={setTab} options={[['now', 'Orders', 'orders'], ['prices', 'Prices', 'tag'], ['details', 'Details', 'edit']]} />
      {tab === 'now' && <>
        <Totals sum={sum} owed={owed} />
        <div className="group"><h3><Icon name="repeat" />Standing order<button type="button" className="textlink" onClick={() => setEdit({ customer_id: c.id, repeat: 'every' })}>Add a day</button></h3>
          {standing.length ? standing.map((ls) => (
            <button key={ls[0].id} type="button" className="card stand-card" onClick={() => setEdit({ customer_id: c.id, was: { weekday: ls[0].weekday, cycle: ls[0].cycle } })}>
              <span className="row"><b className="grow">{ls[0].cycle === 'every' ? `Every ${DAY_LONG[ls[0].weekday]}` : `Every other ${DAY_LONG[ls[0].weekday]}`}{ls.every((l) => l.valid_from > isoToday()) && <small> from {fmtShort(ls.map((l) => l.valid_from).sort()[0])}</small>}</b><Icon name="edit" /></span>
              <span className="olines">{ls.map((l) => { const p = products.find((x) => x.id === l.product_id); return <span key={l.id} title={p?.name}><ProductArt crops={p?.crops} size={34} /><i>{l.qty}</i><small>{shortName(p?.name)}</small></span> })}</span>
            </button>
          )) : <p className="muted">None. They order when they like.</p>}
        </div>
        <div className="group"><h3><Icon name="calendar" />Away</h3><BreakList customer={c} /></div>
        {coming.length > 0 && <div className="group"><h3><Icon name="calendar" />Coming</h3><ul className="rows panel">{coming.map((o) => <OrderRow key={o.id} o={o} onOpen={setOpen} />)}</ul></div>}
        {past.length > 0 && <div className="group"><h3><Icon name="history" />Before</h3><ul className="rows panel">{past.map((o) => <OrderRow key={o.id} o={o} onOpen={setOpen} />)}</ul></div>}
      </>}
      {tab === 'prices' && <Prices c={c} products={products} />}
      {tab === 'details' && <><Notes c={c} /><Details c={c} onClose={onClose} hasOrders={orders.length > 0} /></>}
      {open && <OrderPanel id={open} onClose={() => setOpen(null)} />}
      {edit && <OrderForm {...edit} onClose={() => setEdit(null)} />}
      {pick && <PickPaid o={pick} onClose={() => setPick(null)} />}
      {visit && <ShopVisit c={c} onClose={() => setVisit(false)} />}
    </Sheet>
  )
}

/** Their own price wins over the normal one. Empty = the normal price. */
function Prices({ c, products }) {
  const mine = Object.fromEntries(products.map((p) => [p.id, priceText(p.customer_prices.find((x) => x.customer_id === c.id)?.unit_price)]))
  const [f, setF] = useState(mine)
  const [run, busy, err] = useSave()
  const changed = products.filter((p) => String(f[p.id] ?? '') !== String(mine[p.id]))
  const save = () => run(async () => {
    for (const p of changed) {
      const rest = p.customer_prices.filter((x) => x.customer_id !== c.id).map((x) => ({ customer_id: x.customer_id, unit_price: x.unit_price }))
      await write(`/api/products/${p.id}`, { method: 'PATCH', body: { customer_prices: f[p.id] === '' ? rest : [...rest, { customer_id: c.id, unit_price: Number(f[p.id]) }] } })
    }
    invalidate(...CHANGES.products); toast('Prices saved')
  })
  return (
    <Form onSave={save}>
      <p className="muted">Type a price only where {c.name} pays something different.</p>
      <ul className="rows panel">{products.filter((p) => p.active).map((p) => (
        <li key={p.id}><ProductArt crops={p.crops} size={40} /><span className="grow"><b>{shortName(p.name)}</b><small>Normally {money(p.default_price)}</small></span>
          <input type="number" inputMode="decimal" step="any" min="0" aria-label={`Price of ${p.name} for ${c.name}`} placeholder={p.default_price == null ? 'Price' : priceText(p.default_price)} value={f[p.id] ?? ''} onChange={(e) => setF({ ...f, [p.id]: e.target.value })} style={{ width: 96 }} className="r" /></li>
      ))}</ul>
      <Err msg={err} />
      <Btn kind="primary" icon="check" busy={busy} disabled={!changed.length} onClick={save}>Save prices</Btn><button type="submit" hidden />
    </Form>
  )
}

function Details({ c, onClose, hasOrders }) {
  const blank = (k) => c[k] ?? ''
  const [f, setF] = useState({ name: c.name, customer_type: c.customer_type, terms: c.terms, payment_days: blank('payment_days'), contact_name: blank('contact_name'), phone: blank('phone'), email: blank('email'), address_line1: blank('address_line1'), town: blank('town'), postcode: blank('postcode'), delivery_notes: blank('delivery_notes') })
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const save = () => run(async () => { await write(`/api/customers/${c.id}`, { method: 'PATCH', body: { ...f, payment_days: numOrNull(f.payment_days) } }, CHANGES.standing); toast('Saved') })
  const remove = async () => {
    if (!(await ask({ title: `Delete ${c.name}?`, text: 'They have no orders, so nothing else is lost.', yes: 'Delete', danger: true }))) return
    if (await tryTo(() => write(`/api/customers/${c.id}`, { method: 'DELETE' }, CHANGES.standing), 'Deleted')) onClose()
  }
  return (
    <Form onSave={save}>
      <Field label="Name"><input type="text" value={f.name} onChange={set('name')} required /></Field>
      <Chips label="Type" value={f.customer_type} onChange={set('customer_type')} options={TYPES} />
      <div className="two"><Field label="Contact"><input type="text" value={f.contact_name} onChange={set('contact_name')} /></Field><Field label="Phone"><input type="tel" value={f.phone} onChange={set('phone')} /></Field></div>
      <Field label="Email"><input type="email" value={f.email} onChange={set('email')} /></Field>
      <Field label="Address"><input type="text" value={f.address_line1} onChange={set('address_line1')} /></Field>
      <div className="two"><Field label="Town"><input type="text" value={f.town} onChange={set('town')} /></Field><Field label="Postcode"><input type="text" value={f.postcode} onChange={set('postcode')} /></Field></div>
      <Field label="For the driver: gate code, where to leave it"><textarea value={f.delivery_notes} onChange={set('delivery_notes')} /></Field>
      <div className="group"><h3><Icon name="paid" />How they pay</h3><Chips label="How they pay" value={f.terms} onChange={set('terms')} options={TERMS} /></div>
      <Field label="Days to pay" suffix="days" hint={f.payment_days === '' ? 'Empty: due on the day it is delivered.' : null}><input type="number" min="0" step="1" value={f.payment_days} onChange={set('payment_days')} /></Field>
      <Err msg={err} />
      <div className="row"><Btn kind="primary" icon="check" busy={busy} onClick={save}>Save details</Btn>{!hasOrders && <Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn>}</div><button type="submit" hidden />
    </Form>
  )
}
