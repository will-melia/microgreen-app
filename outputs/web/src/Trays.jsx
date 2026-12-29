import { useState } from 'react'
import { Link } from 'react-router-dom'
import { bin, harvest, outcome, sow, sowAnyway, useShelf, useSowPlan, wayName } from './actions.jsx'
import { forOrders } from './planned.js'
import Icon from './art/icons.jsx'
import { CropArt, TrayArt, shortName, useCropMap } from './art/art.jsx'
import { CHANGES, keys, useResource, write } from './data.jsx'
import { Btn, Chips, Empty, Err, Field, Head, More, Panel, Sheet, Stepper, Switch, Wait, When, ask, toast, tryTo, useSave } from './kit.jsx'
import { NONE, addDays, dayName, daysBetween, fmt, fmtDay, fmtLong, fmtShort, grams, groupBy, isoToday, mondayOf, num, numOrNull, plural, sum, midDay } from './lib.js'
import { Tabs, useAdd } from './nav.jsx'
import MoveDay from './MoveDay.jsx'
import { BreakBanner, HeldTrays, useEmptyFarm } from './Breaks.jsx'
import { NO_WEIGHT, Weight, readWeight } from './Weight.jsx'
import { WeekTag, useTags } from './WeekTag.jsx'
import PlantingForecast from './PlantingForecast.jsx'
import { weekWords } from './tags.js'
import { draftForAssistant } from './agent.js'
import './Trays.css'

// The shelves, in the order the trays are grown (sown + growing days). Each tile is the tray as it looks today: covered while it is in the dark, then
// taller every day until it is ready. Under it, what the harvest plan takes from it and when.
export default function Trays() {
  const { res, rows } = useShelf()
  const [open, setOpen] = useState(null)
  const add = useAdd()
  const today = isoToday()
  const plan = useResource(keys.harvestPlan).data
  const uncovered = useSowPlan().uncovered ?? NONE
  const trays = (list) => sum(list, (r) => r.trays_remaining)
  const already = trays(rows.filter((r) => r.due && r.due < today)), dueToday = trays(rows.filter((r) => r.due === today))
  const ordered = sum(plan?.days.find((d) => d.date === today)?.items ?? NONE, forOrders)
  const g = rows.find((r) => r.key === open)
  const title = (d) => (!d ? 'No growing days set' : d < today ? `Ready since ${fmtDay(d)}` : d === today ? `Ready today, ${fmtDay(d)}` : `Ready ${fmtDay(d)}`)
  return (
    <>
      <Head title="Trays" sub={rows.length ? `${plural(trays(rows), 'tray')} on the shelves: ${num(already)} past their ready date, ${num(dueToday)} due today. ${ordered ? `${num(ordered)} to cut today for orders.` : 'No orders to cut today.'}` : null}><Tabs of="/trays" /><Btn icon="sow" kind="primary" onClick={() => add('sow')}>Sow</Btn></Head>
      <Wait res={res} />
      <HeldTrays onOpen={(p) => { const t = rows.find((r) => r.ids.includes(p.id)); if (t) setOpen(t.key) }} />
      {uncovered.length > 0 && <p className="say warn mb"><Icon name="alert" /><span><b>Orders nothing sown can cover:</b> {[...groupBy(uncovered, (u) => u.crop_name)].slice(0, 4).map(([name, list]) => `${shortName(name)} ${[...new Set(list.map((u) => u.cut_on))].sort().map(fmtDay).join(' and ')}`).join(', ')}{new Set(uncovered.map((u) => u.crop_name)).size > 4 ? ' and more' : ''}.</span><Link to="/trays/to-sow">See why</Link></p>}
      {res.data && !rows.length && <Empty art={<TrayArt grown={0} className="big" />} title="The shelves are empty" action={<Btn icon="sow" kind="primary" onClick={() => add('sow')}>Sow some trays</Btn>}>Trays appear here as soon as you sow them, and leave once they are harvested.</Empty>}
      <div className="shelves">
      {[...groupBy(rows, (r) => r.due ?? '')].map(([d, gs]) => (
        <section className="shelf" key={d}><h2 className={d && d <= today ? 'tone-harvest' : ''}>{d && d <= today && <Icon name="harvest" />}{title(d)}<small>{d ? `${plural(trays(gs), 'tray')}${daysBetween(today, d) > 0 ? ` · in ${plural(daysBetween(today, d), 'day')}` : ''}` : <Link to="/crops">Set them under Crops</Link>}</small></h2>
          <div className="shelf-grid">{gs.map((r) => <TrayTile key={r.key} g={r} onOpen={() => setOpen(r.key)} />)}</div></section>
      ))}
      </div>
      {g && <TrayPanel g={g} onClose={() => setOpen(null)} />}
    </>
  )
}

