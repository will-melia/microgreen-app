import { useState } from 'react'
import { Link } from 'react-router-dom'
import { HOW, deliver, items, orderWords, pay, useSoldProducts } from './actions.jsx'
import Icon from './art/icons.jsx'
import { ProductArt, shortName } from './art/art.jsx'
import { CHANGES, forecastActivity, invalidate, keys, load, useResource, write } from './data.jsx'
import { Btn, Empty, Err, Field, Head, More, Seg, Sheet, Stepper, Switch, Tag, Tiles, Wait, ask, toast, tryTo, useSave, useSome } from './kit.jsx'
import { NONE, addDays, fmt, fmtDay, fmtShort, isoDow, isoToday, mondayOf, money, moneySign, num, plural, sum, priceText, gone, toLeave } from './lib.js'
import { Tabs, useAdd } from './nav.jsx'
import MoveDay, { toDeliver } from './MoveDay.jsx'
import MoveOrder, { canMove } from './MoveOrder.jsx'
import OneOffs, { oneOffGap, oneOffLines, oneOffTotal } from './OneOff.jsx'
import OrderForm, { priceOf } from './OrderForm.jsx'
import Handover from './Handover.jsx'
import ShopVisit from './ShopVisit.jsx'
import { BreakBanner } from './Breaks.jsx'
import { WeekOutlook, PredictedCard, PredictedRow, PredictedSheet, predictedUnits, usePredicted } from './Predicted.jsx'
import './Orders.css'

const useArt = () => { const product = useSoldProducts(); return (l) => product(l.product_id)?.crops ?? (l.crop_id ? [{ crop_id: l.crop_id }] : []) }
/** A draft whose day has gone was never billed: stock left with a shop, kept for reference. The money is on the shop's own orders. */
const isUnbilled = (o) => o.status === 'draft' && !o.is_estimate && o.delivery_date < isoToday() && (!o.shop_stock || /^Historic shop stock record/.test(o.notes ?? ''))
/** Real orders are made this many days ahead (DAYS_AHEAD in server/rota.js); further on, the week shows what the standing orders say. */
const MADE_AHEAD = 28
/** On a day you are closed or they are away, and nobody has said it is still going. */
export const needsDecision = (o) => o.in_break && o.break_choice !== 'keep' && o.status === 'confirmed' && !o.invoice_ref
const isPaid = (o) => o.status !== 'cancelled' && o.status !== 'draft' && o.total > 0 && o.balance_owed < 0.005
/** Where an order has got to, in a word. Nothing to say about an ordinary one still to come. */
export function State({ o }) {
  if (o.missed_at) return <Tag tone="bad" icon="alert">Missed</Tag>
  if (o.status === 'cancelled') return <Tag>Cancelled</Tag>
  if (isUnbilled(o)) return <Tag icon="note" title="Stock left with a shop, kept for reference">Not billed</Tag>
  if (o.shop_stock) return <Tag tone={o.shop_left ? 'blue' : undefined} icon="box" title="Sale or return: nothing is owed until it sells">{o.lines?.some((l) => l.shop_sold != null) ? 'Counted' : o.shop_left ? 'Left at shop' : 'Shop drop'}</Tag>
  if (o.status === 'draft' && !o.is_estimate) return <Tag tone="warn" icon="tag">No price</Tag>
  return <>{needsDecision(o) && <Tag tone="warn" icon="calendar" title="Inside time off: keep it or cancel it">Time off: check</Tag>}{o.is_estimate && <Tag tone="warn" icon="note" title="Quantities nobody has confirmed">Estimate</Tag>}{o.status === 'delivered' && <Tag tone="blue" icon="check">{o.shop_bill_for ? 'Sold at shop' : 'Delivered'}</Tag>}
    {o.date_verified === false && <Tag title="Only the date it was booked in the accounts is known">Date from accounts</Tag>}{isPaid(o) && <Tag tone="plum" icon="paid">Paid</Tag>}</>
}

