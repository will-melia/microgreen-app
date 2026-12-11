import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { HOW, deliver, orderWords, outcome, pay, resetSow, useOwed, useShelf, useSowPlan } from './actions.jsx'
import { batchState, batchesOn, cutParts, forOrders, plannedTray } from './planned.js'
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
import { NONE, addDays, daysBetween, fmt, fmtDay, fmtLong, grams, isoToday, midDay, money, money0, num, numOrNull, plural, sum, gone, toLeave, groupBy } from './lib.js'
import { WeekTag, useTags } from './WeekTag.jsx'
import './Today.css'

// Everything there is to do, in one look: sow, harvest, deliver, get paid. One tap does it, Undo puts it back. Tap another day to see what is coming, or go back over the last 7 days.
export default function Today() {
  const today = isoToday()
  const [query] = useSearchParams()                                // /today?day=2026-12-14, from a day on the Home page
  const asked = query.get('day')
  const [day, setDay] = useState(asked && /^\d{4}-\d\d-\d\d$/.test(asked) && asked >= addDays(today, -7) && asked <= addDays(today, 6) ? asked : today)
  const [open, setOpen] = useState(null)                           // { order }, { tray } or { owed }
  const [hand, setHand] = useState(null)                           // the order being recorded as short or missed
  const [move, setMove] = useState(null)                           // 'sow', 'harvest' or 'deliver': change the day of the one shown
  const [moving, setMoving] = useState(null)                       // the one order being moved to another day
  const [typed, setTyped] = useState({})                           // what has been changed on each row to sow
  const [cutTyped, setCutTyped] = useState({})                     // the same for each row to cut, so "All cut" uses it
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
    harvest: (cutDays.find((x) => x.date === d)?.items ?? NONE).filter((i) => i.suggested > 0 || i.part_g > 0),
    deliver: orders.filter((o) => (o.status !== 'cancelled' || o.missed_at) && !o.shop_bill_for && (o.delivery_date === d || (d === today && o.delivery_date < d && (o.status === 'confirmed' || toLeave(o))))),
  })
  const D = on(day)
  // the harvest of this day, in three kinds that are never added together: trays the orders need, trays that are only on their last cutting day, and
  // ready trays that can wait. Plus what there is not enough of. Nothing at all on a day you do not harvest on.
  const cutDay = cutDays.find((x) => x.date === day), nextCut = cutDays.find((x) => x.date > day && x.items.some((i) => forOrders(i) > 0 || i.part_g > 0))
  const items = cutDay?.items ?? NONE
  // each row's number is what the orders take, so it follows the deliveries. Trays only there for their last day are listed apart
  const wanted = !cutSet ? D.harvest : D.harvest.filter((i) => forOrders(i) > 0 || i.part_g > 0 || i.needed === null)
    .map((i) => (i.needed === null ? i : { ...i, suggested: forOrders(i), spare: 0, parts: cutParts(i).map((p) => ({ ...p, trays: p.ordered })) }))
  const lastDay = !cutSet ? NONE : D.harvest.filter((i) => i.needed !== null && i.spare > 0)
    .map((i) => ({ ...i, suggested: i.spare, deliveries: NONE, needed: 0, short: 0, harvested: 0, part_g: 0, parts: cutParts(i).map((p) => ({ ...p, trays: p.trays - p.ordered, part_g: 0 })) }))
  const kept = items.filter((i) => i.kept > 0)
  // once every order it was for has gone, there is nothing left to say about it
  const waiting = (i) => !i.deliveries.length || orders.some((o) => i.deliveries.includes(o.delivery_date) && !gone(o) && o.status !== 'cancelled')
  const spare = items.filter((i) => !i.suggested && !i.part_g && i.available > 0), noneLeft = cutSet ? items.filter((i) => !i.available && i.short > 0 && waiting(i)) : NONE
  const noCut = !cutSet ? 'Nothing is ready' : !cutDay ? (nextCut ? `No harvest day. Next for orders ${midDay(nextCut.date)}` : 'No harvest day') : items.some((i) => i.harvested > 0 || i.snipped_g > 0) && !items.some((i) => i.short > 0) ? 'Orders are cut' : now ? 'No orders need cutting today' : `No orders to cut ${midDay(day)}`
  const onShelf = [...new Map(shelf.rows.map((r) => [r.crop_id, r.crop_name]))].sort((a, b) => a[1].localeCompare(b[1]))
  const openBatch = (g) => setOpen({ tray: { g } })
  const cutKey = (i) => `${day}|${i.crop_id}|${i.suggested}|${i.available}|${i.part_g}`
  const cutRow = (i) => <HarvestRow key={cutKey(i)} st={cutTyped[cutKey(i)]} onChange={(patch) => setCutTyped((all) => ({ ...all, [cutKey(i)]: { ...all[cutKey(i)], ...patch } }))} i={i} day={day} cutSet={cutSet} shelf={shelf.rows} onOpen={() => { const t = plannedTray(shelf.rows, i, day); if (t) setOpen({ tray: t }) }} />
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
  const cutIds = new Set((cutDay?.items ?? NONE).filter((i) => i.suggested > 0 || i.part_g > 0).flatMap((i) => i.parts.filter((p) => p.trays > 0 || p.part_g > 0).map((p) => p.planting_id)))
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
          const c = back ? [] : [['sow', sum(x.sow, (r) => r.trays), 'trays to sow'], ['harvest', sum(x.harvest, cutSet ? (r) => forOrders(r) || (r.part_g > 0 ? 1 : 0) : (r) => r.suggested), cutSet ? 'trays to cut for orders' : 'trays to harvest'], ['deliver', x.deliver.length, 'deliveries']]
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

      {!past && (soak.length > 0 || uncover.length > 0 || (now && (noPrice.length > 0 || estimates.length > 0 || plan.uncovered?.length > 0 || plan.missing?.rota_anchor))) && (
        <ul className="hints">
          {soak.length > 0 && <li><Icon name="drop" /><span><b>Soak {now ? 'tonight' : 'this evening'}</b> {soak.map((r) => `${shortName(r.crop_name)}${r.seed_g ? ` ${grams(r.seed_g)}` : ''}`).join(', ')}</span></li>}
          {uncover.length > 0 && <li><Icon name="today" /><span><b>Into the light</b> {uncover.map((g) => `${shortName(g.crop_name)} × ${g.trays_remaining}`).join(', ')}</span></li>}
          {now && plan.uncovered?.length > 0 && <li className="warn"><Icon name="alert" /><span><b>Not enough growing</b> {some([...groupBy(plan.uncovered, (u) => u.crop_name)].map(([name, list]) => `${shortName(name)} for ${[...new Set(list.flatMap((u) => u.deliveries))].sort().map(fmtDay).join(' and ')}`))}</span><Link to="/trays/to-sow">See</Link></li>}
          {now && noPrice.length > 0 && <li className="warn"><Icon name="tag" /><span><b>Orders with no price</b> {toPrice.slice(0, 3).map((o) => <button key={o.id} type="button" className="hint-do" onClick={() => setOpen({ order: o.id })}>{o.customer_name}, {fmtDay(o.delivery_date)}</button>)}{toPrice.length > 3 && `and ${toPrice.length - 3} more`}</span></li>}
          {now && estimates.length > 0 && <li className="warn"><Icon name="note" /><span><b>Estimates to confirm</b> {some(estimates.map((o) => `${o.customer_name} ${fmtDay(o.delivery_date)}`))}</span><Link to="/orders">Orders</Link></li>}
        </ul>
      )}

      {!past && <BreakBanner from={day} to={now ? addDays(day, 13) : day} />}
      {now && <HeldTrays onOpen={(p) => { const t = shelf.rows.find((r) => r.ids.includes(p.id)); if (t) setOpen({ tray: { g: t } }) }} />}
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

          <Lane tone="harvest" icon="harvest" title="Harvest" all={now && wanted.filter(canCut).length > 1 && <Btn className="small" kind="tone" icon="check" onClick={async () => { for (const i of wanted.filter(canCut)) if (!(await recordCut(i, cutTyped[cutKey(i)]))) break }}>All cut</Btn>} n={cutSet ? [sum(wanted, forOrders) > 0 && `${num(sum(wanted, forOrders))}\u00a0for\u00a0orders`, wanted.some((i) => i.part_g > 0) && `${wanted.filter((i) => i.part_g > 0).length}\u00a0to\u00a0snip`].filter(Boolean).join(' · ') : plural(sum(wanted, (i) => i.suggested), 'tray')} count={wanted.length} none={noCut}
            note={(moved('harvest') || (!now && cutDay)) && <>{moved('harvest') && <Moved kind="harvest" day={day} />}{!now && cutDay && <p>A forecast: it counts on the cuts planned before {midDay(day)} happening.</p>}</>}
            more={(kept.length > 0 || lastDay.length > 0 || spare.length > 0 || noneLeft.length > 0 || inTrial.length > 0 || onShelf.length > 0) && <>
              {inTrial.length > 0 && <p className="lane-moved">Trial trays: weigh each way under <Link to="/crops/trials">Trials</Link> ({inTrial.map((t) => t.title).join('; ')})</p>}
              {noneLeft.map((i) => (
                <div key={i.crop_id} className="lane-gap">
                  <p className="lane-short"><Icon name="alert" /><span><b>{shortName(i.crop_name)}: no tray to cut {now ? 'today' : midDay(day)}</b>{i.g_per_tray ? ` Orders need ${grams(i.grams_needed)}; a tray gives about ${grams(i.g_per_tray)}.` : ` ${plural(i.short, 'tray')} needed.`}</span></p>
                  <Batches list={batchesOn(shelf.rows, i.crop_id, day)} day={day} onOpen={openBatch} />
                </div>
              ))}
              {kept.length > 0 && <p className="lane-moved">Kept for moved deliveries: {kept.map((i) => `${plural(i.kept, 'tray')} of ${shortName(i.crop_name)}`).join(', ')}</p>}
              {lastDay.length > 0 && <><p className="lane-moved"><b>Last cutting day, not ordered ({sum(lastDay, (i) => i.suggested)})</b></p><ul className="rows">{lastDay.map(cutRow)}</ul></>}
              {spare.length > 0 && <More label={`Ready, can wait (${sum(spare, (i) => i.available)})`}><ul className="rows">{spare.map(cutRow)}</ul></More>}
              {onShelf.length > 0 && <More label="Every batch: what is ready and what is not">
                {onShelf.map(([id, name]) => <div key={id} className="batch-crop"><b>{shortName(name)}</b><Batches list={batchesOn(shelf.rows, id, day)} day={day} onOpen={openBatch} /></div>)}
              </More>}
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
      <header><span className="lane-i"><Icon name={icon} /></span><span className="lane-t"><h2>{title}</h2>{count > 0 && <span className="lane-n">{n}</span>}</span><span className="lane-do">{all}</span></header>
      {note && <div className="lane-note">{note}</div>}
      {count > 0 ? <ul className="rows">{children}</ul> : <p className="lane-none">{none}</p>}
      {more && <div className="lane-more">{more}</div>}
      {extra && <footer>{extra}</footer>}
    </section>
  )
}