/** "Wed 16: 1 for orders (early)", the first cuts the plan takes from a batch. */
function planWords(g) {
  if (!g.planned.length) return g.expired_forecast_trays ? plural(g.expired_forecast_trays, 'forecast tray') + ' past the last cutting day'
    : g.is_ready ? 'No cut planned' : null
  const one = (c) => {
    const when = c.day === isoToday() ? 'Today' : fmtDay(c.day)
    const whole = !c.trays ? '' : c.ordered === c.trays ? `${c.trays} for orders` : c.ordered ? `${c.trays} (${c.ordered} for orders)` : `${c.trays} on last cutting day`
    const what = [whole, c.g > 0 && `snip ${grams(c.g)}`].filter(Boolean).join(' + ')
    return `${when}: ${what}${g.due && c.day < g.due ? ', early' : ''}`
  }
  return `${g.planned.slice(0, 2).map(one).join('\n')}${g.planned.length > 2 ? `\n+ ${g.planned.length - 2} more` : ''}`
}

function TrayTile({ g, onOpen }) {
  const crop = useCropMap()(g.crop_id)
  const tag = useTags()(g.crop_id, g.sown, g.due)
  const all = g.suggest === g.trays_remaining && !g.unsure           // only then does one tap harvest the lot; otherwise the panel asks how many
  const early = g.due && g.due > isoToday()
  const words = planWords(g)
  const empty = useEmptyFarm()(g.sown, g.due)                          // nobody there to water it before it is grown
  return (
    <div className={`card hit tray${g.is_ready ? ' ready' : ''}`}>
      <button type="button" className="tray-hit" onClick={onOpen} aria-label={`${g.crop_name}, ${plural(g.trays_remaining, 'tray')}, sown ${fmtDay(g.sown)}${g.due ? `, ready ${fmtDay(g.due)}` : ''}`}>
        <WeekTag tag={tag} />
        <TrayArt crop={crop} grown={g.grown} covered={g.covered} />
        <b>{shortName(g.crop_name)}</b>
        <small>{g.covered ? `Dark until ${daysBetween(isoToday(), g.uncover) < 2 ? midDay(g.uncover) : fmt(g.uncover, { weekday: 'short' })}` : g.total ? `Day ${g.age} of ${g.total}` : `Day ${g.age}`}{g.due ? ` · ready ${fmtDay(g.due)}` : ''}</small>
        {g.snipped > 0 && <small><b>Part cut:</b> {grams(g.snipped)} gone from one tray</small>}
        {words && <small className="tray-plan">{words}</small>}
        {empty && <small className="tray-lost">Dies: farm empty from {fmtDay(empty)}</small>}
        <span className="count">{g.trays_remaining}<i>{g.trays_remaining === 1 ? 'tray' : 'trays'}</i></span>
      </button>
      <span className="tray-bar" aria-hidden="true"><i style={{ width: `${g.grown * 100}%` }} /></span>
      {g.is_ready && <Btn className="small full" kind={g.suggest ? 'soft' : ''} icon="harvest" onClick={() => (all && !early ? harvest(g) : onOpen())}>{g.suggest > 0 && !all && !g.unsure ? `Harvest ${g.suggest}${early ? ' early' : ''}` : early ? 'Harvest early' : 'Harvest'}</Btn>}
    </div>
  )
}