// The week at a glance: a column per day, a card per order. Standing orders are already there; tap a card to change or finish it.
// Weeks further ahead than real orders are made show what the standing orders say (dashed cards): tap one to change just that day.
export default function Orders() {
  const res = useResource(keys.orders)
  const orders = res.data?.orders ?? NONE
  const today = isoToday()
  const [start, setStart] = useState(mondayOf(today))
  const [open, setOpen] = useState(null)
  const [plan, setPlan] = useState(null)
  const [edit, setEdit] = useState(null)
  const [move, setMove] = useState(null)                           // the delivery day being moved
  const add = useAdd()
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(start, i))
  const far = days[6] > addDays(today, MADE_AHEAD - 1)
  const pres = useResource(far ? `/api/orders/planned?from=${days[0]}&to=${days[6]}` : null)       // a key per week: the cards always belong to the week shown
  const planned = far ? (pres.data?.planned ?? NONE).filter((p) => p.delivery_date >= days[0] && p.delivery_date <= days[6]) : NONE
  const week = orders.filter((o) => o.delivery_date >= days[0] && o.delivery_date <= days[6] && (o.status !== 'cancelled' || o.missed_at) && !isUnbilled(o))
  const diff = Math.round((Date.parse(start) - Date.parse(mondayOf(today))) / 604800000)
  const predicted = usePredicted()
  const expected = predicted.cards.filter((c) => c.delivery_date >= days[0] && c.delivery_date <= days[6])
  const [guess, setGuess] = useState(null)                          // the predicted delivery being looked at
  const guessed = expected.find((c) => c.key === guess) ?? predicted.cards.find((c) => c.key === guess)
  const n = week.length + planned.length
  return (
    <>
      <Head title="Orders"><Tabs of="/orders" /><Btn icon="plus" kind="primary" onClick={() => add('order')}>New order</Btn></Head>
      <div className="weekbar">
        <button type="button" className="icon-btn" onClick={() => setStart(addDays(start, -7))}><Icon name="left" label="Week before" /></button>
        <b>{diff === 0 ? 'This week' : diff === 1 ? 'Next week' : diff === -1 ? 'Last week' : `${fmtShort(days[0])} to ${fmtShort(days[6])}`}</b>
        <button type="button" className="icon-btn" onClick={() => setStart(addDays(start, 7))}><Icon name="right" label="Week after" /></button>
        {diff !== 0 && <button type="button" className="textlink" onClick={() => setStart(mondayOf(today))}>This week</button>}
        {n > 0 && <span className="muted mono">{`${plural(n, 'order')} · ${money(sum(week, (o) => (o.shop_stock ? 0 : o.total)) + sum(planned, (p) => p.total))}${planned.length ? (planned.length === n ? ', from standing orders' : `, ${planned.length} from standing orders`) : ''}`}</span>}
      </div>
      <PredictionStatus forecast={predicted.forecast} />
      <WeekOutlook forecast={predicted.forecast} monday={start} />
      {expected.length > 0 && <p className="predicted-key"><Tag tone="predict">Predicted</Tag><span>{`${plural(expected.length, 'delivery', 'deliveries')} expected (${predictedUnits(expected)} units), not ordered yet.`}</span></p>}
      <BreakBanner from={days[0]} to={days[6]} what="delivering" />
      <Wait res={res} />
      {far && pres.error && <p className="say bad"><Icon name="alert" />Could not load the standing orders for this week.</p>}
      {res.data && (
        <WeekDays days={days} orders={week} planned={planned} expected={expected} onOrder={setOpen} onPlan={setPlan} onGuess={setGuess}
          tools={(d) => <>{d >= today && toDeliver(orders, d).length > 0 && <button type="button" className="icon-btn" onClick={() => setMove(d)}><Icon name="calendar" label={`Move ${fmtDay(d)}’s deliveries`} /></button>}<button type="button" className="icon-btn" onClick={() => add('order', { day: d })}><Icon name="plus" label={`Add an order for ${fmtDay(d)}`} /></button></>} />
      )}
      {open && <OrderPanel id={open} onClose={() => setOpen(null)} />}
      {guessed && <PredictedSheet card={guessed} forecast={predicted.forecast} onClose={() => setGuess(null)} />}
      {move && <MoveDay kind="deliver" day={move} onClose={() => setMove(null)} />}
      {plan && <PlannedSheet p={plan} onClose={() => setPlan(null)} onOrder={(id) => { setPlan(null); setOpen(id) }} onStanding={(cycle) => { setEdit({ customer_id: plan.customer_id, was: { weekday: isoDow(plan.delivery_date), cycle } }); setPlan(null) }} />}
      {edit && <OrderForm {...edit} onClose={() => setEdit(null)} />}
    </>
  )
}

/** Seven days side by side, a card for each delivery: orders made, standing orders still to be made, and predictions.
    `colour` = the week's tag, to mark each day with; `tools(day)` = the buttons in a day's header. */
