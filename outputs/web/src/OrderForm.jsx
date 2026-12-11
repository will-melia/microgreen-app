import { useMemo, useState } from 'react'
import { items, useDeliveryDays } from './actions.jsx'
import Icon from './art/icons.jsx'
import { useBreaks, useClosed } from './Breaks.jsx'
import { ProductArt, shortName } from './art/art.jsx'
import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Chips, DayPick, Empty, Err, Field, More, Seg, Sheet, Tag, Tiles, toast, useSave } from './kit.jsx'
import OneOffs, { oneOffGap, oneOffLines, oneOffTotal, started } from './OneOff.jsx'
import { DAY_LONG, NONE, WEEKDAYS, addDays, daysBetween, fmtShort, isoDow, isoToday, mondayOf, money, moneySign, plural, priceText } from './lib.js'
import { isCustomer, stageName } from './stages.js'

/** What this customer pays for a product: their own price, or the normal one. */
export const priceOf = (p, customerId) => p?.customer_prices?.find((c) => c.customer_id === customerId)?.unit_price ?? p?.default_price ?? null

const weekOf = (d, anchor) => ((daysBetween(mondayOf(anchor), mondayOf(d)) / 7) % 2 === 0 ? 'week1' : 'week2')
/** The next day an every-other-week order goes out. */
export function nextFortnight(anchor, cycle, weekday) {
  for (let i = 0; i < 14; i++) { const d = addDays(isoToday(), i); if (isoDow(d) === weekday && weekOf(d, anchor) === cycle) return d }
  return null
}
export const isCurrent = (r) => r.product_id != null && (!r.valid_to || r.valid_to >= isoToday())

/**
 * Customers as big buttons, the ones who order most first, with search once there are many and "new" always to hand. Searching also finds paused
 * customers (a one-off order leaves them paused) and prospects (an order makes them a customer), each with a tag saying so.
 */
function WhoPick({ onPick }) {
  const customers = useResource(keys.customers).data?.items ?? NONE
  const summary = useResource(keys.customerSummary).data?.customers ?? NONE
  const [q, setQ] = useState('')
  const [name, setName] = useState(null)
  const [run, busy, err] = useSave()
  const found = customers.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase()))
  const list = found.filter((c) => c.active)
    .sort((a, b) => (summary.find((s) => s.customer_id === b.id)?.orders ?? 0) - (summary.find((s) => s.customer_id === a.id)?.orders ?? 0) || a.name.localeCompare(b.name))
  const others = q.trim() ? found.filter((c) => !c.active).sort((a, b) => isCustomer(b) - isCustomer(a) || a.name.localeCompare(b.name)).slice(0, 12) : NONE
  const create = () => run(async () => { const r = await write('/api/customers', { body: { name } }, ['/api/customers']); onPick(r.id) })
  return (
    <div className="group">
      <h3><Icon name="customers" />Who is it for?</h3>
      {customers.length > 12 && <label className="searchbox"><Icon name="search" /><input type="search" placeholder="Find a customer" aria-label="Find a customer" value={q} onChange={(e) => setQ(e.target.value)} autoFocus /></label>}
      <div className="who">{list.map((c) => <button key={c.id} type="button" onClick={() => onPick(c.id)}><b>{c.name}</b><small>{c.town ?? ''}</small></button>)}
        {others.map((c) => <button key={c.id} type="button" onClick={() => onPick(c.id)}><b>{c.name}</b><small>{c.town ?? ''}</small><Tag icon={isCustomer(c) ? 'pause' : undefined}>{stageName(c)}</Tag></button>)}
        {name == null && <button type="button" className="new" onClick={() => setName(q)}><Icon name="plus" /><b>New customer</b></button>}</div>
      {name != null && <form className="row" onSubmit={(e) => { e.preventDefault(); create() }}><input type="text" placeholder="Name" aria-label="New customer’s name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required /><Btn kind="primary" busy={busy} disabled={!name.trim()} onClick={create}>Add</Btn></form>}
      <Err msg={err} />
    </div>
  )
}

/**
 * One form for every order: just once, every week, or every other week. `was` = { weekday, cycle } when changing a standing order.
 * The day defaults to the next delivery day, prices come from the price list, and "same as last time" fills the amounts.
 */