export const REASONS = [['mould', 'Mould'], ['damping_off', 'Fell over'], ['pests', 'Pests'], ['dried_out', 'Dried out'], ['poor_germination', 'Did not sprout'], ['contamination', 'Contaminated'], ['overgrown', 'Overgrown'], ['unsold', 'Not sold'], ['other', 'Other']]
export const reasonName = (r) => REASONS.find(([k]) => k === r)?.[1] ?? r

/**
 * Everything about one tile: harvest, throw away, or put right a mistake. Opened from a planned cut (`planned` = { day, trays, ordered }) it starts
 * with the plan's number and day. A harvest can only be written down once it has happened, so a day still to come cannot be saved as it stands.
 */
export function TrayPanel({ g, planned, onClose }) {
  const crop = useCropMap()(g.crop_id)
  const tag = useTags()(g.crop_id, g.sown, g.due)
  const today = isoToday()
  const canSnip = g.parts?.[0]?.snipped_g !== undefined
  const seedBatches = [...new Set((g.parts ?? []).map((p) => p.seed_batch_ref).filter(Boolean))].join(', ')
  const how = [...new Set((g.parts ?? []).map((p) => wayName({ seed: p.seed_g_per_tray == null ? '' : Number(p.seed_g_per_tray), medium: p.medium })).filter(Boolean))].join(' / ')
  const [mode, setMode] = useState(planned?.snip && !planned.whole ? 'snip' : 'harvest')
  const [cutG, setCutG] = useState(planned?.snip ?? '')
  const [n, setN] = useState(planned?.trays ?? (g.suggest || g.trays_remaining))
  const [w, setW] = useState(NO_WEIGHT)
  const [on, setOn] = useState(planned?.day ?? today)
  const future = mode === 'harvest' && on > today
  const [reason, setReason] = useState('mould')
  const [note, setNote] = useState('')
  const [also, setAlso] = useState(0)                                          // thrown away in the same visit as the harvest
  const weight = readWeight(w, Number(n) || 1)
  const spare = Math.max(0, g.trays_remaining - (Number(n) || 0))              // what is not being harvested
  const lost = mode === 'harvest' ? Math.min(also, spare) : 0
  const stay = mode === 'harvest' ? spare - lost : Math.max(0, g.trays_remaining - (Number(n) || 0))
  const go = async () => {
    const picked = { trays: n, weight: weight.grams, weighed: weight.weighed ?? n, each: weight.each }
    const from = planned?.snip_from ?? g.parts.find((p) => p.trays_remaining > 0)?.id
    const ok = mode === 'snip' ? await outcome(g, { snips: [{ planting_id: from, grams: Number(cutG) }], on })
      : mode === 'bin' ? await bin(g, { trays: n, reason, notes: note })
      : lost ? await outcome(g, { harvested: picked, lost: { trays: lost, reason, notes: note }, on })
        : await harvest(g, { ...picked, on })
    if (ok) onClose()
  }
  return (
    <Sheet tone={mode === 'harvest' ? 'harvest' : 'money'} title={shortName(g.crop_name)} sub={<><WeekTag tag={tag} /> {`Sown ${fmtDay(g.sown)} · day ${g.age}${g.total ? ` of ${g.total}` : ''}${g.due ? ` · normally ready ${fmtDay(g.due)}` : ''}${how ? ` · ${how}` : ''}${seedBatches ? ` · seed batch ${seedBatches}` : ''}`}</>} art={<CropArt crop={crop} size={48} />} onClose={onClose}
      foot={mode === 'snip' ? <Btn kind="tone" className="full" icon="harvest" disabled={!(cutG > 0) || on > today} onClick={go}>{on > today ? `Planned for ${fmtDay(on)}: record it then` : `Snip ${cutG > 0 ? grams(Number(cutG)) : ''}, the tray stays`}</Btn> : mode !== 'fix' && <Btn kind={mode === 'harvest' ? 'tone' : 'danger'} className="full" icon={mode === 'harvest' ? 'harvest' : 'trash'} disabled={!(n > 0) || future} onClick={go}>{future ? `Planned for ${fmtDay(on)}: record it then` : mode === 'harvest' ? (lost ? `Harvest ${Number(n) || 0} · throw away ${lost}` : `Harvest ${plural(Number(n) || 0, 'tray')}`) : `Throw away ${plural(Number(n) || 0, 'tray')}`}</Btn>}>
      <TrayArt crop={crop} grown={g.grown} covered={g.covered} className="big" />
      <Chips label="What to do" value={mode} onChange={setMode} options={[['harvest', 'Harvest', 'harvest'], ...(canSnip ? [['snip', 'Snip', 'harvest']] : []), ['bin', 'Throw away', 'trash'], ['fix', 'Change', 'edit']]} />
      {mode === 'snip' && <><Field label="Cut from one tray" suffix="g"><input type="number" inputMode="decimal" min="0" value={cutG} onChange={(e) => setCutG(e.target.value)} /></Field><When value={on > today ? today : on} min={g.sown} onChange={setOn} label="Cut on" /></>}
      {mode !== 'fix' && mode !== 'snip' && <div className="row"><Stepper value={n} min={1} max={g.trays_remaining} label="trays" suffix={`of ${g.trays_remaining}`} onChange={setN} /></div>}
      {mode === 'harvest' && planned && <p className="muted">The plan: {plural(planned.trays, 'tray')} on {fmtLong(planned.day)}{planned.ordered ? `, ${planned.ordered} of them for orders` : ', none of them ordered (their last cutting day)'}.</p>}
      {mode === 'harvest' && g.due && on < g.due && <p className="say"><Icon name="alert" />Early cut: these are normally ready {fmtLong(g.due)}.</p>}
      {mode === 'harvest' && !planned && g.suggest > 0 && g.suggest < g.trays_remaining && <p className="muted">{plural(g.suggest, 'tray')} to cut today. The rest can stay for the next harvest day.</p>}
      {/* a box for each tray being harvested */}
      {mode === 'harvest' && !future && <Weight value={w} onChange={setW} trays={Number(n) || 1} />}
      {mode === 'harvest' && !future && g.snipped > 0 && <p className="muted">Weigh what is on the tray now: the {grams(g.snipped)} snipped earlier is added for you.</p>}
      {mode === 'harvest' && (future
        ? <p className="say"><Icon name="calendar" /><span>{fmtLong(on)} has not come yet.</span><button type="button" className="textlink" onClick={() => setOn(today)}>I cut them today</button></p>
        : <When value={on} min={g.sown} onChange={setOn} label="Harvested on" />)}
      {mode === 'harvest' && !future && spare > 0 && !also && <div><Btn className="small" icon="trash" onClick={() => setAlso(1)}>Some were lost too</Btn></div>}
      {mode === 'harvest' && !future && lost > 0 && <div className="group">
        <h3><Icon name="trash" />Thrown away as well</h3>
        <div className="row wrap"><Stepper small value={lost} min={1} max={spare} label="trays thrown away" suffix={`of the other ${spare}`} onChange={setAlso} /><button type="button" className="textlink" onClick={() => { setAlso(0); setNote('') }}>None after all</button></div>
      </div>}
      {(mode === 'bin' || (lost > 0 && !future)) && <>
        <Chips label="Why" value={reason} onChange={setReason} options={REASONS.map(([k, t]) => [k, t, k])} />
        <Field label="Note"><input type="text" maxLength={500} placeholder="Only if you want one" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </>}
      {mode !== 'fix' && mode !== 'snip' && !future && Number(n) > 0 && <p className="muted" role="status"><b>After this:</b> {stay ? `${plural(stay, 'tray')} still growing` : 'none of these left on the shelf'}.</p>}
      {mode === 'fix' && g.parts.map((p, i) => <div key={p.id} className="group">
        {g.parts.length > 1 && <h3><Icon name="sow" />Group {i + 1} of {g.parts.length}: {plural(p.trays, 'tray')}{sowingWords(p) ? `, ${sowingWords(p)}` : ''}</h3>}
        <SowingForm p={p} onDone={onClose} />
      </div>)}
    </Sheet>
  )
}