export function WeekDays({ days, orders, planned, expected, colour, tools, onOrder, onPlan, onGuess }) {
  const today = isoToday()
  const busyDays = new Set([...orders, ...planned, ...expected].map((x) => x.delivery_date))
  return (
    <div className={`week${busyDays.size < 5 ? ' fits' : ''}`} style={{ '--days': days.map((d) => (busyDays.has(d) ? 'minmax(0, 2.6fr)' : 'minmax(0, 1fr)')).join(' ') }}>
      {days.map((d) => {
        const list = [...orders.filter((o) => o.delivery_date === d).map((o) => ({ o, name: o.customer_name })), ...planned.filter((p) => p.delivery_date === d).map((p) => ({ p, name: p.customer_name }))]
          .sort((a, b) => a.name.localeCompare(b.name))
        const maybe = expected.filter((c) => c.delivery_date === d).sort((a, b) => a.name.localeCompare(b.name))
        return (
          <section key={d} className={`day${d === today ? ' today' : ''}${list.length + maybe.length ? '' : ' none'}${d < today ? ' past' : ''}`} style={colour && { borderTop: `6px solid ${colour.bg}` }}>
            <header><b>{fmt(d, { weekday: 'short' })}</b><span>{fmt(d, { day: 'numeric', month: 'short' })}</span>{colour && <em className="wtag" style={{ background: colour.bg, color: colour.ink }}>{colour.colour}</em>}{tools(d)}</header>
            {list.map((x) => (x.o ? <OrderCard key={x.o.id} o={x.o} onOpen={() => onOrder(x.o.id)} /> : <PlannedCard key={x.p.key} p={x.p} onOpen={() => onPlan(x.p)} />))}
            {maybe.map((c) => <PredictedCard key={c.key} card={c} onOpen={() => onGuess(c.key)} />)}
          </section>
        )
      })}
    </div>
  )
}

/** A delivery the standing orders say is coming, not made into an order yet. */
function PlannedCard({ p, onOpen }) {
  const artOf = useArt()
  return (
    <button type="button" className="ocard planned" onClick={onOpen}>
      <b>{p.customer_name}</b>
      <span className="olines">{p.lines.map((l) => <span key={`${l.product_id}${l.crop_id}`} title={l.name}><ProductArt crops={artOf(l)} size={30} /><i>{num(l.qty)}</i></span>)}</span>
      <span className="ofoot">{p.missing_price ? <><span className="mono" /><Tag tone="warn" icon="tag">No price</Tag></> : <span className="mono">{money(p.total)}</span>}<Icon name="repeat" label="Standing order, not an order yet" /></span>
    </button>
  )
}

const CYCLE_WORDS = { every: 'every week', week1: 'every 2 weeks', week2: 'every 2 weeks' }

export function PlannedSheet({ p, onClose, onOrder, onStanding }) {
  const artOf = useArt()
  const [run, busy, err] = useSave()
  // make this one delivery into a real order (the rest of the standing order is not touched), then hand it back
  const make = async () => {
    const r = await write('/api/orders/generate', { body: { from: p.delivery_date, to: p.delivery_date, customer_id: p.customer_id } })
    await invalidate(...CHANGES.orders)
    const list = (await load(keys.orders)).data?.orders ?? NONE
    const o = list.find((x) => x.customer_id === p.customer_id && x.delivery_date === p.delivery_date && x.source === 'rota') ?? list.find((x) => x.id === r.orders?.[0]?.id)
    if (!o) throw new Error('That one could not be made. Refresh and try again.')
    return o
  }
  const change = () => run(async () => { onOrder((await make()).id) })
  const skip = () => run(async () => {
    const o = await make()
    await write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: 'cancelled' } }, CHANGES.orders)
    toast(`${p.customer_name}: skipped ${fmtDay(p.delivery_date)}`)
    onClose()
    return true
  })
  return (
    <Sheet tone="deliver" title={p.customer_name} sub={<span className="row wrap" style={{ gap: 6 }}>{fmtDay(p.delivery_date)}<Tag icon="repeat">Standing order</Tag></span>} onClose={onClose}
      foot={<span className="total"><small>Total</small><b>{p.missing_price ? 'No price' : money(p.total)}</b></span>}>
      <p className="muted">From the standing order. It becomes an order by itself as the day gets closer.</p>
      <ul className="rows oline-list">
        {p.lines.map((l) => (
          <li key={`${l.product_id}${l.crop_id}`}>
            <ProductArt crops={artOf(l)} size={48} />
            <span className="grow"><b>{shortName(l.name)}</b><small>{l.unit_price == null ? 'No price yet' : `${money(l.unit_price)} each`}</small></span>
            <span className="mono">{l.qty}</span>
            <span className="mono oline-t">{l.unit_price == null ? '' : money(l.qty * l.unit_price)}</span>
          </li>
        ))}
      </ul>
      <div className="planned-do">
        <Btn kind="primary" icon="edit" busy={busy} onClick={change}>Change only this one</Btn>
        {p.cycles.length > 1
          ? p.cycles.map((c) => <Btn key={c} icon="repeat" onClick={() => onStanding(c)}>{`Change the standing order (${CYCLE_WORDS[c] ?? c})`}</Btn>)
          : <Btn icon="repeat" onClick={() => onStanding(p.cycles[0])}>Change the standing order</Btn>}
        <Btn icon="x" busy={busy} onClick={skip}>Skip this one</Btn>
      </div>
      <p className="muted">{`"Only this one" leaves the standing order alone. "Change the standing order" changes every delivery from now on.`}</p>
      <Err msg={err} />
    </Sheet>
  )
}

