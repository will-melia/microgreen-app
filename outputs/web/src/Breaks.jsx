import { useEffect, useState } from 'react'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { CHANGES, keys, useResource, write } from './data.jsx'
import { Btn, Err, Field, More, Seg, Sheet, Switch, ask, toast, tryTo, useSave } from './kit.jsx'
import { NONE, addDays, fmtDay, groupBy, isoToday, money, plural, sum } from './lib.js'

// Time off, on the calendar: the farm closed, or one customer away. First and last day, both included. What it changes is shown before you
// save, and the rules are the server's (server/breaks.js), so every page agrees.

export const useBreaks = () => useResource(keys.breaks).data?.items ?? NONE

/** closed(day) = the farm (or this customer) has that day off for `what`, so it is not offered as a day to pick. */
export function useClosed(what = 'delivering', customerId = null) {
  const list = useBreaks()
  return (day) => list.some((b) => b[what] && day >= b.first_day && day <= b.last_day && (!b.customer_id || b.customer_id === customerId))
}

/** The first day of an empty-farm break that a tray sown then, grown by `due`, would not live through; null if none. */
export function useEmptyFarm() {
  const list = useBreaks()
  return (sown, due) => list.find((b) => b.unattended && b.last_day >= isoToday() && sown <= b.last_day && due >= b.first_day)?.first_day ?? null
}

const span = (b) => (b.first_day === b.last_day ? fmtDay(b.first_day) : `${fmtDay(b.first_day)} to ${fmtDay(b.last_day)}`)
const affected = (b) => [b.delivering && 'deliveries', b.harvesting && 'harvest', b.sowing && 'sowing'].filter(Boolean).join(', ')
export function breakTitle(b) {
  if (b.customer_id) return `${b.customer_name} away`
  if (b.unattended) return 'Farm empty'
  return `Closed: no ${affected(b).replace(/, ([^,]+)$/, ' or $1')}`
}
/** Orders still waiting for "keep it" or "cancel it". */
export const toDecide = (b) => (b.decide ?? NONE).filter((x) => x.choice === 'review')

const CHOICES = [['keep', 'Keep'], ['review', 'Decide later'], ['cancel', 'Cancel']]

