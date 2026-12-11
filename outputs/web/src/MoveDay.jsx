import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useSowPlan } from './actions.jsx'
import { moveOrders, moveWeekday, moveWork, useDayMoves, usualDays } from './days.js'
import { keys, useResource } from './data.jsx'
import { Btn, Chips, Seg, Sheet, Switch } from './kit.jsx'
import { DAY_LONG, NONE, WEEKDAYS, addDays, dayName, fmtDay, isoDow, isoToday, midDay } from './lib.js'

const TITLE = { sow: 'sowing', harvest: 'harvest', deliver: 'deliveries' }
const VERB = { sow: 'sow', harvest: 'harvest', deliver: 'deliver' }
const KEEPS = {
  sow: 'Crops that have this as their own sowing day move too.',
  harvest: 'Trays already growing are cut on the new day.',
  deliver: 'Standing orders on this day move too. Orders you typed in stay where they are.',
}

/** The orders to deliver on a day (today also takes any that are overdue). */
export const toDeliver = (orders, day) => orders.filter((o) => (o.status === 'confirmed' || o.status === 'draft') && !o.shop_left
  && (o.delivery_date === day || (day === isoToday() && o.delivery_date < day && o.status === 'confirmed')))

/**
 * Change when something happens. kind = 'sow', 'harvest' or 'deliver'. With a `day` it is moved just this once, or every week from now on;
 * without one (Setup) only the every-week change is offered.
 */
export default function MoveDay({ kind, day, onClose }) {
  const [every, setEvery] = useState(!day)
  return (
    <Sheet tone={kind} title={day ? `Move ${fmtDay(day)}’s ${TITLE[kind]}` : `Move a ${kind === 'sow' ? 'sowing' : kind === 'harvest' ? 'harvest' : 'delivery'} day`} onClose={onClose}>
      {day && <Seg label="How often" value={every} onChange={setEvery} options={[[false, 'Just this once'], [true, 'Every week']]} />}
      {every ? <Weekly kind={kind} day={day} onClose={onClose} /> : <Once kind={kind} day={day} onClose={onClose} />}
    </Sheet>
  )
}

function Once({ kind, day, onClose }) {
  const moves = useDayMoves(), plan = useSowPlan()
  const cut = useResource(keys.harvestPlan).data
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const list = kind === 'deliver' ? toDeliver(orders, day) : NONE
  const [off, setOff] = useState({})
  const picked = list.filter((o) => !off[o.id])
  const froms = kind === 'deliver' ? NONE : usualDays(kind, day, moves, { rows: plan.rows, cutting: cut?.cutting_days })
  const today = isoToday()
  const nothing = kind === 'deliver' ? !picked.length : !froms.length
  const go = async (to) => {
    if (!to || to === day || to < today) return
    let note = ''
    if (kind === 'harvest') {
      const early = (cut?.days.find((d) => d.date === day)?.deliveries ?? []).filter((d) => d < to)
      if (early.length) note = `. ${fmtDay(early[0])}’s orders go out before that, so move those too or harvest earlier`
    }
    if (kind === 'deliver' && cut?.cutting_days.length && !cut.days.some((d) => d.date >= today && d.date <= to)) note = '. There is no harvest day before then, so move a harvest too'
    const ok = kind === 'deliver' ? await moveOrders(picked, to, note) : await moveWork(kind, froms, to, moves, note)
    if (ok) onClose()
  }
  return (
    <>
      {kind === 'deliver' && list.length > 1 && <ul className="rows">{list.map((o) => <li key={o.id}><span className="grow">{o.customer_name}</span><Switch on={!off[o.id]} onChange={(on) => setOff({ ...off, [o.id]: !on })} /></li>)}</ul>}
      {nothing ? <p className="muted">{kind === 'deliver' && list.length ? 'Choose at least one delivery.' : 'Nothing on this day to move.'}</p> : <>
        <p><b>Move to</b></p>
        <div className="chips" role="group" aria-label="Move to">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => addDays(today, i)).filter((d) => d !== day).map((d) => <button key={d} type="button" title={fmtDay(d)} onClick={() => go(d)}>{dayName(d)}</button>)}
          <label className="chip-date" title="Another day"><span>Other</span><input type="date" aria-label="Another day" min={today} max={kind === 'deliver' ? undefined : addDays(day, 14)} onChange={(e) => go(e.target.value)} /></label>
        </div>
        <p className="muted">{kind === 'deliver' ? 'Only this time. Sowing already done for these orders still counts.' : `Only this time. Your usual ${VERB[kind]} days stay as they are.`}</p>
      </>}
    </>
  )
}

function Weekly({ kind, day, onClose }) {
  const settings = useResource(keys.settings).data?.settings
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const rota = useResource(keys.rota).data?.items ?? NONE
  // the weekdays that have something to move
  const used = new Set(kind === 'sow' ? [...(settings?.planting_days ?? []), ...guide.map((g) => g.sow_day).filter(Boolean)]
    : kind === 'harvest' ? (settings?.harvest_days?.length ? settings.harvest_days : settings?.delivery_days ?? [])
      : [...(settings?.delivery_days ?? []), ...rota.filter((r) => !r.valid_to || r.valid_to >= isoToday()).map((r) => r.weekday)])
  const [from, setFrom] = useState(day ? isoDow(day) : null)
  const [to, setTo] = useState(null)
  const [busy, setBusy] = useState(false)
  const go = async () => { setBusy(true); if (await moveWeekday(kind, from, to)) onClose(); else setBusy(false) }
  if (!used.size) return <p className="muted">No {VERB[kind]} days are set yet. <Link to="/setup" onClick={onClose}>Choose them in Setup</Link>.</p>
  return (
    <>
      {(!day || !used.has(from)) && <><p><b>Which day?</b></p><Chips label="Which day" value={from} onChange={(d) => { setFrom(d); setTo(null) }} options={WEEKDAYS.filter(([d]) => used.has(d))} /></>}
      {used.has(from) && <>
        <p><b>Every {DAY_LONG[from]} from now on, {VERB[kind]} on</b></p>
        <Chips label="New day" value={to} onChange={setTo} options={WEEKDAYS.filter(([d]) => d !== from)} />
        <p className="muted">{KEEPS[kind]}</p>
        <Btn kind="tone" icon="check" busy={busy} disabled={!to} onClick={go}>{to ? `Move every ${DAY_LONG[from]} to ${DAY_LONG[to]}` : 'Choose the new day'}</Btn>
      </>}
      {day && <p className="muted">To add or drop a day altogether, use <Link to="/setup" onClick={onClose}>Setup</Link>.</p>}
    </>
  )
}

/** "Moved here from Sunday · Put back" for one lane on one day. */
export function Moved({ kind, day }) {
  const moves = useDayMoves().filter((m) => m.kind === kind)
  const here = moves.filter((m) => m.to === day), away = moves.filter((m) => m.from === day)
  if (!here.length && !away.length) return null
  return (
    <>
      {here.length > 0 && <p className="lane-moved">Moved here from {here.map((m) => midDay(m.from)).join(' and ')}<button type="button" className="textlink" onClick={() => moveWork(kind, here.map((m) => m.from), null, moves)}>Put back</button></p>}
      {away.map((m) => <p key={m.from} className="lane-moved">{kind === 'sow' ? 'Sowing' : 'Harvest'} moved to {midDay(m.to)}<button type="button" className="textlink" onClick={() => moveWork(kind, [m.from], null, moves)}>Put back</button></p>)}
    </>
  )
}