function OrderCard({ o, onOpen }) {
  const artOf = useArt()
  return (
    <button type="button" className={`ocard ${o.status}`} onClick={onOpen}>
      <b>{o.customer_name}</b>
      <span className="olines">{items(o).map((l) => <span key={l.id} title={l.name}><ProductArt crops={artOf(l)} size={30} /><i>{num(l.qty_delivered ?? l.qty_ordered)}</i></span>)}</span>
      <span className="ofoot"><span className="mono">{o.shop_stock ? '' : money(o.total)}</span><State o={o} />{o.source === 'rota' && o.status === 'confirmed' && <Icon name="repeat" label="Standing order" />}</span>
    </button>
  )
}

/** One order: change the amounts, finish it, or print its paperwork. Nothing saves until you press Save; the big buttons act at once. */
export function OrderPanel({ id, onClose }) {
  const o = (useResource(keys.orders).data?.orders ?? NONE).find((x) => x.id === id)
  if (!o) return null
  return <OneOrder key={`${o.id}${o.status}${o.delivery_date}${o.lines.map((l) => `${l.id}:${l.qty_ordered}:${l.qty_delivered}:${l.qty_returned}`).join()}`} o={o} onClose={onClose} />
}

function OneOrder({ o, onClose }) {
  const artOf = useArt()
  const products = useResource(keys.products).data?.items ?? NONE
  const customer = (useResource(keys.customers).data?.items ?? NONE).find((c) => c.id === o.customer_id)
  const today = isoToday()
  const done = o.status === 'delivered', off = o.status === 'cancelled'
  const drop = o.shop_stock && !off, bill = o.shop_bill_for != null                // sale or return: what was left, and the bill for what sold
  const counted = drop && o.lines.some((l) => l.shop_sold != null)
  const [visit, setVisit] = useState(false)
  const missingPrice = o.lines.some((l) => !(l.unit_price > 0) && !l.one_off)
  const waiting = o.status === 'draft' && !o.shop_stock && o.delivery_date >= today && (!o.is_estimate || missingPrice)   // still to come and missing a price: type it here
  const confirm = () => (o.status === 'draft' ? status('confirmed', `${o.customer_name}: confirmed`)
    : tryTo(() => write(`/api/orders/${o.id}`, { method: 'PATCH', body: { is_estimate: false, date_verified: true } }, CHANGES.orders), 'Confirmed'))
  const unbilled = isUnbilled(o)
  const receipt = o.lines.some((l) => l.unit === 'receipt')                       // imported history: the money is one total line, the items carry no price
  const unpriced = (l) => waiting && !l.one_off && !(l.unit_price > 0)            // a one-off always has its price (free is a price)
  const start = { day: o.delivery_date, charge: priceText(o.delivery_charge || ''), notes: o.notes ?? '', ref: o.invoice_ref ?? '', lines: o.lines.map((l) => ({ ...l, qty: done ? l.qty_delivered ?? l.qty_ordered : l.qty_ordered, back: l.qty_returned, price: unpriced(l) ? '' : priceText(l.unit_price) })), extra: {}, oneOffs: [] }
  const [f, setF] = useState(start)
  const [keepPrice, setKeepPrice] = useState(true)
  const [adding, setAdding] = useState(false)
  const [handing, setHanding] = useState(false)                                  // recording a short or missed delivery
  const [moving, setMoving] = useState(false)                                    // to another day, its harvest too
  const canHand = items(o).length > 0 && !bill && !counted && ((drop ? gone(o) || o.delivery_date <= today : done || (o.status === 'confirmed' && o.delivery_date <= today)))
  const [run, busy, err] = useSave()
  const line = (lid, patch) => setF({ ...f, lines: f.lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)) })
  const dirty = JSON.stringify(f) !== JSON.stringify(start)
  const extra = Object.entries(f.extra).filter(([, q]) => Number(q) > 0)
  const price = (pid) => priceOf(products.find((p) => p.id === Number(pid)), o.customer_id)
  const total = sum(f.lines, (l) => (Number(l.qty) - (Number(l.back) || 0)) * Number(l.price)) + sum(extra, ([pid, q]) => q * (price(pid) ?? 0)) + oneOffTotal(f.oneOffs) + (Number(f.charge) || 0)
  const keep = f.lines.filter((l) => Number(l.qty) > 0 || done)
  const noPrice = f.lines.find(unpriced)

  const save = () => run(async () => {
    const gap = oneOffGap(f.oneOffs), oneOffs = oneOffLines(f.oneOffs)
    if (gap) throw new Error(gap)
    if (!keep.length && !extra.length && !oneOffs.length) throw new Error('An order needs at least one product. To drop the whole order, cancel it.')
    await write(`/api/orders/${o.id}`, { method: 'PUT', body: {
      delivery_date: f.day, delivery_charge: f.charge === '' ? 0 : Number(f.charge), notes: f.notes || null, invoice_ref: f.ref || null,
      lines: [...keep.map((l) => ({ id: l.id, unit_price: Number(l.price), ...(done ? { qty_ordered: l.qty_ordered, qty_delivered: Number(l.qty), qty_returned: Number(l.back) || 0 } : { qty_ordered: Number(l.qty) }) })),
        ...extra.map(([pid, q]) => ({ product_id: Number(pid), qty_ordered: Number(q), unit_price: price(pid) ?? undefined })), ...oneOffs],
    } }, CHANGES.orders)
    // a price typed for a customer who had none: keep it for them, or next week's order is a draft again
    const fresh = waiting && keepPrice ? keep.filter((l) => unpriced(l) && l.product_id != null && Number(l.price) > 0 && priceOf(products.find((p) => p.id === l.product_id), o.customer_id) == null) : []
    let kept = 0
    try {
      for (const l of fresh) {
        const p = products.find((x) => x.id === l.product_id)
        await write(`/api/products/${p.id}`, { method: 'PATCH', body: { customer_prices: [...p.customer_prices.map((c) => ({ customer_id: c.customer_id, unit_price: c.unit_price })), { customer_id: o.customer_id, unit_price: Number(l.price) }] } }, CHANGES.products)
        kept++
      }
    } catch (e) { toast(`Saved, but ${e.message || 'the price was not kept for next time'}`, { bad: true }); return true }
    toast(kept ? `Saved. ${o.customer_name} pays this from now on` : 'Saved')
    return true
  })
  const close = async () => {
    if (!dirty) return onClose()
    if (await ask({ title: 'Save your changes?', yes: 'Save', no: 'Forget them' })) { if (await save()) onClose() } else onClose()
  }
  const status = (s, words, undoTo = o.status) => tryTo(() => write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: s } }, CHANGES.orders), words, {
    undo: async () => { await write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: undoTo } }); invalidate(...CHANGES.orders) } })
  const cancel = async () => { if (await status('cancelled', `${o.customer_name}: cancelled`)) onClose() }
  const remove = async () => {
    const text = o.source === 'rota' ? 'Only this delivery. The standing order carries on.' : o.amount_paid > 0 ? 'The payment recorded on it goes too.' : 'This cannot be undone.'
    if (!(await ask({ title: 'Delete this order?', text, yes: 'Delete', danger: true }))) return
    if (await tryTo(() => write(`/api/orders/${o.id}`, { method: 'DELETE' }, CHANGES.orders), 'Deleted')) onClose()
  }

  return (
    <Sheet tone="deliver" title={o.customer_name} sub={<span className="row wrap" style={{ gap: 6 }}>{fmtDay(o.delivery_date)}<State o={o} />{o.source === 'rota' && <Tag icon="repeat">Standing order</Tag>}</span>} onClose={close}
      foot={dirty ? <><span className="total"><small>Total</small><b>{money(total)}</b></span><Btn onClick={() => setF(start)}>Undo</Btn><Btn kind="primary" icon="check" busy={busy} onClick={save}>{waiting ? 'Save and confirm' : 'Save'}</Btn></>
        : <>{drop ? <span className="total"><small>Owed</small><b>{money(0)}</b></span> : <span className="total"><small>{isPaid(o) ? 'Paid' : o.amount_paid > 0 ? `${money(o.balance_owed)} to pay` : 'Total'}</small><b>{money(o.total)}</b></span>}
          {drop && toLeave(o) && o.delivery_date <= today && <Btn kind="tone" icon="deliver" onClick={() => deliver([o])}>Left at shop</Btn>}
          {drop && o.delivery_date <= today && <Btn kind={toLeave(o) ? undefined : 'tone'} icon="check" onClick={() => setVisit(true)}>{counted ? 'Correct the count' : 'Count it'}</Btn>}
          {off && <Btn kind="tone" icon="undo" onClick={() => status('confirmed', 'Back on')}>Put it back on</Btn>}
          {o.is_estimate && !off && !missingPrice && <Btn kind="tone" icon="check" onClick={confirm}>Confirm quantities</Btn>}
          {o.status === 'confirmed' && <Btn kind="tone" icon="deliver" onClick={() => deliver([o])}>Delivered</Btn>}
          {done && !isPaid(o) && <Btn kind="tone" className="tone-money" icon="paid" onClick={() => pay({ customer_id: o.customer_id, name: o.customer_name, owed: o.balance_owed, order_ids: [o.id], method: customer?.terms === 'cash' ? 'cash' : 'bank_transfer' })}>Paid</Btn>}
          {done && isPaid(o) && <span className="muted">All done</span>}
          {waiting && <Btn kind="tone" icon="tag" onClick={() => document.getElementById('first-price')?.focus()}>Set the price</Btn>}</>}>
      {needsDecision(o) && <p className="say warn"><Icon name="calendar" /><span>This is on a day off. It will not be marked delivered by itself.</span>
        <button type="button" className="textlink" onClick={() => tryTo(() => write('/api/breaks/choices', { body: { choices: { [o.id]: 'keep' } } }, CHANGES.breaks), 'Kept: it is going')}>Keep it, it is going</button></p>}
      {o.held_status && <p className="say"><Icon name="calendar" /><span>Set aside for time off. It comes back by itself if the break is removed or shortened.</span></p>}
      {o.missed_at && <p className="say bad"><Icon name="alert" /><span><b>Missed: nothing was delivered.</b>{o.missed_note ? ` ${o.missed_note}` : ''} Nothing is owed. Put it back on if it is going after all.</span></p>}
      {(canHand || canMove(o)) && !dirty && <div className="hand-row">{canMove(o) && <Btn icon="calendar" onClick={() => setMoving(true)}>Move to another day</Btn>}{canHand && <Btn icon="edit" onClick={() => setHanding(true)}>{gone(o) ? (drop ? 'Change what was left' : 'Change what was delivered') : 'Short or missed delivery'}</Btn>}{done && items(o).some((l) => l.qty_delivered != null && l.qty_delivered !== l.qty_ordered) && <small className="muted">Ordered {sum(items(o), (l) => l.qty_ordered)}, delivered {sum(items(o), (l) => l.qty_delivered ?? l.qty_ordered)}</small>}</div>}
      {handing && <Handover o={o} onClose={() => setHanding(false)} />}
      {moving && <MoveOrder o={o} onClose={() => setMoving(false)} />}
      {visit && customer && <ShopVisit c={customer} dropId={o.id} onClose={() => setVisit(false)} />}
      {bill && <p className="say"><Icon name="box" />The bill for stock that sold at the shop. To change how many sold, correct the shop visit.</p>}
      {counted && <p className="say"><Icon name="box" /><span>{o.lines.filter((l) => l.unit !== 'receipt').map((l) => `${shortName(l.name)}: ${l.qty_delivered ?? l.qty_ordered} left, ${l.shop_sold == null ? 'not counted' : `${l.shop_sold} sold, ${(l.qty_delivered ?? l.qty_ordered) - l.shop_sold} collected`}`).join('. ')}.</span></p>}
      {o.is_estimate && !off && <p className="say warn"><Icon name="note" /><span>Estimate: confirm the quantities before packing or invoicing.</span>{done && missingPrice && <button type="button" className="textlink" onClick={confirm}>They are right</button>}</p>}
      {o.date_verified === false && <p className="say"><Icon name="calendar" /><span>Only the accounting date is known ({fmtDay(o.booked_on ?? o.delivery_date)}). Change the delivery day below if it went out on another.</span><button type="button" className="textlink" onClick={() => tryTo(() => write(`/api/orders/${o.id}`, { method: 'PATCH', body: { date_verified: true } }, CHANGES.orders), 'Delivery day confirmed')}>It is right</button></p>}
      {o.booked_on && o.booked_on !== o.delivery_date && <p className="muted">Delivered {fmtDay(o.delivery_date)}, booked in the accounts {fmtDay(o.booked_on)}.</p>}
      <ul className="rows oline-list">
        {f.lines.map((l) => (
          <li key={l.id} className={Number(l.qty) === 0 ? 'gone' : ''}>
            <ProductArt crops={artOf(l)} size={48} />
            <span className="grow"><b>{shortName(l.name)}</b>
              {unpriced(l) ? <small><span className="with-suffix oline-price"><input type="number" inputMode="decimal" step="any" min="0" placeholder="Price" id={l.id === noPrice?.id ? 'first-price' : undefined} aria-label={`Price of ${l.name}, each`} value={l.price} onChange={(e) => line(l.id, { price: e.target.value })} /><i>each</i></span></small>
                : l.unit === 'receipt' ? <small>Total only</small> : receipt && !(l.unit_price > 0) ? null : <small>{money(l.price)} each{l.unit !== 'each' ? ` · ${l.unit}` : ''}{done && l.qty_ordered !== (l.qty_delivered ?? l.qty_ordered) ? ` · ${l.qty_ordered} ordered` : ''}</small>}</span>
            {off || counted ? <span className="mono">{l.qty_ordered}</span> : <Stepper small value={l.qty} label={l.name} onChange={(v) => line(l.id, { qty: v })} />}
            <span className="mono oline-t">{receipt && l.unit !== 'receipt' && !(l.unit_price > 0) ? '' : money((Number(l.qty) - (Number(l.back) || 0)) * Number(l.price))}</span>
          </li>
        ))}
      </ul>
      {waiting && f.lines.some((l) => unpriced(l) && Number(l.price) > 0 && l.product_id != null && priceOf(products.find((p) => p.id === l.product_id), o.customer_id) == null) &&
        <div className="keep-price"><Switch on={keepPrice} onChange={setKeepPrice}>{`Use this price for ${o.customer_name} from now on`}</Switch><small className="muted">Otherwise next week's order is a draft with no price again.</small></div>}
      {waiting && <p className="muted">Type the price on each line and save: the order is then confirmed.</p>}
      {unbilled && <p className="say"><Icon name="note" />Stock left with the shop, kept for reference. The money is on the shop's own orders.</p>}
      {done && <More label="Anything come back unsold?" open={f.lines.some((l) => l.qty_returned > 0)}><ul className="rows">{f.lines.map((l) => <li key={l.id}><span className="grow">{shortName(l.name)}</span><Stepper small value={l.back} max={Number(l.qty)} label={`${l.name} returned`} onChange={(v) => line(l.id, { back: v })} suffix="back" /></li>)}</ul></More>}
      {!off && !counted && !bill && (adding || extra.length > 0
        ? <Tiles value={f.extra} onChange={(extra) => setF({ ...f, extra })} items={products.filter((p) => p.active && !o.lines.some((l) => l.product_id === p.id)).map((p) => ({ id: p.id, name: shortName(p.name), full: p.name, art: <ProductArt crops={p.crops} size={54} />, sub: price(p.id) == null ? 'no price' : money(price(p.id)) }))} />
        : <button type="button" className="lane-add tone-deliver" onClick={() => setAdding(true)}><Icon name="plus" />Add a product</button>)}
      {!off && !counted && !bill && <OneOffs value={f.oneOffs} onChange={(oneOffs) => setF({ ...f, oneOffs })} />}
      {o.notes && <p className="say">{o.notes}</p>}
      {(o.status === 'confirmed' || done) && <div className="papers">
        <Invoice o={o} /><Link className="btn" to={`/orders/${o.id}/delivery-note`}><Icon name="note" /><span>Delivery note</span></Link>
      </div>}
      {o.payments.length > 0 && <div className="group"><h3><Icon name="paid" />Paid</h3><ul className="rows">{o.payments.map((p) => <li key={p.id}><span className="grow">{fmtDay(p.paid_on)}<small>{HOW.find(([k]) => k === p.method)?.[1]}{p.notes ? ` · ${p.notes}` : ''}</small></span><span className="mono">{money(p.amount)}</span>
        <button type="button" className="icon-btn" onClick={async () => { if (await ask({ title: `Remove this ${money(p.amount)} payment?`, text: 'The order goes back to not paid.', yes: 'Remove', danger: true })) tryTo(() => write(`/api/order-payments/${p.id}`, { method: 'DELETE' }, CHANGES.orders), 'Removed') }}><Icon name="trash" label="Remove payment" /></button></li>)}</ul></div>}
      <More label="Price, delivery charge, note, cancel">
        {!off && <>
          <div className="three">{f.lines.map((l) => <Field key={l.id} label={shortName(l.name)} suffix="each"><input type="number" inputMode="decimal" step="any" min="0" value={l.price} onChange={(e) => line(l.id, { price: e.target.value })} /></Field>)}</div>
          <div className="three"><Field label={`Delivery charge (${moneySign()})`}><input type="number" inputMode="decimal" step="any" min="0" placeholder="0" value={f.charge} onChange={(e) => setF({ ...f, charge: e.target.value })} /></Field>
            {done && <Field label="Delivered on"><input type="date" value={f.day} max={today} onChange={(e) => e.target.value && setF({ ...f, day: e.target.value })} /></Field>}
            {o.invoice_ref && <Field label="Invoice number"><input type="text" value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} /></Field>}</div>
          <Field label="Note"><textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        </>}
        <p className="muted">{o.unpriced_lines > 0 ? `Cost not known yet: ${[...new Set(o.lines.flatMap((l) => l.cost_missing ?? []))].slice(0, 3).join('; ') || 'something has no price'}.` : `Cost to make ${money(o.cost)}, profit ${money(o.profit)}.`}</p>
        <div className="row wrap">
          {done && !bill && <Btn icon="undo" onClick={() => status('confirmed', 'Marked as not delivered', 'delivered')}>Not delivered</Btn>}
          {(o.status === 'confirmed' || o.status === 'draft') && <Btn icon="x" onClick={cancel}>Cancel order</Btn>}
          <Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn>
        </div>
      </More>
      <Err msg={err} />
    </Sheet>
  )
}