/** Batches of one crop, one line each: when it was sown, how many trays, and whether it is ready. */
function Batches({ list, day, onOpen }) {
  const tagFor = useTags()
  return (
    <ul className="batches">
      {list.map((b) => {
        const st = batchState(b, day, isoToday())
        return (
          <li key={b.sown}><button type="button" onClick={() => onOpen(b.row)}>
            <WeekTag tag={tagFor(b.row.crop_id, b.sown, b.due)} />
            <span>Sown {fmtDay(b.sown)} · {plural(b.left || b.onShelf, 'tray')}{b.snipped > 0 && b.left > 0 ? `, ${grams(b.snipped)} cut from one` : ''}</span>
            <em className={st.tone}>{st.label}</em>
            {st.more && <small>{st.more}</small>}
          </button></li>
        )
      })}
    </ul>
  )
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

/** A planned cut as it stands on screen: what was changed or typed, else what the plan says. */
function cutValues(i, st = {}) {
  const n = st.n ?? i.suggested, of = st.of ?? null
  return { n, w: st.w ?? '', of, snip: st.snip ?? (i.part_g > 0 ? i.part_g : ''), weighed: of && of < Number(n) ? of : Number(n) || 0 }       // never more weighed than harvested
}
const canCut = (i) => i.suggested > 0 || i.part_g > 0
function recordCut(i, st) {
  const { n, w, snip, weighed } = cutValues(i, st)
  if (!(n > 0) && !(Number(snip) > 0)) return true
  return outcome({ crop_name: i.crop_name, ids: i.parts.map((p) => p.planting_id) }, {
    harvested: n > 0 ? { trays: n, weight: numOrNull(w), weighed } : null,
    snips: Number(snip) > 0 ? [{ planting_id: i.parts.find((p) => p.part_g > 0).planting_id, grams: Number(snip) }] : NONE,
  })
}

/**
 * One crop on one harvest day: how many trays of it, and why. Change the number or type the weight if you like (of all the trays, or of one;
 * "each tray" opens a box for every tray), then tick. The tick works without a weight.
 */
function HarvestRow({ i, day, cutSet, shelf, onOpen, st, onChange }) {
  const { n, w, snip, weighed } = cutValues(i, st)
  const setN = (v) => onChange({ n: v }), setW = (v) => onChange({ w: v }), setOf = (v) => onChange({ of: v }), setSnip = (v) => onChange({ snip: v })
  const snipOnly = i.part_g > 0 && !i.suggested
  const now = day === isoToday(), name = shortName(i.crop_name)
  const about = i.g_per_tray && n > 0 ? Math.round(i.g_per_tray * n) : null
  const tagFor = useTags()
  // which batches to take them from (oldest first), and which of those are not fully grown yet
  const from = [...groupBy(i.parts.filter((p) => (i.suggested > 0 || i.part_g > 0 ? p.trays > 0 || p.part_g > 0 : p.available > 0)), (p) => p.sown_on)].map(([sown, ps]) => {
    const row = shelf.find((r) => ps.some((p) => r.ids.includes(p.planting_id))), due = row?.due
    return { sown, tag: tagFor(i.crop_id, sown, due), had: row?.snipped ?? 0, take: sum(ps, (p) => p.trays), snip: sum(ps, (p) => p.part_g ?? 0), there: sum(i.parts.filter((p) => p.sown_on === sown), (p) => p.available), early: due && due > day ? due : null }
  })
  const record = () => recordCut(i, st)
  const had = sum(from, (b) => (b.take > 0 ? b.had : 0))     // grams already snipped from a tray being finished: the app adds them to its weight
  return (
    <li className={now ? 'cut' : ''}>
      <button type="button" className="rowhit" onClick={onOpen}>
        <CropArt id={i.crop_id} />
        <span className="grow"><b>{name}</b><small>{[reason(i, day, cutSet), about && !now && `about ${grams(about)}`].filter(Boolean).join(' · ')}</small>
          {from.map((b) => <span key={b.sown} className="from"><WeekTag tag={b.tag} /> Sown {fmtDay(b.sown)}: {[b.take > 0 && `cut ${b.take} of ${plural(b.there, 'tray')}`, b.snip > 0 && `snip ${grams(b.snip)}, that tray stays`].filter(Boolean).join(' · ') || plural(b.there, 'tray')}{b.early && <i> · early, ready {fmtDay(b.early)}</i>}</span>)}</span>
        {!now && i.suggested > 0 && <span className="qty"><b>{i.suggested}</b>{i.suggested === 1 ? 'tray' : 'trays'}</span>}
        {!now && snipOnly && <span className="qty"><b>{grams(i.part_g)}</b>snip</span>}
      </button>
      {now && <span className="cut-do">
        {!snipOnly && <>
          <Stepper small value={n} min={0} max={i.available} label={`trays of ${name} to harvest`} onChange={setN} />
          <span className="weigh" title={had ? 'Weigh what is on the tray now: what was snipped before is added for you' : 'Weight, if you have it'}><input type="number" inputMode="decimal" min="0" placeholder={about ? `${Math.max(0, about - had)} g` : 'g'} aria-label={`Weight of ${name} in grams`} value={w} onChange={(e) => setW(e.target.value)} />
            {w !== '' && n > 1 && <select aria-label="How many trays that is the weight of" value={weighed} onChange={(e) => (e.target.value === 'each' ? onOpen() : setOf(Number(e.target.value)))}><option value={n}>all {n}</option><option value={1}>1 tray</option><option value="each">each tray…</option></select>}{had > 0 && <small>+{grams(had)} snipped</small>}</span>
        </>}
        <span className="cut-end">
          {i.part_g > 0 && <span className="weigh snip" title="Grams cut from a tray that stays"><span>{snipOnly ? 'Snip' : '+ snip'}</span><input type="number" inputMode="decimal" min="0" aria-label={`Grams of ${name} snipped`} value={snip} onChange={(e) => setSnip(e.target.value)} /> g</span>}
          <Tick tone="harvest" label={snipOnly ? `${name}: ${grams(Number(snip) || 0)} snipped` : `${name}: ${plural(Number(n) || 0, 'tray')} harvested`} disabled={!(n > 0) && !(Number(snip) > 0)} onDo={record} />
        </span>
      </span>}
    </li>
  )
}
