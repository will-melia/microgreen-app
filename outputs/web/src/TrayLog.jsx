import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { bySowing, keys, useResource, write } from './data.jsx'
import { AddCropHint, Card, CostCell, NONE, Err, PageHead, Seg, Status, addDays, day10, fmtDay, gbp, growingCrops, isoToday, num, useAction, useMore } from './ui.jsx'

// The tray log: every tray's life in one place. Sown -> harvested or discarded. Each sowing records what a tray cost on the day it
// was sown (db: plantings.tray_cost), so later price changes never rewrite it; harvests and discards reuse that figure.
const REFRESH = ['/api/plantings', '/api/harvests', '/api/discards', '/api/yield', '/api/forecast', '/api/guide', '/api/seed-batches', '/api/orders', '/api/sales', '/api/costs', '/api/products/costs', 'dash:']
const REASONS = [['mould', 'Mould'], ['damping_off', 'Damping off'], ['pests', 'Pests'], ['dried_out', 'Dried out'], ['poor_germination', 'Poor germination'], ['contamination', 'Contamination'], ['overgrown', 'Overgrown'], ['unsold', 'Unsold'], ['other', 'Other']]
const reasonText = Object.fromEntries(REASONS)

const KIND = { sown: ['Sown', 'k-sown'], harvested: ['Harvested', 'k-harv'], discarded: ['Discarded', 'k-disc'] }