/** The invoice gets its number the first time it is opened. */
/** `short` drops the invoice number, for narrow places where it would squash what sits beside it. */
export function Invoice({ o, small, short }) {
  const cls = `btn${small ? ' small' : ''}`
  if (o.invoice_ref) return <Link className={cls} to={`/orders/${o.id}/invoice`}><Icon name="invoice" /><span>{short ? 'Invoice' : small ? o.invoice_ref : `Invoice ${o.invoice_ref}`}</span></Link>
  return <Link className={cls} to={`/orders/${o.id}/invoice`} onClick={() => tryTo(() => write(`/api/orders/${o.id}/invoice`, {}, CHANGES.orders))}><Icon name="invoice" /><span>Invoice</span></Link>
}

// ---- every order ---------------------------------------------------------------------------------------------------
export function AllOrders() {
  const res = useResource(keys.orders)
  const orders = res.data?.orders ?? NONE
  const today = isoToday()
  const [q, setQ] = useState('')
  const [show, setShow] = useState('all')
  const [open, setOpen] = useState(null)
  const words = q.trim().toLowerCase()
  const rows = orders.filter((o) => (show === 'unbilled' ? isUnbilled(o) : isUnbilled(o) ? false : show === 'unpaid' ? o.balance_owed > 0.004 && (o.delivery_date <= today || o.invoice_ref) : show === 'cancelled' ? o.status === 'cancelled' : show === 'coming' ? o.delivery_date > today && o.status !== 'cancelled' : o.delivery_date <= today && o.status !== 'cancelled'))
    .filter((o) => !words || `${o.customer_name} ${o.invoice_ref ?? ''} ${orderWords(o)} ${fmtDay(o.delivery_date)}`.toLowerCase().includes(words))
    .sort((a, b) => (show === 'coming' ? a.delivery_date.localeCompare(b.delivery_date) : b.delivery_date.localeCompare(a.delivery_date)) || b.id - a.id)
  const predicted = usePredicted()
  const [guess, setGuess] = useState(null)
  const guessed = predicted.cards.find((c) => c.key === guess)
  const expected = show === 'coming' ? predicted.cards.filter((c) => !words || `${c.name} ${c.lines.map((l) => l.product_name).join(' ')} ${fmtDay(c.delivery_date)}`.toLowerCase().includes(words)) : NONE
  const both = expected.length ? [...rows, ...expected].sort((a, b) => a.delivery_date.localeCompare(b.delivery_date)) : rows
  const [shown, more] = useSome(both, 40, `${show}${words}`)
  return (
    <>
      <Head title="All orders"><Tabs of="/orders" /></Head>
      <div className="row wrap mb">
        <label className="searchbox"><Icon name="search" /><input type="search" placeholder="Customer, product or invoice" aria-label="Find an order" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <div className="segwrap"><Seg label="Show" value={show} onChange={setShow} options={[['all', 'Past'], ['coming', 'Coming'], ['unpaid', 'Unpaid'], ['cancelled', 'Cancelled'], ['unbilled', 'Not billed']]} /></div>
        <span className="muted mono">{show === 'unbilled' ? plural(rows.length, 'order') : `${plural(rows.length, 'order')} · ${money(sum(rows, (o) => (show === 'unpaid' ? o.balance_owed : o.shop_stock ? 0 : o.total)))}`}</span>
      </div>
      {show === 'unbilled' && <p className="muted mb">Stock left with shops, kept for reference. The money is on the shop's own orders.</p>}
      <Wait res={res} />
      {res.data && !both.length && <Empty art={<Icon name="orders" size={56} />} title={words ? 'No match' : 'Nothing here'} />}
      {show === 'coming' && <PredictionStatus forecast={predicted.forecast} />}
      {expected.length > 0 && <p className="predicted-key"><Tag tone="predict">Predicted</Tag><span>{`${plural(expected.length, 'delivery', 'deliveries')} expected, not ordered yet.`}</span></p>}
      {both.length > 0 && <div className="panel"><ul className="rows">{shown.map((o) => (o.lines && o.key ? <PredictedRow key={o.key} card={o} onOpen={() => setGuess(o.key)} /> :
        <li key={o.id}><button type="button" className="rowhit" onClick={() => setOpen(o.id)}>
          <span className="odate"><b>{fmt(o.delivery_date, { day: 'numeric' })}</b>{fmt(o.delivery_date, { month: 'short' })}</span>
          <span className="grow"><b>{o.customer_name}</b><small>{orderWords(o)}</small></span>
          <span className="row wrap otags"><State o={o} /></span><span className="mono r" style={{ minWidth: 74 }}>{show === 'unbilled' || o.shop_stock ? '' : money(show === 'unpaid' ? o.balance_owed : o.total)}</span>
        </button>{o.status !== 'cancelled' && o.status !== 'draft' && <span className="hide-s"><Invoice o={o} small /></span>}</li>
      ))}</ul></div>}
      {guessed && <PredictedSheet card={guessed} forecast={predicted.forecast} onClose={() => setGuess(null)} />}
      {more}
      {show === 'coming' && res.data && <p className="muted" style={{ marginTop: 12 }}>Standing orders carry on after {fmtDay(addDays(today, 27))}. See the Week page to look further ahead.</p>}
      {open && <OrderPanel id={open} onClose={() => setOpen(null)} />}
    </>
  )
}

function PredictionStatus({ forecast }) {
  const message = forecast?.updating
    ? forecastActivity(forecast)
    : forecast?.state === 'unavailable' ? 'Predictions unavailable. Only orders and standing deliveries are shown.'
    : forecast?.state === 'pending' ? 'Waiting for the first forecast.' : null
  return message && <p className="predicted-key" role="status">{message}</p>
}
