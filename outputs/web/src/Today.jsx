import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { HOW, deliver, harvest, orderWords, pay, resetSow, useOwed, useShelf, useSowPlan } from './actions.jsx'
import { cutParts, forOrders, plannedTray } from './planned.js'
import { useDayMoves, usualDays } from './days.js'
import MoveDay, { Moved, toDeliver } from './MoveDay.jsx'
import SowRow, { sowRows } from './SowRow.jsx'
import { useAdd } from './nav.jsx'
import Icon from './art/icons.jsx'
import { CropArt, ProductArt, shortName } from './art/art.jsx'
import { OrderPanel } from './Orders.jsx'
import Handover from './Handover.jsx'
import { BreakBanner, HeldTrays } from './Breaks.jsx'
import { PickPaid } from './Paid.jsx'
import { TrayPanel } from './Trays.jsx'
import PastDay from './PastDay.jsx'
import MoveOrder, { canMove as movable } from './MoveOrder.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Head, More, Stepper, Tag, Tick, Wait, tryTo } from './kit.jsx'
import { NONE, addDays, daysBetween, fmt, fmtDay, fmtLong, grams, isoToday, midDay, money, money0, num, numOrNull, plural, sum, gone, toLeave } from './lib.js'
import './Today.css'

// Everything there is to do, in one look: sow, harvest, deliver, get paid. One tap does it, Undo puts it back. Tap another day to see what is coming, or go back over the last 7 days.
export default function Today() {
  const today = isoToday()
  const [day, setDay] = useState(today)
  const [open, setOpen] = useState(null)                           // { order }, { tray } or { owed }
  const [hand, setHand] = useState(null)                           // the order being recorded as short or missed
  const [move, setMove] = useState(null)                           // 'sow', 'harvest' or 'deliver': change the day of the one shown
  const [moving, setMoving] = useState(null)                       // the one order being moved to another day
  const [typed, setTyped] = useState({})                           // what has been changed on each row to sow
  const moves = useDayMoves()
  const trials = useResource(keys.trials).data?.items ?? NONE
  const trialTrays = useResource('/api/experiment-trays').data?.items ?? NONE
  const add = useAdd()
  const ordersR = useResource(keys.orders)
  const plan = useSowPlan(), shelf = useShelf(), owed = useOwed()
  const cutR = useResource(keys.harvestPlan), cutDays = cutR.data?.days ?? NONE, cutSet = cutR.data?.cutting_days.length > 0
  const sales = useResource(keys.salesCustomers).data?.rows ?? NONE
  const orders = ordersR.data?.orders ?? NONE
  const now = day === today
  const past = day < today
  const [back, setBack] = useState(false)                          // the strip is showing the last 7 days
  const toToday = () => { setBack(false); setDay(today) }
  const strip = useRef(null)                                       // on a phone the strip scrolls: start at the end nearest today
  useEffect(() => { if (strip.current) strip.current.scrollLeft = back ? strip.current.scrollWidth : 0 }, [back])

  const on = (d) => ({
    sow: plan.rows.filter((r) => r.day === d),
    harvest: (cutDays.find((x) => x.date === d)?.items ?? NONE).filter((i) => i.suggested > 0),
    deliver: orders.filter((o) => (o.status !== 'cancelled' || o.missed_at) && !o.shop_bill_for && (o.delivery_date === d || (d === today && o.delivery_date < d && (o.status === 'confirmed' || toLeave(o))))),
  })
  const D = on(day)
  // the harvest of this day, in three kinds that are never added together: trays the orders need, trays that are only on their last cutting day, and
  // ready trays that can wait. Plus what there is not enough of. Nothing at all on a day you do not harvest on.
  const cutDay = cutDays.find((x) => x.date === day), nextCut = cutDays.find((x) => x.date > day && x.items.some((i) => forOrders(i) > 0))
  const items = cutDay?.items ?? NONE
  // each row's number is what the orders take, so it follows the deliveries. Trays only there for their last day are listed apart
  const wanted = !cutSet ? D.harvest : D.harvest.filter((i) => forOrders(i) > 0 || i.needed === null)
    .map((i) => (i.needed === null ? i : { ...i, suggested: forOrders(i), spare: 0, parts: cutParts(i).map((p) => ({ ...p, trays: p.ordered })) }))
  const lastDay = !cutSet ? NONE : D.harvest.filter((i) => i.needed !== null && i.spare > 0)
    .map((i) => ({ ...i, suggested: i.spare, deliveries: NONE, needed: 0, short: 0, harvested: 0, parts: cutParts(i).map((p) => ({ ...p, trays: p.trays - p.ordered })) }))
  const kept = items.filter((i) => i.kept > 0)
  const spare = items.filter((i) => !i.suggested && i.available > 0), noneLeft = cutSet ? items.filter((i) => !i.available && i.short > 0) : NONE
  const noCut = !cutSet ? 'Nothing is ready' : !cutDay ? (nextCut ? `No harvest day. Next for orders ${midDay(nextCut.date)}` : 'No harvest day') : items.some((i) => i.harvested > 0) && !items.some((i) => i.short > 0) ? 'Orders are cut' : now ? 'No orders need cutting today' : `No orders to cut ${midDay(day)}`
  const free = freeStock(cutDays, shelf.rows, day)
  const cutRow = (i) => <HarvestRow key={`${i.crop_id}|${i.suggested}|${i.available}`} i={i} day={day} cutSet={cutSet} shelf={shelf.rows} onOpen={() => { const t = plannedTray(shelf.rows, i, day); if (t) setOpen({ tray: t }) }} />
  const toGo = D.deliver.filter((o) => !gone(o) && o.status !== 'cancelled')
  const ready = toGo.filter((o) => o.status === 'confirmed' || toLeave(o))           // a draft is waiting for a price, so "All done" leaves it
  const due = owed.filter((o) => o.due_on <= today), later = owed.filter((o) => o.due_on > today)
  const soak = plan.rows.filter((r) => r.day === addDays(day, 1) && r.soak >= 6)
  const uncover = shelf.rows.filter((g) => g.uncover === day && day < (g.ready ?? '9'))
  const coming = orders.filter((o) => o.status === 'draft' && !o.shop_stock && o.delivery_date >= today)
  // one button each: the next order of every customer that is waiting for a price. It opens right here, to type the price (and change the amounts)
  const noPrice = coming.filter((o) => o.lines.some((l) => !(l.unit_price > 0) && !l.one_off)).sort((a, b) => a.delivery_date.localeCompare(b.delivery_date))
  const toPrice = noPrice.filter((o, i) => noPrice.findIndex((x) => x.customer_id === o.customer_id) === i)
  const estimates = coming.filter((o) => o.is_estimate).sort((a, b) => a.delivery_date.localeCompare(b.delivery_date))
  const some = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`
  const week = sales.filter((r) => r.week_start > addDays(today, -7) && r.week_start <= today)        // the farm's week, whichever day it starts
  const loading = [ordersR, plan.res, shelf.res, cutR].find((r) => r.loading || r.error)
  const keyOf = (r) => `${r.crop_id}|${r.day}`
  const setRow = (r) => (fn) => setTyped((t) => ({ ...t, [keyOf(r)]: fn(t[keyOf(r)] ?? {}) }))
  const dropped = plan.left.filter((r) => r.day === day)
  const moved = (kind) => moves.some((m) => m.kind === kind && (m.from === day || m.to === day))
  const canMove = {
    sow: usualDays('sow', day, moves, { rows: plan.rows }).length > 0,
    deliver: toDeliver(orders, day).length > 0,
  }
  const moveBtn = (kind) => canMove[kind] && <button type="button" className="lane-add" onClick={() => setMove(kind)}><Icon name="calendar" />Change day</button>
  // trays in this harvest that are part of a running trial: their weights are wanted one way at a time
  const cutIds = new Set((cutDay?.items ?? NONE).filter((i) => i.suggested > 0).flatMap((i) => i.parts.filter((p) => p.trays > 0).map((p) => p.planting_id)))
  const inTrial = trials.filter((t) => t.status === 'running' && trialTrays.some((x) => x.experiment_id === t.id && cutIds.has(x.planting_id)))

  return (
    <>
      <Head title={fmtLong(day)} sub={now || past ? null : <button type="button" className="textlink" onClick={toToday}>Back to today</button>}>
        <Link className="fact" to="/trays"><Icon name="trays" /><b>{num(sum(shelf.rows, (r) => r.trays_remaining))}</b>growing</Link>
        <Link className="fact" to="/money"><Icon name="chart" /><b>{money0(sum(week, (r) => r.revenue))}</b>this week</Link>
        <Link className="fact" to="/money/owed"><Icon name="paid" /><b>{money0(sum(owed, (r) => r.owed))}</b>owed</Link>
      </Head>

      <div ref={strip} className={`strip${back ? ' past' : ''}`} role="group" aria-label={back ? 'Choose a past day' : 'Choose a day'}>
        {back ? null : <button type="button" className="turn" onClick={() => { setBack(true); setDay(addDays(today, -1)) }}><Icon name="history" />Past 7 days</button>}
        {[0, 1, 2, 3, 4, 5, 6].map((n) => {
          const d = addDays(today, back ? n - 7 : n)
          const x = back ? null : { ...on(d), deliver: on(d).deliver.filter((o) => o.status !== 'cancelled' && (n > 0 || !gone(o))) }
          const c = back ? [] : [['sow', sum(x.sow, (r) => r.trays), 'trays to sow'], ['harvest', sum(x.harvest, cutSet ? forOrders : (r) => r.suggested), cutSet ? 'trays to cut for orders' : 'trays to harvest'], ['deliver', x.deliver.length, 'deliveries']]
          return (
            <button key={d} type="button" className={d === day ? 'on' : ''} aria-pressed={d === day} onClick={() => setDay(d)} title={back ? `${fmtLong(d)}, in the past` : c.filter((i) => i[1]).map((i) => `${i[1]} ${i[2]}`).join(', ') || 'Nothing planned'}>
              <span>{d === today ? 'Today' : fmt(d, { weekday: 'short' })}</span><b>{fmt(d, { day: 'numeric' })}</b>
              <i>{c.map(([k, v]) => v > 0 && <em key={k} className={`tone-${k}`}><Icon name={k} />{v}</em>)}</i>
            </button>
          )
        })}
        {back && <button type="button" className="turn" onClick={toToday}><Icon name="today" />Today</button>}
      </div>

      {past && <p className="past-note"><Icon name="history" /><span><b>This is the past: {daysBetween(day, today) === 1 ? 'yesterday' : `${daysBetween(day, today)} days ago`}.</b> What was recorded that day.</span><button type="button" className="textlink" onClick={toToday}>Back to today</button></p>}
      {past && <PastDay day={day} onOpen={setOpen} onMove={setMoving} />}

      {!past && (soak.length > 0 || uncover.length > 0 || (now && (noPrice.length > 0 || estimates.length > 0 || plan.missing?.rota_anchor))) && (
        <ul className="hints">
          {soak.length > 0 && <li><Icon name="drop" /><span><b>Soak {now ? 'tonight' : 'this evening'}</b> {soak.map((r) => `${shortName(r.crop_name)}${r.seed_g ? ` ${grams(r.seed_g)}` : ''}`).join(', ')}</span></li>}
          {uncover.length > 0 && <li><Icon name="today" /><span><b>Into the light</b> {uncover.map((g) => `${shortName(g.crop_name)} × ${g.trays_remaining}`).join(', ')}</span></li>}
          {now && noPrice.length > 0 && <li className="warn"><Icon name="tag" /><span><b>Orders with no price</b> {toPrice.slice(0, 3).map((o) => <button key={o.id} type="button" className="hint-do" onClick={() => setOpen({ order: o.id })}>{o.customer_name}, {fmtDay(o.delivery_date)}</button>)}{toPrice.length > 3 && `and ${toPrice.length - 3} more`}</span></li>}
          {now && estimates.length > 0 && <li className="warn"><Icon name="note" /><span><b>Estimates to confirm</b> {some(estimates.map((o) => `${o.customer_name} ${fmtDay(o.delivery_date)}`))}</span><Link to="/orders">Orders</Link></li>}
        </ul>
      )}

      {!past && <BreakBanner from={day} to={now ? addDays(day, 13) : day} />}
      {now && <HeldTrays onOpen={(p) => { const t = shelf.rows.find((r) => r.ids.includes(p.id)); if (t) setOpen({ tray: t }) }} />}
      {!past && loading && <Wait res={loading} />}
      {!past && !loading && (
        <div className="lanes">
          <Lane tone="sow" icon="sow" title="Sow" n={plural(sum(D.sow, (r) => r.trays), 'tray')} count={D.sow.length} none={now ? 'Nothing to sow' : 'No sowing'}
            all={now && D.sow.length > 1 && <Btn className="small" kind="tone" icon="check" onClick={async () => { if (await sowRows(D.sow.map((r) => [r, typed[keyOf(r)]]))) setTyped({}) }}>All sown</Btn>}
            note={moved('sow') && <Moved kind="sow" day={day} />}
            more={dropped.length > 0 && <ul className="rows lane-left">{dropped.map((r) => <li key={r.plan_days.join()}><span className="grow">Not sowing {plural(r.trays, 'tray')} of {shortName(r.crop_name)}</span><button type="button" className="textlink" onClick={() => tryTo(() => resetSow(r))}>Put back</button></li>)}</ul>}
            extra={<><button type="button" className="lane-add" onClick={() => add('sow', { day })}><Icon name="plus" />Sow something else</button>{moveBtn('sow')}</>}>
            {D.sow.map((r) => <SowRow key={keyOf(r)} r={r} now={now} st={typed[keyOf(r)]} onChange={setRow(r)} />)}
          </Lane>

          <Lane tone="harvest" icon="harvest" title="Harvest" n={cutSet ? `${num(sum(wanted, forOrders))} for orders` : plural(sum(wanted, (i) => i.suggested), 'tray')} count={wanted.length} none={noCut}
            note={moved('harvest') && <Moved kind="harvest" day={day} />}
            more={(kept.length > 0 || lastDay.length > 0 || spare.length > 0 || noneLeft.length > 0 || inTrial.length > 0 || free.total > 0) && <>
              {inTrial.length > 0 && <p className="lane-moved">Trial trays: weigh each way under <Link to="/crops/trials">Trials</Link> ({inTrial.map((t) => t.title).join('; ')})</p>}
              {noneLeft.length > 0 && <p className="lane-short"><Icon name="alert" /><span><b>None ready</b> {noneLeft.map((i) => `${shortName(i.crop_name)} (${plural(i.short, 'tray')} needed)`).join(', ')}</span></p>}
              {kept.length > 0 && <p className="lane-moved">Kept for moved deliveries: {kept.map((i) => `${plural(i.kept, 'tray')} of ${shortName(i.crop_name)}`).join(', ')}</p>}
              {cutSet && free.total > 0 && <p className="muted lane-stock"><b>{plural(free.total, 'other ready tray')}</b>{free.words && `: ${free.words}`}. {free.held ? `${free.held} of them are held for later orders.` : 'None are held for later orders.'}</p>}
              {lastDay.length > 0 && <><p className="lane-moved"><b>Last cutting day, not ordered ({sum(lastDay, (i) => i.suggested)})</b></p><ul className="rows">{lastDay.map(cutRow)}</ul></>}
              {spare.length > 0 && <More label={`Ready, can wait (${sum(spare, (i) => i.available)})`}><ul className="rows">{spare.map(cutRow)}</ul></More>}
            </>}>
            {wanted.map(cutRow)}
          </Lane>

          <Lane tone="deliver" icon="deliver" title="Deliver" n={toGo.length ? plural(toGo.length, 'order') : 'all done'} count={D.deliver.length} none="No deliveries"
            all={now && ready.length > 1 && <Btn className="small" kind="tone" icon="check" onClick={() => deliver(ready)}>All done</Btn>}
            extra={<><button type="button" className="lane-add" onClick={() => add('order', { day })}><Icon name="plus" />Add an order</button>{moveBtn('deliver')}{D.deliver.length > 0 && <Link className="lane-add end" to={`/orders/pack?day=${day}`}><Icon name="box" />Packing list</Link>}</>}>
            {D.deliver.map((o) => (
              <li key={o.id} className={`drop${gone(o) || o.missed_at ? ' done' : ''}`}>
                <button type="button" className="rowhit" onClick={() => setOpen({ order: o.id })}>
                  <OrderArt o={o} />
                  <span className="grow"><b>{o.customer_name}</b><small>{o.is_estimate ? 'Estimate · ' : ''}{o.greens_cut && !gone(o) ? 'Greens cut already · ' : ''}{o.shop_stock ? 'Shop drop · ' : ''}{o.delivery_date < today && !gone(o) ? `From ${fmtDay(o.delivery_date)} · ` : o.moved_from ? `Moved from ${midDay(o.moved_from)} · ` : ''}{orderWords(o)}</small></span>
                  <span className="mono">{o.shop_stock ? '' : money(o.total)}</span>
                </button>
                {now && o.missed_at ? <Tag tone="bad" icon="alert">Missed</Tag> : now && (gone(o) ? <span className="tick tone-deliver on" title="Delivered"><Icon name="check" label="Delivered" /></span> : <Tick tone="deliver" label={`${o.customer_name}: delivered`} disabled={o.status === 'draft' && !o.shop_stock} onDo={() => deliver([o])} />)}
                {movable(o) && <div className="sow-links">
                  {now && (o.status === 'confirmed' || toLeave(o)) && <button type="button" onClick={() => setHand(o.id)}><Icon name="edit" />Short or missed</button>}
                  <button type="button" aria-label={`Move ${o.customer_name} to another day`} onClick={() => setMoving(o.id)}><Icon name="calendar" />Move</button>
                </div>}
              </li>
            ))}
          </Lane>

          {now && (
            <Lane tone="money" icon="paid" title="Get paid" n={due.length ? money(sum(due, (o) => o.owed)) : ''} count={due.length} none="Nobody is late"
              extra={later.length > 0 && <Link className="lane-add" to="/money/owed">{money(sum(later, (o) => o.owed))} not due yet</Link>}>
              {due.map((o) => (
                <li key={o.customer_id}>
                  <button type="button" className="rowhit" title="Choose which ones were paid" onClick={() => setOpen({ owed: o })}>
                    <span className="grow"><b>{o.name}</b><small>{o.overdue > 0 ? `${plural(o.overdue, 'day')} late` : 'Due today'} · {plural(o.rows.length, 'order')} · {HOW.find(([k]) => k === o.method)?.[1].toLowerCase()}</small></span>
                    <span className="mono">{money(o.owed)}</span>
                  </button>
                  <Tick tone="money" label={`${o.name}: paid ${money(o.owed)}`} onDo={() => pay(o)} />
                </li>
              ))}
            </Lane>
          )}
        </div>
      )}
      {move && <MoveDay kind={move} day={day} onClose={() => setMove(null)} />}
      {orders.filter((o) => o.id === moving).map((o) => <MoveOrder key={o.id} o={o} onClose={() => setMoving(null)} />)}
      {open?.order && <OrderPanel id={open.order} onClose={() => setOpen(null)} />}
      {orders.filter((o) => o.id === hand).map((o) => <Handover key={o.id} o={o} onClose={() => setHand(null)} />)}
      {open?.owed && <PickPaid o={open.owed} onClose={() => setOpen(null)} />}
      {open?.tray && <TrayPanel g={open.tray.g} planned={open.tray.planned} onClose={() => setOpen(null)} />}
    </>
  )
}

/** The punnets in an order: the picture is the first product's. */
export function OrderArt({ o, size = 44 }) {
  const products = useResource(keys.products).data?.items ?? NONE
  const first = o.lines?.[0]
  const p = products.find((x) => x.id === first?.product_id)
  return <ProductArt crops={p?.crops ?? (first?.crop_id ? [{ crop_id: first.crop_id }] : [])} size={size} />
}

function Lane({ tone, icon, title, n, count, none, all, extra, more, note, children }) {
  return (
    <section className={`lane tone-${tone}${count || more || note ? '' : ' quiet'}`}>
      <header><span className="lane-i"><Icon name={icon} /></span><h2>{title}</h2>{count > 0 && <span className="lane-n">{n}</span>}<span className="lane-do">{all}</span></header>
      {note && <div className="lane-note">{note}</div>}
      {count > 0 ? <ul className="rows">{children}</ul> : <p className="lane-none">{none}</p>}
      {more && <div className="lane-more">{more}</div>}
      {extra && <footer>{extra}</footer>}
    </section>
  )
}

/**
 * The ready trays this day's orders do not take: how many of them the plan is holding for later orders, and their normal ready dates
 * ("36 normally ready by Thu 10 Dec, 18 not until Fri 11 Dec").
 */
function freeStock(days, shelf, day) {
  const items = days.find((d) => d.date === day)?.items ?? NONE
  const due = new Map(shelf.flatMap((r) => r.parts.map((p) => [p.id, r.due])))
  const later = new Map()                                                      // planting id -> trays of it ordered for a later day
  for (const d of days) if (d.date > day) for (const i of d.items) for (const p of cutParts(i)) later.set(p.planting_id, (later.get(p.planting_id) ?? 0) + p.ordered)
  const by = new Map()
  let held = 0
  for (const i of items) {
    for (const p of cutParts(i)) {
      const n = p.available - p.ordered, d = due.get(p.planting_id)
      if (n <= 0 || !d) continue
      held += Math.min(n, later.get(p.planting_id) ?? 0)
      const k = d <= day ? day : d
      by.set(k, (by.get(k) ?? 0) + n)
    }
  }
  const list = [...by].sort((a, b) => a[0].localeCompare(b[0]))
  return {
    total: sum(list, ([, n]) => n), held,
    words: list.map(([d, n]) => (d === day ? `${n} normally ready by ${fmtDay(d)}` : `${n} not until ${fmtDay(d)} (early if cut now)`)).join(', '),
  }
}

/** "Thursday’s orders", "today and tomorrow’s orders" */
const whose = (dates) => `${[...new Set(dates)].map((d) => (daysBetween(isoToday(), d) < 2 ? midDay(d) : fmt(d, { weekday: 'long' }))).join(' and ')}’s orders`
/** Why this many, in a few words. */
function reason(i, day, cutSet) {
  if (!cutSet) { const late = daysBetween(i.parts[0].opens_on, day); return late > 0 ? `${plural(late, 'day')} past ready` : `day ${daysBetween(i.parts[0].sown_on, day)}` }
  const why = i.deliveries.length ? `for ${whose(i.deliveries)}` : ''
  if (i.needed === null) return `${why}, grams per tray not set`
  if (i.short > 0) return `${i.needed} needed, ${i.short} short`
  if (i.suggested && i.last_day && i.spare) return forOrders(i) ? `${forOrders(i)} ${why}, ${i.spare} more on their last day` : 'last day, none ordered'
  if (i.harvested) return `${i.harvested} cut already`
  return why
}

/**
 * One crop on one harvest day: how many trays of it, and why. Change the number or type the weight if you like (of all the trays, or of one;
 * "each tray" opens a box for every tray), then tick. The tick works without a weight.
 */
function HarvestRow({ i, day, cutSet, shelf, onOpen }) {
  const [w, setW] = useState('')
  const [n, setN] = useState(i.suggested)
  const [of, setOf] = useState(null)                               // how many trays were weighed; null = all of them
  const weighed = of && of < Number(n) ? of : Number(n) || 0       // never more than are harvested, whatever the stepper says
  const now = day === isoToday(), name = shortName(i.crop_name)
  const about = i.g_per_tray && n > 0 ? Math.round(i.g_per_tray * n) : null
  const cutting = new Set(i.parts.filter((p) => p.trays > 0).map((p) => p.planting_id))
  const early = shelf.filter((r) => r.due > day && r.ids.some((id) => cutting.has(id))).map((r) => r.due).sort()[0]       // cut before its normal ready date
  return (
    <li className={now ? 'cut' : ''}>
      <button type="button" className="rowhit" onClick={onOpen}>
        <CropArt id={i.crop_id} />
        <span className="grow"><b>{name}</b><small>{[`${i.suggested && i.suggested < i.available ? `${i.suggested} of ` : ''}${plural(i.available, 'tray')}`, reason(i, day, cutSet), early && `early: normally ready ${fmtDay(early)}`].filter(Boolean).join(' · ')}{about && !now ? ` · about ${grams(about)}` : ''}</small></span>
        {!now && i.suggested > 0 && <span className="qty"><b>{i.suggested}</b>{i.suggested === 1 ? 'tray' : 'trays'}</span>}
      </button>
      {now && <span className="cut-do">
        <Stepper small value={n} min={0} max={i.available} label={`trays of ${name} to harvest`} onChange={setN} />
        <span className="weigh" title="Weight, if you have it"><input type="number" inputMode="decimal" min="0" placeholder={about ? `${about} g` : 'g'} aria-label={`Weight of ${name} in grams`} value={w} onChange={(e) => setW(e.target.value)} />
          {w !== '' && n > 1 && <select aria-label="How many trays that is the weight of" value={weighed} onChange={(e) => (e.target.value === 'each' ? onOpen() : setOf(Number(e.target.value)))}><option value={n}>all {n}</option><option value={1}>1 tray</option><option value="each">each tray…</option></select>}</span>
        <Tick tone="harvest" label={`${name}: ${plural(Number(n) || 0, 'tray')} harvested`} disabled={!(n > 0)} onDo={() => harvest({ crop_name: i.crop_name, ids: i.parts.map((p) => p.planting_id) }, { trays: n, weight: numOrNull(w), weighed })} />
      </span>}
    </li>
  )
}