/** What a break does, listed. `choices` (order id -> keep/review/cancel) can be changed for the orders agreed by hand. */
function Effects({ r, choices, onChoose }) {
  const dates = (list) => list.map((x) => `${x.customer_name} ${fmtDay(x.date)}`).join(' · ')
  const dropped = [...r.dropped, ...(r.not_made ?? NONE)].sort((a, b) => a.date.localeCompare(b.date))
  const { at_risk = NONE, cannot_grow = NONE, first_harvest = NONE } = r
  return (
    <div className="effects">
      {r.decide.length > 0 && <div className="group">
        <h3><Icon name="alert" />Agreed by hand: your call ({r.decide.length})</h3>
        <p className="muted">These are not cancelled. Until you say Keep, they are not marked delivered by themselves.</p>
        <ul className="rows">{r.decide.map((x) => <li key={x.order_id} className="decide">
          <span className="grow"><b>{x.customer_name}</b><small>{fmtDay(x.date)} · {x.why} · {money(x.total)}</small></span>
          <Seg label={`${x.customer_name} ${fmtDay(x.date)}`} value={choices[x.order_id] ?? x.choice} options={CHOICES} onChange={(v) => onChoose(x.order_id, v)} />
        </li>)}</ul>
        <p className="muted">Cancel stays cancelled even if you remove the break.</p>
      </div>}
      {dropped.length > 0 && <div className="group"><h3><Icon name="repeat" />Standing deliveries that drop out ({dropped.length})</h3><p className="muted">{dates(dropped.slice(0, 12))}{dropped.length > 12 ? ` · and ${dropped.length - 12} more` : ''}. They come back if you remove or shorten the break.</p></div>}
      {r.fixed.length > 0 && <div className="group"><h3><Icon name="check" />Left as they are ({r.fixed.length})</h3><p className="muted">{r.fixed.map((x) => `${x.customer_name} ${fmtDay(x.date)} (${x.why})`).join(' · ')}</p></div>}
      {at_risk.length > 0 && <div className="group"><h3><Icon name="alert" />Not ready before you go ({sum(at_risk, (t) => t.trays)} trays)</h3>
        <p className="muted">{[...groupBy(at_risk, (t) => t.crop_name)].map(([name, ts]) => `${shortName(name)} × ${sum(ts, (t) => t.trays)}`).join(' · ')}. Nobody can water them: cut them early, or write them off.</p></div>}
      {first_harvest.length > 0 && <div className="group"><h3><Icon name="harvest" />First harvests back, sowing {fmtDay(r.first_back)}</h3>
        <ul className="rows tight">{[...first_harvest].sort((a, b) => String(a.date ?? '9').localeCompare(String(b.date ?? '9'))).map((c) => <li key={c.crop_name}><span className="grow">{shortName(c.crop_name)}</span><b>{c.date ? fmtDay(c.date) : 'set growing time'}</b></li>)}</ul></div>}
      {cannot_grow.length > 0 && <div className="group"><h3><Icon name="deliver" />Deliveries after the break with nothing grown ({cannot_grow.length})</h3>
        <p className="muted">{fmtDay(cannot_grow[0].date)} to {fmtDay(cannot_grow.at(-1).date)}. Tell these customers, or set “Deliveries start again” above.</p>
        <More label="See which"><ul className="rows tight">{cannot_grow.map((d) => <li key={`${d.customer_name}|${d.date}`}><span className="grow"><b>{d.customer_name}</b><small>No {d.crop_names.map(shortName).join(', ')}</small></span><span>{fmtDay(d.date)}</span></li>)}</ul></More></div>}
      {r.trays.length > 0 && <div className="group"><h3><Icon name="harvest" />Trays ready while you are not harvesting ({sum(r.trays, (t) => t.trays)})</h3>
        <ul className="rows">{r.trays.map((t) => <li key={t.planting_id}><CropArt id={t.crop_id} size={30} /><span className="grow"><b>{shortName(t.crop_name)}</b><small>{plural(t.trays, 'tray')} · ready {fmtDay(t.opens_on)}{t.final_on !== t.opens_on ? ` to ${fmtDay(t.final_on)}` : ''}</small></span></li>)}</ul>
        <p className="muted">Cut them before you go if you can. The app will not write them down as harvested: they wait for you to say what happened.</p></div>}
      {r.sowing_during?.length > 0 && <div className="group"><h3><Icon name="sow" />Sowing planned on days you are not sowing</h3><p className="muted">{r.sowing_during.map((x) => `${plural(x.trays, 'tray')} ${shortName(x.crop_name)} ${fmtDay(x.sow_by)}`).join(' · ')}. Still on the To sow list, marked: move the day, sow early, or take it off.</p></div>}
      {r.sowing_dropped?.length > 0 && <div className="group"><h3><Icon name="sow" />Sowing no longer needed</h3><p className="muted">{r.sowing_dropped.map((x) => `${plural(x.trays, 'tray')} ${shortName(x.crop_name)} ${fmtDay(x.sow_by)}`).join(' · ')}</p></div>}
      {!r.decide.length && !dropped.length && !r.fixed.length && !r.trays.length && !at_risk.length && !cannot_grow.length && !first_harvest.length && !r.sowing_during?.length && !r.sowing_dropped?.length && <p className="muted">Nothing planned is affected.</p>}
    </div>
  )
}