function LogForm({ plantings, crops, batches }) {
  const [tab, setTab] = useState('sow')
  const [run, busy, err, setErr] = useAction()
  const blank = { crop_id: '', sown_on: isoToday(), trays: 1, seed_g_per_tray: '', seed_batch_id: '', medium: '', notes: '', planting_id: '', on: isoToday(), yield_g: '', reason: 'mould' }
  const [f, setF] = useState(blank)
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  // trays harvested automatically are still offered: logging what really happened takes them over
  const left = (p) => p.trays_remaining + (p.trays_unweighed ?? 0)
  const open = plantings.filter((p) => left(p) > 0)
  const [note, setNote] = useState(null)
  const usable = batches.filter((b) => b.tracking !== 'ignored' && b.status !== 'FINISHED' && (!f.crop_id || b.crop_id == null || String(b.crop_id) === String(f.crop_id)))
  const picked = open.find((p) => String(p.id) === String(f.planting_id))

  const submit = (e) => {
    e.preventDefault(); setNote(null)
    run(async () => {
      if (tab === 'sow') {
        const r = await write('/api/plantings', { body: { crop_id: f.crop_id, sown_on: f.sown_on, trays: f.trays, seed_g_per_tray: f.seed_g_per_tray, seed_batch_id: f.seed_batch_id, medium: f.medium, notes: f.notes } }, REFRESH)
        const name = crops.find((c) => String(c.id) === String(f.crop_id))?.name ?? 'That sowing'
        setNote(r.merged ? `Added to the same sowing: ${name}, ${fmtDay(f.sown_on)}, is now ${r.trays} trays.` : `${name} logged.`)
      }
      else if (tab === 'harvest') await write('/api/harvests', { body: { planting_id: f.planting_id, harvested_on: f.on, trays: f.trays, yield_g: f.yield_g, notes: f.notes } }, REFRESH)
      else await write('/api/discards', { body: { planting_id: f.planting_id, discarded_on: f.on, trays: f.trays, reason: f.reason, notes: f.notes } }, REFRESH)
      setF({ ...blank, crop_id: tab === 'sow' ? f.crop_id : '' })
    })
  }
  const pick = (
    <label className="wide">Planting
      <select required value={f.planting_id} onChange={set('planting_id')}>
        <option value="">Choose a planting…</option>
        {open.map((p) => <option key={p.id} value={p.id}>{p.crop_name} · sown {fmtDay(day10(p.sown_on))} · {left(p)} {p.trays_remaining ? 'left' : 'harvested, not weighed'}</option>)}
      </select>
    </label>
  )
  return (
    <Card id="log-h" title="Log trays" aside={<Seg label="What to log" value={tab} onChange={(t) => { setTab(t); setErr(null); setNote(null) }} options={[['sow', 'Sow'], ['harvest', 'Harvest'], ['discard', 'Discard']]} />}>
      <form className="mform" onSubmit={submit}>
        {tab === 'sow' ? (<>
          <label>Crop
            <select required value={f.crop_id} onChange={set('crop_id')}>
              <option value="">Choose crop…</option>
              {growingCrops(crops, f.crop_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>Sown on<input type="date" required max={isoToday()} value={f.sown_on} onChange={set('sown_on')} /></label>
          <label>Trays<input type="number" required min="1" step="1" value={f.trays} onChange={set('trays')} /></label>
          <label>Seed g/tray<input type="number" min="0" step="any" value={f.seed_g_per_tray} onChange={set('seed_g_per_tray')} placeholder="from guide" /></label>
          <label>Seed batch
            <select value={f.seed_batch_id} onChange={set('seed_batch_id')}>
              <option value="">None</option>
              {usable.map((b) => <option key={b.id} value={b.id}>{b.batch_ref} · {b.crop_name}</option>)}
            </select>
          </label>
          <label>Medium<input maxLength={100} value={f.medium} onChange={set('medium')} /></label>
        </>) : (<>
          {pick}
          <label>{tab === 'harvest' ? 'Harvested on' : 'Discarded on'}<input type="date" required max={isoToday()} value={f.on} onChange={set('on')} /></label>
          <label>Trays<input type="number" required min="1" max={picked ? left(picked) : undefined} step="1" value={f.trays} onChange={set('trays')} /></label>
          {tab === 'harvest'
            ? <label>Yield (g)<input type="number" required min="0" step="any" value={f.yield_g} onChange={set('yield_g')} /></label>
            : <label>Reason<select value={f.reason} onChange={set('reason')}>{REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
        </>)}
        <label className="wide">Notes<input maxLength={2000} value={f.notes} onChange={set('notes')} /></label>
        <div className="mform-act"><button type="submit" className="primary" disabled={busy}>{tab === 'sow' ? 'Log sowing' : tab === 'harvest' ? 'Log harvest' : 'Log discard'}</button></div>
      </form>
      {tab !== 'sow' && open.length === 0 && <p className="foot">Nothing has trays left. Log a sowing first.</p>}
      {note && <p className="foot" role="status"><b>{note}</b></p>}
      {tab === 'sow' && <AddCropHint />}
      {tab === 'sow' && <p className="foot">The cost of a tray is written down when you save, using the prices, recipe and overheads of the day you sowed. Missing a price? The row shows “No cost” and you can fill it in later without changing anything else.</p>}
      <Err msg={err} />
    </Card>
  )
}

// Correct a logged sowing, harvest or discard.
const EDIT = { sown: ['/api/plantings', 'sown_on', 'Sown on'], harvested: ['/api/harvests', 'harvested_on', 'Harvested on'], discarded: ['/api/discards', 'discarded_on', 'Discarded on'] }
function EditRow({ e, batches, onDone }) {
  const [path, dateKey, dateLabel] = EDIT[e.kind]
  const r = e.row
  const [f, setF] = useState(() => ({
    [dateKey]: e.date, trays: r.trays, notes: r.notes ?? '',
    ...(e.kind === 'sown' ? { seed_g_per_tray: r.seed_g_per_tray ?? '', seed_batch_id: r.seed_batch_id ?? '', medium: r.medium ?? '', auto_harvest: r.auto_harvest } : {}),
    ...(e.kind === 'harvested' ? { yield_g: r.yield_g ?? '' } : {}), ...(e.kind === 'discarded' ? { reason: r.reason ?? 'other' } : {}),
  }))
  const [run, busy, err] = useAction()
  const set = (k) => (x) => setF({ ...f, [k]: x.target.value })
  const save = (x) => { x.preventDefault(); run(async () => { await write(`${path}/${r.id}`, { method: 'PATCH', body: f }, REFRESH); onDone() }) }
  const mine = batches.filter((b) => b.id === r.seed_batch_id || (b.tracking !== 'ignored' && (b.crop_id == null || b.crop_id === r.crop_id)))
  return (
    <form className="mform" onSubmit={save}>
      <label>{dateLabel}<input type="date" required max={isoToday()} value={f[dateKey]} onChange={set(dateKey)} /></label>
      <label>Trays<input type="number" required min="1" step="1" value={f.trays} onChange={set('trays')} /></label>
      {e.kind === 'sown' && <>
        <label>Seed g/tray<input type="number" min="0" step="any" value={f.seed_g_per_tray} onChange={set('seed_g_per_tray')} placeholder="from guide" /></label>
        <label>Seed batch<select value={f.seed_batch_id} onChange={set('seed_batch_id')}><option value="">None</option>{mine.map((b) => <option key={b.id} value={b.id}>{b.batch_ref} · {b.crop_name}</option>)}</select></label>
        <label>Medium<input maxLength={100} value={f.medium} onChange={set('medium')} /></label>
        <label className="inline"><input type="checkbox" checked={f.auto_harvest} onChange={(x) => setF({ ...f, auto_harvest: x.target.checked })} />Harvest automatically when old enough</label>
      </>}
      {e.kind === 'harvested' && <label>Yield (g)<input type="number" required={r.automatic || r.yield_g != null} min="0" step="any" value={f.yield_g} onChange={set('yield_g')} /></label>}
      {e.kind === 'discarded' && <label>Reason<select value={f.reason} onChange={set('reason')}>{REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>}
      <label className="wide">Notes<input maxLength={2000} value={f.notes} onChange={set('notes')} /></label>
      <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Save</button><button type="button" onClick={onDone}>Cancel</button></div>
      <Err msg={err} />
    </form>
  )
}

// One crop sown on one day and still growing (p.ids: every sowing logged for it). Harvest takes some or all of its trays, with the weight now or later; Delete is for a sowing logged by mistake.
function ShelfTile({ p, today }) {
  const [f, setF] = useState(null)                     // null = closed, else the harvest being typed in
  const [run, busy, err, setErr] = useAction()
  const late = p.expected_harvest_on && day10(p.expected_harvest_on) < today
  const n = (t) => `${t} ${t === 1 ? 'tray' : 'trays'}`
  const harvest = (e) => {
    e.preventDefault()
    run(async () => { await write('/api/harvests', { body: { planting_ids: p.ids, harvested_on: today, trays: f.trays, yield_g: f.yield_g } }, REFRESH); setF(null) })
  }
  const gone = [p.trays_harvested && `${n(p.trays_harvested)} harvested`, p.trays_discarded && `${n(p.trays_discarded)} discarded`].filter(Boolean).join(' and ')
  const del = () => confirm(`Delete this sowing of ${p.crop_name} (${n(p.trays)}, sown ${fmtDay(day10(p.sown_on))})? This cannot be undone.${gone ? `\n\nThe ${gone} from it will be removed from your log and yields too.` : ''}\n\n${p.ids.length > 1 ? `It was logged ${p.ids.length} times; all of them go. To remove just one, use Delete in the log below.\n\n` : ''}If the trays were thrown away, use Discard under “Log trays” instead, so the loss is counted.`)
    && run(async () => { for (const i of p.ids) await write(`/api/plantings/${i}`, { method: 'DELETE' }, REFRESH) })
  return (
    <li className="tile">
      <div className="tile-t">{p.crop_name}</div>
      <div className="tile-n mono">{p.trays_remaining}<small>{p.trays_remaining === 1 ? ' tray' : ' trays'}</small></div>
      <div className="tile-s">Sown {fmtDay(day10(p.sown_on))}</div>
      <div className="tile-s">{p.expected_harvest_on ? <>Harvest ~{fmtDay(day10(p.expected_harvest_on))}{late && <span className="pill warn" style={{ marginLeft: 6 }}>Due</span>}</> : <Link to="/settings#crops">Set days to harvest</Link>}</div>
      {!p.auto_harvest && <div className="tile-s">Not harvested automatically</div>}
      {f ? (
        <form className="tile-form" onSubmit={harvest}>
          <label>Trays (of {p.trays_remaining})<input type="number" required autoFocus min="1" max={p.trays_remaining} step="1" value={f.trays} onChange={(e) => setF({ ...f, trays: e.target.value })} /></label>
          <label>Weight (g)<input type="number" min="0" step="any" placeholder="later" value={f.yield_g} onChange={(e) => setF({ ...f, yield_g: e.target.value })} /></label>
          <Err msg={err} />
          <div className="tile-act"><button type="submit" className="primary" disabled={busy}>Harvest</button><button type="button" className="plain linkbtn" onClick={() => { setF(null); setErr(null) }}>Cancel</button></div>
        </form>
      ) : <>
        <Err msg={err} />
        <div className="tile-act">
          <button type="button" className="plain linkbtn" disabled={busy} aria-label={`Harvest ${p.crop_name}`} onClick={() => setF({ trays: p.trays_remaining, yield_g: '' })}>Harvest</button>
          <button type="button" className="plain linkbtn danger" disabled={busy} aria-label={`Delete ${p.crop_name}`} onClick={del}>Delete</button>
        </div>
      </>}
    </li>
  )
}

export default function TrayLog() {
  const plantingsR = useResource(keys.plantings)
  const harvestsR = useResource(keys.harvests)
  const discardsR = useResource(keys.discards)
  const cropsR = useResource(keys.crops)
  const batchesR = useResource('/api/seed-batches')
  const [kind, setKind] = useState('all')
  const [range, setRange] = useState('90')
  const [crop, setCrop] = useState('')
  const [run, , err] = useAction()
  const [editing, setEditing] = useState(null)
  const plantings = plantingsR.data?.plantings ?? NONE
  const harvests = harvestsR.data?.harvests ?? NONE
  const discards = discardsR.data?.discards ?? NONE
  const byId = useMemo(() => new Map(plantings.map((p) => [p.id, p])), [plantings])
  const today = isoToday()

  const events = useMemo(() => {
    const ev = []
    for (const p of plantings) ev.push({ key: `s${p.id}`, kind: 'sown', row: p, date: day10(p.sown_on), crop_id: p.crop_id, crop: p.crop_name, trays: p.trays, planting: p, detail: p.seed_g_per_tray ? `${num(p.seed_g_per_tray)} g seed/tray${p.seed_batch_ref ? ` · ${p.seed_batch_ref}` : ''}` : (p.seed_batch_ref || ''), cost: p.tray_cost != null ? p.tray_cost * p.trays : null, per: p.tray_cost, snap: p.cost_snapshot, del: `/api/plantings/${p.id}`, delMsg: `Delete this ${p.crop_name} sowing? Its harvests and discards go with it.` })
    for (const h of harvests) { const p = byId.get(h.planting_id); ev.push({ key: `h${h.id}`, kind: 'harvested', row: h, date: day10(h.harvested_on), crop_id: h.crop_id, crop: h.crop_name, trays: h.trays, planting: p, detail: h.automatic ? `Harvested automatically after ${h.days_to_harvest} days · not weighed` : h.yield_g == null ? `Not weighed yet · ${h.days_to_harvest} days` : `${num(h.yield_g)} g · ${num(h.yield_g_per_tray)} g/tray · ${h.days_to_harvest} days`, cost: p?.tray_cost != null ? p.tray_cost * h.trays : null, per: p?.tray_cost, snap: p?.cost_snapshot, del: `/api/harvests/${h.id}`, delMsg: h.automatic ? `Put ${h.trays === 1 ? 'this tray' : `these ${h.trays} trays`} of ${h.crop_name} back on the shelves? They will stay there until you log a harvest yourself.` : `Delete this ${h.crop_name} harvest?` }) }
    for (const d of discards) { const p = byId.get(d.planting_id); ev.push({ key: `d${d.id}`, kind: 'discarded', row: d, date: day10(d.discarded_on), crop_id: d.crop_id, crop: d.crop_name, trays: d.trays, planting: p, detail: reasonText[d.reason] ?? d.reason ?? '', cost: p?.tray_cost != null ? p.tray_cost * d.trays : null, per: p?.tray_cost, snap: p?.cost_snapshot, del: `/api/discards/${d.id}`, delMsg: `Delete this ${d.crop_name} discard?` }) }
    return ev.sort((a, b) => b.date.localeCompare(a.date) || b.key.localeCompare(a.key))
  }, [plantings, harvests, discards, byId])

  const from = range === 'all' ? '0000-00-00' : addDays(today, -Number(range))
  const shown = events.filter((e) => (kind === 'all' || e.kind === kind) && e.date >= from && (!crop || String(e.crop_id) === crop))
  const [page, more] = useMore(shown, 30, `${kind}|${range}|${crop}`)
  const growing = bySowing(plantings.filter((p) => p.trays_remaining > 0)).sort((a, b) => (day10(a.expected_harvest_on) || '9').localeCompare(day10(b.expected_harvest_on) || '9'))
  const week = addDays(today, -6)
  const trayStats = {
    growing: growing.reduce((a, p) => a + p.trays_remaining, 0),
    harvested: harvests.filter((h) => day10(h.harvested_on) >= week).reduce((a, h) => a + h.trays, 0),
    grams: harvests.filter((h) => day10(h.harvested_on) >= week).reduce((a, h) => a + Number(h.yield_g), 0),
    lost: discards.filter((d) => day10(d.discarded_on) >= addDays(today, -29)).reduce((a, d) => a + d.trays, 0),
  }
  const lostCost = shown.filter((e) => e.kind === 'discarded' && e.cost != null).reduce((a, e) => a + e.cost, 0)
  const unweighed = harvests.filter((h) => h.automatic).reduce((a, h) => a + h.trays, 0)
  const uncosted = plantings.filter((p) => p.tray_cost == null).length

  const backfill = () => run(async () => { await write('/api/snapshots/backfill', {}, ['/api/plantings', '/api/orders', '/api/sales']) })
  const crops = cropsR.data?.crops ?? []
  const used = [...new Map(events.map((e) => [e.crop_id, e.crop])).entries()].sort((a, b) => a[1].localeCompare(b[1]))

  return (
    <div className="dash">
      <PageHead title="Tray log" sub="Everything sown, harvested and thrown away, with what each tray cost on the day." />
      <div className="stat-grid four">
        <div className="stat"><div className="stat-l">Growing now</div><div className="stat-v">{trayStats.growing}</div><div className="stat-s mono">trays on the shelves</div></div>
        <div className="stat"><div className="stat-l">Harvested</div><div className="stat-v">{trayStats.harvested}</div><div className="stat-s mono">trays · {num(trayStats.grams / 1000, 1)} kg · last 7 days</div></div>
        <div className="stat"><div className="stat-l">Thrown away</div><div className="stat-v">{trayStats.lost}</div><div className="stat-s mono">trays · last 30 days</div></div>
        <div className="stat hl"><div className="stat-l">Lost to waste</div><div className="stat-v">{gbp(lostCost)}</div><div className="stat-s mono">cost of discards shown below</div></div>
      </div>

      <LogForm plantings={plantings} crops={crops} batches={batchesR.data?.batches ?? []} />

      {growing.length > 0 && (
        <Card id="growing-h" title="On the shelves" aside={<span className="mono muted">{growing.length} {growing.length === 1 ? 'sowing' : 'sowings'}</span>}>
          <ul className="tiles">
            {growing.map((p) => <ShelfTile key={p.key} p={p} today={today} />)}
          </ul>
        </Card>
      )}

      <Card id="ledger-h" title="Log"
        aside={<div className="filters">
          <Seg label="Event" value={kind} onChange={setKind} options={[['all', 'All'], ['sown', 'Sown'], ['harvested', 'Harvested'], ['discarded', 'Discarded']]} />
          <select aria-label="Crop" value={crop} onChange={(e) => setCrop(e.target.value)}><option value="">All crops</option>{used.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>
          <Seg label="Period" value={range} onChange={setRange} options={[['30', '30 days'], ['90', '90 days'], ['365', '1 year'], ['all', 'All']]} />
        </div>}>
        <Status res={plantingsR} empty={plantingsR.data && shown.length === 0} emptyText="Nothing logged in this view yet." />
        {unweighed > 0 && <p className="foot">{unweighed} {unweighed === 1 ? 'tray was' : 'trays were'} harvested automatically because {unweighed === 1 ? 'it' : 'they'} passed the crop’s <Link to="/settings#crops">days to harvest</Link>. Press “Add weight” to count {unweighed === 1 ? 'it' : 'them'} in your yields.</p>}
        {uncosted > 0 && (
          <p className="foot warn">{uncosted} {uncosted === 1 ? 'sowing has' : 'sowings have'} no cost logged. Add the missing recipe or price under <Link to="/costs">Costs</Link>, then <button type="button" className="plain linkbtn" onClick={backfill}>log them using the prices of the day they were sown</button>.</p>
        )}
        <Err msg={err} />
        {shown.length > 0 && (
          <div className="scroll"><table className="tbl">
            <thead><tr><th>Date</th><th>Event</th><th>Crop</th><th className="r">Trays</th><th>Detail</th><th className="r">Cost / tray</th><th className="r">Cost</th><th /></tr></thead>
            <tbody>{page.map((e) => (editing === e.key ? (
              <tr key={e.key}><td colSpan={8}><b>{e.crop}</b><EditRow e={e} batches={batchesR.data?.batches ?? NONE} onDone={() => setEditing(null)} /></td></tr>
            ) : (
              <tr key={e.key}>
                <td>{fmtDay(e.date)}</td>
                <td><span className={`chip ${KIND[e.kind][1]}`}>{KIND[e.kind][0]}</span></td>
                <td className="cust">{e.crop}</td>
                <td className="r mono">{e.trays}</td>
                <td className="items">{e.detail || '—'}{e.row.notes && <small className="in-each">{e.row.notes}</small>}</td>
                <td className="r"><CostCell value={e.per} snapshot={e.snap} /></td>
                <td className="r mono">{e.cost == null ? '—' : gbp(e.cost)}</td>
                <td className="r act"><button type="button" className="plain linkbtn" onClick={() => setEditing(e.key)}>{e.kind === 'harvested' && e.row.yield_g == null ? 'Add weight' : 'Edit'}</button><button type="button" className="plain linkbtn danger" onClick={() => confirm(e.delMsg) && run(() => write(e.del, { method: 'DELETE' }, REFRESH))}>{e.row.automatic ? 'Still growing' : 'Delete'}</button></td>
              </tr>
            )))}</tbody>
          </table></div>
        )}
        {more}
      </Card>
    </div>
  )
}
