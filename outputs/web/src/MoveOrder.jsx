import { useState } from 'react'
import { shortName } from './art/art.jsx'
import { api } from './auth.jsx'
import { CHANGES, invalidate } from './data.jsx'
import { Btn, Err, Sheet, toast, useSave } from './kit.jsx'
import { addDays, dayName, fmtDay, isoToday, midDay, money, plural, sum } from './lib.js'
import { saveOnce, undoSave } from './once.js'

/** There is a delivery to move: not a shop's bill, not a drop already counted, and not cancelled (a missed stop can go again). */
export const canMove = (o) => !o.shop_bill_for && (o.status !== 'cancelled' || !!o.missed_at) && !(o.shop_stock && o.lines.some((l) => l.shop_sold != null))

const refresh = () => invalidate(...new Set([...CHANGES.orders, ...CHANGES.trays]))
const noHarvest = (harvestOn) => harvestOn < isoToday()

/**
 * One customer's delivery to today or later, from any day, and its harvest with it. If the harvest for the old day is already written down,
 * it asks first whether you still have those greens.
 */
export default function MoveOrder({ o, onClose }) {
  const today = isoToday()
  const waiting = (o.status === 'confirmed' || o.status === 'draft') && !o.shop_left       // still to go, so its own day is not a move
  const days = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => addDays(today, i)).filter((d) => !(waiting && d === o.delivery_date))
  const [q, setQ] = useState(null)                                  // { to, cut, cut_on, harvest_on } once there is something to ask
  const [run, busy, err] = useSave()

  const move = async (to, greens, harvestOn) => {
    const r = await saveOnce(`/api/orders/${o.id}/move`, { to, greens })
    refresh()
    const also = greens === 'keep' ? ', greens kept' : noHarvest(harvestOn) ? '. There is no harvest day before then, so move a harvest too' : ', harvest too'
    toast(`${o.customer_name}: delivery moved to ${midDay(to)}${also}`, { undo: async () => { try { await undoSave(r.key) } finally { refresh() } } })
    onClose()
  }
  const pick = (to) => to >= today && !busy && run(async () => {
    const r = await api(`/api/orders/${o.id}/move?to=${to}`)
    if (!r.ok) throw new Error(r.error || 'Could not check that day.')
    if (r.cut.length) setQ({ to, ...r })
    else await move(to, undefined, r.harvest_on)
  })
  const back = q ? sum(q.cut, (x) => x.back) : 0

  return (
    <Sheet tone="deliver" title="Move delivery" sub={`${o.customer_name} · ${fmtDay(o.delivery_date)}`} onClose={onClose}>
      {!q && <>
        <p><b>Move to</b></p>
        <div className="chips" role="group" aria-label="Move to">
          {days.map((d) => <button key={d} type="button" title={fmtDay(d)} disabled={busy} onClick={() => pick(d)}>{dayName(d)}</button>)}
          <label className="chip-date" title="Another day"><span>Other</span><input type="date" aria-label="Another day" min={today} onChange={(e) => pick(e.target.value)} /></label>
        </div>
        <p className="muted">Only this delivery. Its harvest moves with it.{o.amount_paid > 0 ? ` The ${money(o.amount_paid)} recorded as paid stays on it.` : ''}</p>
      </>}
      {q && <>
        <p>The harvest for this is already written down on {fmtDay(q.cut_on)}:</p>
        <ul className="rows">{q.cut.map((x) => <li key={x.crop_id}><span className="grow"><b>{shortName(x.crop_name)}</b><small>{plural(x.trays, 'tray')} cut that day{x.back && x.back < x.trays ? `, ${x.back} of them for this order` : ''}</small></span></li>)}</ul>
        <p><b>Do you still have the greens for {midDay(q.to)}?</b></p>
        <Btn kind="tone" icon="check" busy={busy} onClick={() => run(() => move(q.to, 'keep', q.harvest_on))}>Yes, send those</Btn>
        <p className="muted">Nothing more to cut for this order.</p>
        <Btn icon="harvest" busy={busy} onClick={() => run(() => move(q.to, 'back', q.harvest_on))}>No, harvest again</Btn>
        <p className="muted">{back ? `${plural(back, 'tray')} ${back === 1 ? 'goes' : 'go'} back on the shelf.` : 'No whole tray goes back: they were weighed, or other orders needed them.'} {noHarvest(q.harvest_on) ? 'There is no harvest day before then, so move a harvest too.' : `It goes on the harvest list for ${midDay(q.harvest_on)}.`}</p>
        <div><button type="button" className="textlink" onClick={() => setQ(null)}>Choose another day</button></div>
      </>}
      <Err msg={err} />
    </Sheet>
  )
}