/** Add or change time off. `customer` = one customer's; none = the farm. `was` = the break being changed. */
export function BreakForm({ customer = null, was = null, onClose }) {
  const today = isoToday()
  const customerId = was ? was.customer_id : customer?.id ?? null
  const [f, setF] = useState(() => was ? { first_day: was.first_day, last_day: was.last_day, delivering: was.delivering, harvesting: was.harvesting, sowing: was.sowing, unattended: !!was.unattended, note: was.note ?? '' }
    : { first_day: '', last_day: '', delivering: true, harvesting: !customerId, sowing: false, unattended: false, note: '' })
  const [resume, setResume] = useState('')
  const [choices, setChoices] = useState({})
  const [look, setLook] = useState(null)                                   // { key, r } or { key, error }
  const [run, busy, err] = useSave()
  const ready = f.first_day && f.last_day && f.last_day >= f.first_day && f.last_day >= today && (f.delivering || f.harvesting || f.sowing)
  const firstBack = f.last_day ? addDays(f.last_day, 1) : ''
  const resumeOn = resume > firstBack ? resume : firstBack
  const extension = f.unattended && firstBack && resumeOn > firstBack ? resumeOn : undefined
  const body = { ...f, note: f.note || null, customer_id: customerId, deliveries_start_again: extension, ...(was ? { id: was.id } : {}) }
  const shape = JSON.stringify([f.first_day, f.last_day, f.delivering, f.harvesting, f.sowing, f.unattended, extension])
  useEffect(() => {
    if (!ready) return
    let live = true
    const t = setTimeout(() => write('/api/breaks/preview', { body }).then((r) => live && setLook({ key: shape, r }), (e) => live && setLook({ key: shape, error: e.message })), 350)
    return () => { live = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the days and what is affected change the preview
  }, [shape, ready])
  const fresh = ready && look?.key === shape
  const set = (k) => (e) => setF((was2) => ({ ...was2, [k]: e?.target ? e.target.value : e }))
  const save = () => run(async () => {
    await write(was ? `/api/breaks/${was.id}` : '/api/breaks', { method: was ? 'PUT' : 'POST', body: { ...body, choices } }, CHANGES.breaks)
    toast(was ? 'Dates changed' : customerId ? 'Break saved' : 'Closure saved'); onClose()
  })
  const remove = async () => {
    if (!(await ask({ title: 'Remove this break?', text: 'The standing deliveries it took off come back. Orders you cancelled or skipped yourself stay as they are.', yes: 'Remove' }))) return
    if (await tryTo(() => write(`/api/breaks/${was.id}`, { method: 'DELETE' }, CHANGES.breaks), 'Removed')) onClose()
  }
  const who = customer?.name ?? was?.customer_name
  return (
    <Sheet tone="deliver" title={customerId ? `${who} is away` : 'Farm closed'} sub={customerId ? 'No standing deliveries to them on these days' : 'A holiday, or any days off'} onClose={onClose}
      foot={<>{was && <Btn kind="danger" icon="trash" onClick={remove}>Remove</Btn>}<Btn kind="tone" icon="check" busy={busy} disabled={!ready || !fresh || !!look.error} onClick={save}>{was ? 'Save' : 'Save the break'}</Btn></>}>
      <div className="two break-dates">
        <Field label="First day off"><input type="date" value={f.first_day} onChange={(e) => setF({ ...f, first_day: e.target.value, last_day: f.last_day && f.last_day >= e.target.value ? f.last_day : e.target.value })} /></Field>
        <Field label="Last day off"><input type="date" value={f.last_day} min={f.first_day || today} onChange={set('last_day')} /></Field>
      </div>
      {f.first_day && f.last_day && <p><b>{customerId ? 'Back from' : 'First day back'}: {fmtDay(firstBack)}</b>{fresh && look.r?.next_delivery ? <span className="muted"> · next standing delivery {fmtDay(look.r.next_delivery)}</span> : null}</p>}
      {!customerId && <div className="group">
        <Switch on={f.delivering} onChange={set('delivering')}>No deliveries</Switch>
        <Switch on={f.harvesting} onChange={set('harvesting')} disabled={f.unattended}>No harvesting</Switch>
        <Switch on={f.sowing} onChange={set('sowing')} disabled={f.unattended}>No sowing</Switch>
        <Switch on={f.unattended} onChange={(on) => setF((prev) => on ? { ...prev, unattended: true, harvesting: true, sowing: true } : { ...prev, unattended: false })}>Nobody there to water the trays</Switch>
      </div>}
      {f.unattended && <Field label="Deliveries start again"><input type="date" min={firstBack || undefined} value={resumeOn} disabled={!firstBack} onChange={(e) => setResume(e.target.value)} /></Field>}
      <Field label="Note"><input type="text" maxLength={200} placeholder="e.g. Christmas" value={f.note} onChange={set('note')} /></Field>
      {ready && !fresh && <p className="muted">Working out what changes…</p>}
      {fresh && look.error && <p className="say bad"><Icon name="alert" />{look.error}</p>}
      {fresh && look.r && <Effects r={look.r} choices={choices} onChoose={(id, v) => setChoices({ ...choices, [id]: v })} />}
      <Err msg={err} />
    </Sheet>
  )
}

/** The breaks there are (the farm's, or one customer's), each opening to change or remove it, and the button to add one. */
export function BreakList({ customer = null, label }) {
  const today = isoToday()
  const list = useBreaks().filter((b) => (customer ? b.customer_id === customer.id : true) && b.last_day >= today)
  const [open, setOpen] = useState(null)                                   // a break, or 'new'
  return (
    <>
      {list.length > 0 && <ul className="rows">{list.map((b) => <li key={b.id}><button type="button" className="rowhit" onClick={() => setOpen(b)}>
        <Icon name="calendar" /><span className="grow"><b>{span(b)}</b><small>{breakTitle(b)}{b.note ? ` · ${b.note}` : ''} · back {fmtDay(b.first_back)}</small></span>
        {toDecide(b).length > 0 && <span className="tag warn">{toDecide(b).length} to decide</span>}</button></li>)}</ul>}
      <div><Btn className="small" icon="plus" onClick={() => setOpen('new')}>{label ?? (customer ? 'Away for dates' : 'Add closed dates')}</Btn></div>
      {open && <BreakForm customer={customer} was={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </>
  )
}

/** On a page that plans work: the time off that touches the days being looked at, with what still needs deciding. */
export function BreakBanner({ from, to = from, what = null }) {
  const list = useBreaks().filter((b) => b.first_day <= to && b.last_day >= from && (!what || b[what]))
  const [open, setOpen] = useState(null)
  const current = list.find((b) => b.id === open)
  if (!list.length) return null
  return (
    <>
      {list.map((b) => {
        const decide = toDecide(b).filter((x) => x.date >= from && x.date <= to)
        return (
          <p key={b.id} className={`say mb${decide.length ? ' warn' : ''}`}>
            <Icon name="calendar" /><span><b>{breakTitle(b)}</b> {span(b)}, back {fmtDay(b.first_back)}.{decide.length ? ` To decide: ${decide.slice(0, 3).map((x) => `${x.customer_name} ${fmtDay(x.date)}`).join(', ')}${decide.length > 3 ? ` and ${decide.length - 3} more` : ''}.` : ''}</span>
            <button type="button" className="textlink" onClick={() => setOpen(b.id)}>{decide.length ? 'Decide' : 'See or change'}</button>
          </p>
        )
      })}
      {current && <BreakForm was={current} onClose={() => setOpen(null)} />}
    </>
  )
}

/** Sowings that were ready while you were away: nothing is assumed about them, so somebody has to look. */
export function HeldTrays({ onOpen }) {
  const plantings = useResource(keys.plantings).data?.plantings ?? NONE
  const today = isoToday()
  const held = plantings.filter((p) => p.held_from && p.held_from <= today && p.trays_remaining > 0)
  if (!held.length) return null
  return (
    <div className="panel mb held" role="alert">
      <h3 className="row"><Icon name="alert" />Needs a look: ready while you were closed ({plural(sum(held, (p) => p.trays_remaining), 'tray')})</h3>
      <p className="muted">Nothing has been written down for these. Say what happened: harvest them, or throw them away.</p>
      <ul className="rows">{held.map((p) => <li key={p.id}><CropArt id={p.crop_id} size={34} /><span className="grow"><b>{shortName(p.crop_name)}</b><small>{plural(p.trays_remaining, 'tray')} sown {fmtDay(p.sown_on)}</small></span>
        {onOpen && <Btn className="small" icon="harvest" onClick={() => onOpen(p)}>What happened?</Btn>}</li>)}</ul>
    </div>
  )
}