/** "40 g seed, Bag two, Coir": what sets one group of a sowing apart. */
export const sowingWords = (p) => wayName({ seed: p.seed_g_per_tray == null ? '' : Number(p.seed_g_per_tray), bagName: p.seed_batch_ref, medium: p.medium, note: p.notes })

/** Put right how something was logged: the day, how many, which bag, the seed. */
export function SowingForm({ p, onDone }) {
  const bags = (useResource(keys.seed).data?.batches ?? NONE).filter((b) => b.crop_id === p.crop_id)
  const [f, setF] = useState({ sown_on: String(p.sown_on).slice(0, 10), trays: p.trays, seed_g_per_tray: p.seed_g_per_tray == null ? '' : Number(p.seed_g_per_tray), seed_batch_id: p.seed_batch_id ?? '', medium: p.medium ?? '', notes: p.notes ?? '', auto_harvest: p.auto_harvest })
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const [run, busy, err] = useSave()
  const save = () => run(async () => {
    await write(`/api/plantings/${p.id}`, { method: 'PATCH', body: { ...f, trays: Number(f.trays), seed_g_per_tray: numOrNull(f.seed_g_per_tray), seed_batch_id: numOrNull(f.seed_batch_id) } }, CHANGES.trays)
    toast('Saved'); onDone?.()
  })
  const remove = async () => {
    if (!(await ask({ title: `Delete this sowing?`, text: `${plural(p.trays, 'tray')} of ${shortName(p.crop_name)} sown ${fmtLong(p.sown_on)}, and anything harvested from it.`, yes: 'Delete', danger: true }))) return
    if (await tryTo(() => write(`/api/plantings/${p.id}`, { method: 'DELETE' }, CHANGES.trays), 'Deleted')) onDone?.()
  }
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); save() }}>
      <div className="two">
        <Field label="Sown on"><input type="date" value={f.sown_on} max={isoToday()} onChange={set('sown_on')} required /></Field>
        <div className="field"><span>Trays</span><Stepper value={f.trays} min={1} max={10000} label="trays" onChange={set('trays')} /></div>
      </div>
      <div className="two">
        <Field label="Seed per tray" suffix="g"><input type="number" inputMode="decimal" min="0" step="any" value={f.seed_g_per_tray} onChange={set('seed_g_per_tray')} /></Field>
        <Field label="Seed bag"><select value={f.seed_batch_id} onChange={set('seed_batch_id')}><option value="">None</option>{bags.filter((b) => b.left_g == null || b.left_g > 0 || b.id === Number(f.seed_batch_id)).map((b) => <option key={b.id} value={b.id}>{b.batch_ref}{b.left_g != null ? ` (${grams(b.left_g)} left)` : ''}</option>)}</select></Field>
      </div>
      <More label="Medium, notes"><Field label="Grown on"><input type="text" value={f.medium} onChange={set('medium')} /></Field><Field label="Notes"><textarea value={f.notes} onChange={set('notes')} /></Field>
        <Switch on={f.auto_harvest} onChange={set('auto_harvest')}>After each harvest day, write down what was planned by itself</Switch></More>
      <Err msg={err} />
      <div className="row"><Btn kind="primary" busy={busy} onClick={save} icon="check">Save</Btn><Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn></div>
    </form>
  )
}