export default function OrderForm({ customer_id, day: startDay, repeat = 'once', was, onClose }) {
  const days = useDeliveryDays(4)
  const customers = useResource(keys.customers).data?.items ?? NONE
  const products = (useResource(keys.products).data?.items ?? NONE)
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const rota = useResource(keys.rota).data?.items ?? NONE
  const settings = useResource(keys.settings).data?.settings
  const anchor = settings?.rota_week1_start

  const standing = (cid, weekday, cycle) => Object.fromEntries(rota.filter((r) => r.customer_id === cid && r.weekday === weekday && r.cycle === cycle && isCurrent(r)).map((r) => [r.product_id, r.qty]))
  const [cust, setCust] = useState(customer_id ?? null)
  const [mode, setMode] = useState(was ? (was.cycle === 'every' ? 'every' : 'fortnight') : repeat)
  const [pickedDay, setDay] = useState(startDay ?? (was && was.cycle !== 'every' ? nextFortnight(anchor, was.cycle, was.weekday) : null))
  const [weekday, setWeekday] = useState(was?.weekday ?? (startDay ? isoDow(startDay) : null))
  const [qty, setQty] = useState(() => (was ? standing(customer_id, was.weekday, was.cycle) : {}))
  const [price, setPrice] = useState({})
  const [oneOffs, setOneOffs] = useState([])
  const [charge, setCharge] = useState('')
  const [notes, setNotes] = useState('')
  const [ends, setEnds] = useState('')
  const [startsPicked, setStarts] = useState(null)
  const [run, busy, err] = useSave()

  const day = pickedDay ?? days[0] ?? isoToday()
  const wd = weekday ?? isoDow(day)
  const closed = useBreaks().find((b) => b.delivering && day >= b.first_day && day <= b.last_day && (!b.customer_id || b.customer_id === cust))
  const off = useClosed('delivering', cust)
  const firstOpen = (d) => { for (let i = 0; i < 12 && off(d); i++) d = addDays(d, 14); return d }      // a fortnightly day that is really delivered
  const who = customers.find((c) => c.id === cust)
  const mine = useMemo(() => orders.filter((o) => o.customer_id === cust && o.status !== 'cancelled' && items(o).some((l) => l.product_id && !l.one_off)), [orders, cust])
  // what they buy most first, then the rest
  const often = useMemo(() => { const n = {}; for (const o of mine) for (const l of items(o)) n[l.product_id] = (n[l.product_id] ?? 0) + 1; return n }, [mine])
  // anything on the main list, anything made for them or that they have had before, and whatever is already picked
  const shown = products.filter((p) => qty[p.id] != null || (p.active && (p.only_for ? p.only_for === cust : !p.shelved || often[p.id] > 0)))
  const last = mine.filter((o) => o.delivery_date <= isoToday() || o.source === 'ad_hoc').sort((a, b) => b.delivery_date.localeCompare(a.delivery_date))[0]
  const each = (p) => (price[p.id] === '' || price[p.id] == null ? priceOf(p, cust) : Number(price[p.id]))
  const chosen = shown.filter((p) => Number(qty[p.id]) > 0)
  const total = chosen.reduce((a, p) => a + Number(qty[p.id]) * (each(p) ?? 0), 0) + (mode === 'once' ? oneOffTotal(oneOffs) + (Number(charge) || 0) : 0)
  const unpriced = chosen.filter((p) => each(p) == null)
  const extras = started(oneOffs), gap = oneOffGap(oneOffs)                        // one-offs only go on a just-once order
  const count = chosen.reduce((a, p) => a + Number(qty[p.id]), 0) + (mode === 'once' ? extras.reduce((a, x) => a + (Number(x.qty) || 0), 0) : 0)

  // a standing order that has not started yet shows its start date
  const startsNow = was ? rota.filter((r) => r.customer_id === cust && r.weekday === was.weekday && r.cycle === was.cycle && isCurrent(r)).map((r) => r.valid_from).sort()[0] : null
  const starts = startsPicked ?? (startsNow > isoToday() ? startsNow : '')
  const already = !was && cust && mode === 'every' ? standing(cust, wd, 'every') : null
  const hasAlready = already && Object.keys(already).length > 0

  const save = (end) => run(async () => {
    const lines = end === true ? [] : chosen.map((p) => ({ product_id: p.id, qty: Number(qty[p.id]) }))
    if (mode === 'once') {
      const r = await write('/api/orders', { body: { customer_id: cust, delivery_date: day, delivery_charge: charge === '' ? 0 : Number(charge), notes: notes || null, lines: [...chosen.map((p) => ({ product_id: p.id, qty_ordered: Number(qty[p.id]), unit_price: each(p) })), ...oneOffLines(oneOffs)] } }, CHANGES.orders)
      toast(`${who.name}: order for ${fmtShort(day)} saved`, { undo: async () => { await write(`/api/orders/${r.id}`, { method: 'DELETE' }); invalidate(...CHANGES.orders) } })
    } else {
      const before = was ? Object.entries(standing(cust, was.weekday, was.cycle)).map(([id, q]) => ({ product_id: Number(id), qty: q })) : mode === 'every' ? Object.entries(already ?? {}).map(([id, q]) => ({ product_id: Number(id), qty: q })) : []
      const merged = was || !hasAlready ? lines : [...before.filter((b) => !lines.some((l) => l.product_id === b.product_id)), ...lines]
      const r = await write('/api/standing-orders', { method: 'PUT', body: { customer_id: cust, weekday: wd, cycle: mode, first_on: mode === 'fortnight' ? day : undefined, was, lines: merged, ...(startsPicked != null ? { starts_on: startsPicked } : {}), ...(ends ? { ends_on: ends } : {}) } }, CHANGES.standing)
      toast(merged.length ? `${who.name}: ${mode === 'every' ? `every ${DAY_LONG[wd]}` : `every other ${DAY_LONG[wd]}`}` : `${who.name}: standing order ended`, {
        undo: async () => {
          await write('/api/standing-orders', { method: 'PUT', body: { customer_id: cust, weekday: was?.weekday ?? wd, cycle: was?.cycle ?? r.cycle, was: { weekday: r.weekday, cycle: r.cycle }, lines: before } })
          invalidate(...CHANGES.standing)
        },
      })
    }
    onClose()
  })

  const fill = (o) => setQty(Object.fromEntries(items(o).filter((l) => products.some((p) => p.id === l.product_id && p.active)).map((l) => [l.product_id, l.qty_ordered])))
  const fortnightDays = [0, 1].map((i) => { const first = addDays(isoToday(), (wd - isoDow(isoToday()) + 7) % 7); return addDays(first, i * 7) })
  const changeWeekday = (d) => { setWeekday(d); setDay(null) }
  const title = was ? (who?.name ?? 'Standing order') : who ? who.name : mode === 'once' ? 'New order' : 'New standing order'

  return (
    <Sheet wide tone="deliver" title={title} sub={who && !was ? <button type="button" className="textlink" onClick={() => { setCust(null); setQty({}) }}>Someone else</button> : was ? 'Standing order' : null} onClose={onClose}
      foot={cust && <>
        <span className="total"><small>{count ? plural(count, 'item') : 'Nothing yet'}</small><b>{money(total)}</b></span>
        {was && <Btn kind="danger" icon="x" busy={busy} onClick={() => save(true)}>End it</Btn>}
        <Btn kind="tone" icon="check" busy={busy} disabled={mode === 'once' ? !(chosen.length || extras.length) || unpriced.length > 0 || !!gap : !chosen.length} onClick={save}>{mode === 'once' ? 'Save order' : 'Save standing order'}</Btn>
      </>}>
      {!cust && <WhoPick onPick={setCust} />}
      {cust && <>
        {!was && <Seg label="How often" value={mode} onChange={setMode} options={[['once', 'Just once'], ['every', 'Every week', 'repeat'], ['fortnight', 'Every 2 weeks', 'repeat']]} />}
        {was && <Seg label="How often" value={mode} onChange={setMode} options={[['every', 'Every week', 'repeat'], ['fortnight', 'Every 2 weeks', 'repeat']]} />}
        {mode === 'once' && closed && <p className="say warn"><Icon name="alert" /><span>No deliveries {closed.customer_id ? 'to them' : 'from the farm'} until {fmtShort(closed.last_day)}. Save it and it goes anyway.</span></p>}
        {mode === 'once' ? <DayPick value={day} days={days} onChange={setDay} />
          : <div className="group"><Chips label="Delivery day" value={wd} onChange={changeWeekday} options={WEEKDAYS} />
            {mode === 'fortnight' && <Chips label="First delivery" value={fortnightDays.includes(day) ? day : fortnightDays[0]} onChange={setDay} options={fortnightDays.map((d) => [d, `Starting ${fmtShort(firstOpen(d))}`])} />}
          </div>}
        {hasAlready && <p className="say"><Icon name="repeat" />{who?.name} already gets a standing order on {DAY_LONG[wd]}. This is added to it.</p>}
        {!was && last && <button type="button" className="again" onClick={() => (chosen.length ? setQty({}) : fill(last))}><Icon name={chosen.length ? 'undo' : 'copy'} /><span><b>{chosen.length ? 'Start again' : 'Same as last time'}</b><small>{chosen.length ? chosen.map((p) => `${qty[p.id]} ${shortName(p.name)}`).join(', ') : items(last).filter((l) => !l.one_off).map((l) => `${l.qty_ordered} ${shortName(l.name)}`).join(', ')}</small></span></button>}
        <Tiles value={qty} onChange={setQty} empty={<Empty title="No products yet" art={<ProductArt size={72} />}>{mode === 'once' ? 'Add what you always sell under Products, or a one-off below.' : 'Add what you sell under Products first.'}</Empty>}
          items={[...shown].sort((a, b) => (often[b.id] ?? 0) - (often[a.id] ?? 0) || a.name.localeCompare(b.name)).map((p) => ({
            id: p.id, name: shortName(p.name), full: p.name, art: <ProductArt crops={p.crops} size={62} />, sub: each(p) == null ? 'no price' : money(each(p)),
            under: mode === 'once' && (each(p) == null || price[p.id] != null) && <label className="tile-price"><i>{moneySign()}</i><input type="number" inputMode="decimal" step="any" min="0" aria-label={`Price of ${p.name}`} value={price[p.id] ?? ''} onChange={(e) => setPrice({ ...price, [p.id]: e.target.value })} /></label>,
          }))} />
        {unpriced.length > 0 && <p className="say warn"><Icon name="tag" />{unpriced.map((p) => shortName(p.name)).join(', ')}: {mode === 'once' ? 'type the price on the tile.' : 'no price yet. Set it under Products and the orders confirm themselves.'}</p>}
        {mode === 'once' ? <OneOffs value={oneOffs} onChange={setOneOffs} />
          : extras.length > 0 && <p className="say warn"><Icon name="alert" />One-off products only go on a just-once order, so {extras.map((x) => x.name.trim() || 'the one-off').join(', ')} will be left off.</p>}
        {mode === 'once' && gap && <p className="say warn"><Icon name="tag" />{gap}</p>}
        <More label={mode === 'once' ? 'Change a price, delivery charge, note' : starts ? `Starts ${fmtShort(starts)}` : 'Starts later, or ends'}>
          {mode === 'once' ? <>
            {chosen.length > 0 && <div className="three">{chosen.map((p) => <Field key={p.id} label={shortName(p.name)} suffix="each"><input type="number" inputMode="decimal" step="any" min="0" value={price[p.id] ?? priceText(priceOf(p, cust))} onChange={(e) => setPrice({ ...price, [p.id]: e.target.value })} /></Field>)}</div>}
            <div className="three"><Field label="Delivery charge"><input type="number" inputMode="decimal" step="any" min="0" placeholder="0" value={charge} onChange={(e) => setCharge(e.target.value)} /></Field></div>
            <Field label="Note"><textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          </> : <div className="two"><Field label="First day (empty: now)"><input type="date" min={isoToday()} value={starts} onChange={(e) => setStarts(e.target.value)} /></Field><Field label="Last day (empty: carry on)"><input type="date" min={starts || isoToday()} value={ends} onChange={(e) => setEnds(e.target.value)} /></Field></div>}
        </More>
        <Err msg={err} />
      </>}
    </Sheet>
  )
}