// ---- to sow --------------------------------------------------------------------------------------------------------
/** What each gap needs, in plain words, where to fix it, and how the message to the assistant starts. */
const GAPS = {
  product_crops: ['/products', (m) => m.product_name, 'has no greens in it yet, so its orders are not counted', (n) => `The ${n} contains `],
  mix_components: ['/crops', (m) => m.crop_name, 'is a mix with no recipe, so its orders are not counted', (n) => `The ${n} mix is made of `],
  days_to_harvest: ['/crops', (m) => m.crop_name, 'has no growing days, so there is no day to sow it', (n) => `The number of days to grow ${n} is `],
  yield: ['/crops', (m) => m.crop_name, 'has no weighed harvest or estimate, so the number of trays is unknown', (n) => `One tray of ${n} gives about `],
  pack_weights: ['/products', (m) => m.crop_name, 'was ordered by the punnet with no weight, so it is not counted', (n) => `A punnet of ${n} weighs `],
}

const SOW_AHEAD = 10                 // days of sowing shown, today included; the forecast looks only as far as these need (server: planting-forecast/evidence.js)

/** What to sow in the next SOW_AHEAD days, worked out from orders, standing orders and the forecast. */
export function ToSow() {
  const tagFor = useTags()
  const add = useAdd()
  const { res, rows, tooLate, missing, uncovered, swaps } = useSowPlan()
  const [move, setMove] = useState(null)                                     // the sowing day being moved
  const [whyKey, setWhyKey] = useState(null)
  const prediction = useResource(keys.plantingForecast)
  const why = rows.find((r) => whyKey === r.crop_id + '|' + r.day)
  const showBreakdown = prediction.data?.settings.enabled
  const bags = useResource(keys.seed).data?.batches ?? NONE
  const today = isoToday()
  const until = addDays(today, SOW_AHEAD - 1)
  const weeks = [...groupBy([...groupBy(rows.filter((r) => r.day <= until), (r) => r.day)], ([d]) => mondayOf(d))]     // [monday, [[day, rows]]]
  // seed needed over the whole plan against what is in the bags
  const short = [...groupBy(rows.filter((r) => r.seed_g), (r) => r.crop_id).values()].map((g) => {
    const mine = bags.filter((b) => b.crop_id === g[0].crop_id && b.status !== 'IGNORED')
    const left = sum(mine, (b) => (b.status === 'WAITING TO START' ? b.bought_g : b.left_g) ?? 0)
    let run = left
    const out = g.find((r) => { run -= r.seed_g; return run < 0 })
    return mine.length && out ? { ...g[0], left, need: sum(g, (r) => r.seed_g), out: out.day } : null
  }).filter(Boolean).sort((a, b) => a.out.localeCompare(b.out))
  const guessed = [...new Set(rows.filter((r) => r.estimated).map((r) => shortName(r.crop_name)))].sort()
  const gaps = Object.entries(missing ?? {}).flatMap(([k, list]) => (Array.isArray(list) ? list.map((m) => ({ k, m })) : []))
  return (
    <>
      <Head title="To sow" sub={<span className="hide-s">What to sow in the next {SOW_AHEAD} days.</span>}><Tabs of="/trays" /></Head>
      <Wait res={res} />
      <BreakBanner from={today} to={addDays(today, 41)} />
      {guessed.length > 0 && <p className="say mb"><Icon name="note" /><span>Trays worked out from your estimated yields: {guessed.join(', ')}. Weigh a harvest and the real figure takes over.</span><Link to="/crops">Change</Link></p>}
      {short.length > 0 && <div className="short mb"><b><Icon name="bag" />Seed running out</b>{short.map((s) => <button key={s.crop_id} type="button" title={`${grams(s.left)} left, ${grams(s.need)} needed`} onClick={() => add('buy', { kind: 'seed', crop_id: s.crop_id })}><CropArt id={s.crop_id} size={26} />{shortName(s.crop_name)}<small>{midDay(s.out)}</small></button>)}</div>}
      {res.data && !weeks.length && <Empty art={<Icon name="sow" size={56} />} title={`Nothing to sow in the next ${SOW_AHEAD} days`}>When an order or standing order needs trays, the sowing day shows up here by itself.</Empty>}
      {move && <MoveDay kind="sow" day={move} onClose={() => setMove(null)} />}
      {swaps.length > 0 && <Panel icon="check" title="Covered by spare trays" className="mb"><ul className="rows tight">{swaps.map((i) => (
        <li key={`${i.crop_id}${i.sow_by}`}><CropArt id={i.crop_id} size={34} />
          <span className="grow"><b>{plural(i.swap.trays, 'tray')} of {shortName(i.crop_name)} not needed</b>
            <small>Put {i.swap.with.map((s) => `${grams(s.grams)} of spare ${shortName(s.crop_name)}`).join(' and ')}{i.swap.or.length > 0 && ` (or ${i.swap.or.map((s) => shortName(s.crop_name)).join(' or ')})`} in the mixes instead, for deliveries up to {fmtDay(i.deliveries.map((d) => d.date).sort().at(-1))}.</small></span>
          {i.can_still_sow && <Btn className="small" onClick={() => sowAnyway(i)}>Sow anyway</Btn>}</li>))}</ul></Panel>}
      {uncovered?.length > 0 && <More open label={`Orders nothing sown can cover (${uncovered.length})`}><ul className="rows tight">{uncovered.map((u) => (
        <li key={`${u.crop_id}${u.cut_on}`}><CropArt id={u.crop_id} size={34} />
          <span className="grow"><b>{shortName(u.crop_name)}</b>: {plural(u.trays_short, 'tray')} short for {u.deliveries.map(fmtDay).join(', ')}
            <small>{[u.earlier ? `Sown ${fmtShort(u.earlier.sown_on)}: last cutting day ${fmtDay(u.earlier.last_cut_on)}.` : 'No earlier batch is free.',
              u.next ? `Next batch (sown ${fmtShort(u.next.sown_on)}) is ready ${fmtDay(u.next.ready_on)}.` : 'No later batch is sown.'].join(' ')}</small></span>
          <Link className="btn small" to={`/orders/pack?day=${u.deliveries[0]}`}>See orders</Link></li>))}</ul></More>}
      {weeks.length > 0 && <div className="sow-days">
        {weeks.map(([monday, days]) => (
          <Panel key={monday} tone="sow" icon="sow" title={`Week ${weekWords(monday)}`} className={days.some(([d]) => d === today) ? 'now' : ''}
            aside={<span className="muted mono">{plural(sum(days.flatMap(([, list]) => list), (r) => r.trays), 'tray')}</span>}>
            {days.map(([d, list]) => (
              <div key={d} className="sow-day">
                <div className="sow-day-head"><h3>{dayName(d)}</h3>{d === today && <Btn className="small" kind="tone" icon="check" onClick={() => sow(list)}>All sown</Btn>}<button type="button" className="icon-btn" onClick={() => setMove(d)}><Icon name="calendar" label={`Change the day: ${fmtDay(d)}`} /></button></div>
                {list.some((r) => r.closed) && <p className="say warn"><Icon name="alert" />You are not sowing on {fmtDay(d)}. Move the day, sow early, or take it off.</p>}
                <ul className="sow-list">{list.map((r) => <li key={r.crop_id}><button type="button" className="sow-why" onClick={() => setWhyKey(r.crop_id + '|' + r.day)} aria-label={`Why sow ${shortName(r.crop_name)}?`}>
                  <CropArt id={r.crop_id} size={40} /><span className="grow"><b>{shortName(r.crop_name)}</b><WeekTag tag={tagFor(r.crop_id, d)} before="For " />
                    {showBreakdown && <small>{sum(r.parts, (p) => p.confirmed_to_sow ?? 0)} confirmed · {sum(r.parts, (p) => p.expected_to_sow ?? 0)} expected · {sum(r.parts, (p) => p.spare_to_sow ?? 0)} spare</small>}</span>
                  <span className="mono">{r.trays}</span>
                </button></li>)}</ul>
              </div>
            ))}
          </Panel>
        ))}
      </div>}
      {!uncovered && tooLate.length > 0 && <More label={`Too late to sow for (${tooLate.length})`}><ul className="rows tight">{tooLate.map((i) => <li key={`${i.crop_id}${i.sow_by}`}><CropArt id={i.crop_id} size={34} /><span className="grow"><b>{shortName(i.crop_name)}</b><small>{plural(i.trays_to_sow, 'tray')} short for {[...new Set(i.deliveries.map((x) => fmtDay(x.date)))].join(', ')}</small></span><small>needed sowing {fmtDay(i.sow_by)}</small></li>)}</ul></More>}
      {gaps.length > 0 && <More open label={`Left out of the plan (${gaps.length})`}><ul className="rows tight">{gaps.map(({ k, m }, i) => <li key={i}><Icon name="alert" /><span className="grow"><b>{shortName(GAPS[k][1](m))}</b> {GAPS[k][2]}</span><Link className="btn small" to={GAPS[k][0]} onClick={() => draftForAssistant(GAPS[k][3](GAPS[k][1](m)))}>Fix</Link></li>)}</ul></More>}
      <PlantingForecast resource={prediction} why={why} closeWhy={() => setWhyKey(null)} />
    </>
  )
}
