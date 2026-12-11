import { useState } from 'react'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { CHANGES, keys, useResource, write } from './data.jsx'
import { Btn, Empty, Err, Field, Form, Head, Seg, Sheet, Stat, Stepper, Tag, Wait, ask, toast, tryTo, useSave, useSome } from './kit.jsx'
import { NONE, addDays, day10, fmtDay, fmtShort, grams, isoToday, money, num, pct, plural, sum } from './lib.js'
import { Tabs } from './nav.jsx'
import { REASONS, SowingForm, reasonName } from './Trays.jsx'
import { Weight, readWeight, weightOf } from './Weight.jsx'

const weighedTrays = (h) => h.weighed_trays ?? h.trays                // the weight can be for only some of the trays
const unweighed = (h) => h.yield_g == null && !h.automatic           // trays that left by themselves were never weighed, so nobody is asked

// Every tray ever sown and what became of it. Weights you did not have to hand at harvest go in here, straight into the row.
export default function History() {
  const res = useResource(keys.plantings)
  const harvests = useResource(keys.harvests).data?.harvests ?? NONE
  const discards = useResource(keys.discards).data?.discards ?? NONE
  const plantings = res.data?.plantings ?? NONE
  const [show, setShow] = useState('all')
  const [crop, setCrop] = useState('')
  const [open, setOpen] = useState(null)
  const of = (p) => ({ p, h: harvests.filter((h) => h.planting_id === p.id), d: discards.filter((d) => d.planting_id === p.id) })
  const rows = plantings.map(of).filter(({ p, h }) => (!crop || String(p.crop_id) === crop) && (show === 'all' || (show === 'weigh' ? h.some(unweighed) : p.trays_discarded > 0)))
  const toWeigh = plantings.filter((p) => harvests.some((h) => h.planting_id === p.id && unweighed(h))).length
  const [shown, more] = useSome(rows, 40, `${show}${crop}`)
  const crops = [...new Map(plantings.map((p) => [p.crop_id, p.crop_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const month = addDays(isoToday(), -29)
  const recent = harvests.filter((h) => day10(h.harvested_on) >= month), weighed = recent.filter((h) => h.yield_g != null)
  const sown = sum(plantings.filter((p) => day10(p.sown_on) >= month), (p) => p.trays), lost = sum(discards.filter((d) => d.discarded_on >= month), (d) => d.trays)
  const current = plantings.find((p) => p.id === open)
  const toCheck = discards.filter((d) => d.check_note && !d.checked_on)        // losses the farm's other records do not agree with
  return (
    <>
      <Head title="History"><Tabs of="/trays" /></Head>
      <Wait res={res} />
      {res.data && !plantings.length && <Empty art={<Icon name="history" size={56} />} title="Nothing sown yet">Every tray you sow is kept here, with what it gave.</Empty>}
      {toCheck.length > 0 && <div className="panel mb"><h3 className="row"><Icon name="alert" />Check these losses ({sum(toCheck, (d) => d.trays)} trays)</h3>
        <ul className="rows">{toCheck.map((x) => <li key={x.id}><CropArt id={x.crop_id} size={34} />
          <span className="grow"><b>{shortName(x.crop_name)}</b>: {plural(x.trays, 'tray')} sown {fmtDay(x.sown_on)}<small>{x.check_note}</small></span>
          <Btn className="small" icon="check" onClick={() => tryTo(() => write(`/api/discards/${x.id}/checked`, { body: {} }, CHANGES.trays), 'Kept as lost')}>They were lost</Btn>
          <Btn className="small" icon="undo" onClick={async () => { if (await ask({ title: 'Put them back on the shelf?', text: `The record of ${plural(x.trays, 'tray')} lost is removed. Only do this if they are still there, or write down their harvest straight after.`, yes: 'Put back' })) tryTo(() => write(`/api/discards/${x.id}`, { method: 'DELETE' }, CHANGES.trays), 'Back on the shelf') }}>Put back</Btn></li>)}</ul></div>}
      {plantings.length > 0 && <>
        <div className="stats mb"><Stat label="Sown, 30 days" value={num(sown)} sub="trays" /><Stat label="Harvested, 30 days" value={num(sum(recent, (h) => h.trays))} sub="trays" /><Stat label="Weight, 30 days" value={grams(sum(weighed, (h) => h.yield_g))} sub={weighed.length ? `${grams(sum(weighed, (h) => h.yield_g) / sum(weighed, weighedTrays))} a tray` : 'nothing weighed'} /><Stat label="Lost, 30 days" value={sown ? pct(lost / sown) : '—'} sub={plural(lost, 'tray')} /></div>
        <div className="row wrap mb">
          <Seg label="Show" value={show} onChange={setShow} options={[['all', 'Everything'], ['weigh', `To weigh${toWeigh ? ` ${toWeigh}` : ''}`, 'scales'], ['lost', 'Lost', 'trash']]} />
          <select aria-label="Crop" value={crop} onChange={(e) => setCrop(e.target.value)} style={{ width: 210 }}><option value="">All crops</option>{crops.map(([id, n]) => <option key={id} value={id}>{shortName(n)}</option>)}</select>
        </div>
        <div className="panel scroll-x">
          <table className="table hist"><thead><tr><th>Crop</th><th>Sown</th><th className="r">Trays</th><th>What became of it</th><th className="r">Weight</th><th className="r">Cost</th></tr></thead>
            <tbody>{shown.map(({ p, h, d }) => {
              const un = h.filter((x) => x.yield_g == null), got = h.filter((x) => x.yield_g != null)
              const asked = h.filter(unweighed)
              const one = un.length === 1 ? un[0] : asked.length === 1 ? asked[0] : null     // the one cut a weight typed in the row belongs to
              return (
                <tr key={p.id} className="hit" onClick={() => setOpen(p.id)}>
                  <td><button type="button" className="with-art" onClick={() => setOpen(p.id)}><CropArt id={p.crop_id} size={30} />{shortName(p.crop_name)}</button></td>
                  <td>{fmtDay(p.sown_on)}</td>
                  <td className="r mono">{p.trays}</td>
                  <td><span className="row wrap" style={{ gap: 5 }}>{p.trays_remaining > 0 && <Tag tone="good">{p.trays_remaining === p.trays ? 'Growing' : `${p.trays_remaining} growing`}</Tag>}{h.length > 0 && <Tag>{`Harvested ${[...new Set([h.at(-1), h[0]].map((x) => fmtShort(x.harvested_on)))].join(' to ')}`}</Tag>}{d.map((x) => <Tag key={x.id} tone="bad">{x.trays} lost: {reasonName(x.reason).toLowerCase()}</Tag>)}</span></td>
                  <td className="r mono" onClick={(e) => one && e.stopPropagation()}>{one ? <Weigh key={one.id} h={one} which={h.length > 1 ? fmtShort(one.harvested_on) : null} /> : got.length ? <>{grams(sum(got, (x) => x.yield_g))}{got.some((x) => weighedTrays(x) < x.trays) && <small className="part-w">{sum(got, weighedTrays)} of {sum(h, (x) => x.trays)} weighed</small>}</> : asked.length ? <button type="button" className="textlink">Weigh {asked.length} cuts</button> : '—'}</td>
                  <td className="r mono" title={(p.cost_missing ?? []).join('; ')}>{p.total_cost == null ? '—' : money(p.total_cost)}</td>
                </tr>
              )
            })}</tbody></table>
          {!rows.length && <p className="muted" style={{ padding: 16 }}>{show === 'weigh' ? 'Everything has been weighed.' : 'Nothing here.'}</p>}
        </div>
        {more}
      </>}
      {current && <OneSowing {...of(current)} onClose={() => setOpen(null)} />}
    </>
  )
}

function Weigh({ h, which }) {
  const [v, setV] = useState('')
  const save = () => v !== '' && Number(v) > 0 && tryTo(() => write(`/api/harvests/${h.id}`, { method: 'PATCH', body: { yield_g: Number(v) } }, CHANGES.trays), `${num(v)} g saved`)
  const about = [which && `${plural(h.trays, 'tray')}, ${which}`, h.snipped_g > 0 && `+${grams(h.snipped_g)} snipped`].filter(Boolean)
  return <form className="weigh-in" onSubmit={(e) => { e.preventDefault(); save() }}><input type="number" inputMode="decimal" min="0" step="any" placeholder="g" aria-label={`Weight of ${h.crop_name} harvested ${fmtDay(h.harvested_on)}, grams`} value={v} onChange={(e) => setV(e.target.value)} onBlur={save} />{about.map((t) => <small key={t} className="part-w">{t}</small>)}</form>
}

function OneSowing({ p, h, d, onClose }) {
  return (
    <Sheet tone="sow" title={shortName(p.crop_name)} sub={`${plural(p.trays, 'tray')} sown ${fmtDay(p.sown_on)}`} art={<CropArt id={p.crop_id} size={46} />} onClose={onClose}>
      {h.length > 0 && <div className="group"><h3><Icon name="harvest" />Harvested</h3>{h.map((x) => <OneHarvest key={`${x.id}|${x.yield_g}|${x.trays}`} h={x} />)}</div>}
      {d.length > 0 && <div className="group"><h3><Icon name="trash" />Thrown away</h3>{d.map((x) => <OneLoss key={`${x.id}|${x.trays}|${x.reason}|${x.discarded_on}`} x={x} p={p} />)}</div>}
      <div className="group"><h3><Icon name="sow" />The sowing</h3><SowingForm p={p} onDone={onClose} /></div>
    </Sheet>
  )
}

/** A loss, put right where it is: how many, why, when and the note. */
function OneLoss({ x, p }) {
  const [f, setF] = useState({ trays: x.trays, reason: x.reason, discarded_on: x.discarded_on, notes: x.notes ?? '' })
  const [run, busy, err] = useSave()
  const changed = Number(f.trays) !== x.trays || f.reason !== x.reason || f.discarded_on !== x.discarded_on || f.notes !== (x.notes ?? '')
  const most = x.trays + p.trays_remaining + p.trays_unweighed              // trays the app wrote down as harvested can be taken back by a loss
  const left = p.trays_remaining + x.trays - (Number(f.trays) || 0)
  const save = () => run(async () => {
    await write(`/api/discards/${x.id}`, { method: 'PATCH', body: { trays: Number(f.trays), reason: f.reason, discarded_on: f.discarded_on, notes: f.notes || null } }, CHANGES.trays)
    toast('Loss corrected')
  })
  return (
    <div className="panel"><Form onSave={save}>
      <div className="two"><div className="field"><span>Trays lost</span><Stepper small value={f.trays} min={1} max={most} label="trays lost" onChange={(v) => setF({ ...f, trays: v })} /></div>
        <Field label="Day"><input type="date" min={day10(p.sown_on)} max={isoToday()} value={f.discarded_on} onChange={(e) => setF({ ...f, discarded_on: e.target.value })} /></Field></div>
      <div className="two">
        <Field label="Why"><select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}>{REASONS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field>
        <Field label="Note"><input type="text" maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
      {Number(f.trays) !== x.trays && <p className="muted" role="status"><b>After saving:</b> {left >= 0 ? `${plural(left, 'tray')} of this sowing still growing` : `${plural(-left, 'tray')} taken back from the harvest the app wrote down`}.</p>}
      <Err msg={err} />
      <div className="row wrap">{changed && <Btn className="small" kind="primary" icon="check" busy={busy} onClick={save}>Save</Btn>}<Btn className="small" icon="undo" onClick={() => tryTo(() => write(`/api/discards/${x.id}`, { method: 'DELETE' }, CHANGES.trays), 'Back on the shelf')}>Put back on the shelf</Btn></div>
      <button type="submit" hidden />
    </Form></div>
  )
}

function OneHarvest({ h }) {
  const [f, setF] = useState({ trays: h.trays, weight: weightOf(h), harvested_on: day10(h.harvested_on) })
  const [run, busy, err] = useSave()
  const w = readWeight(f.weight, Number(f.trays) || 1)
  const changed = Number(f.trays) !== h.trays || JSON.stringify(w) !== JSON.stringify(readWeight(weightOf(h), h.trays)) || f.harvested_on !== day10(h.harvested_on)
  const save = () => run(async () => { await write(`/api/harvests/${h.id}`, { method: 'PATCH', body: { trays: Number(f.trays), yield_g: w.grams, weighed_trays: w.weighed, tray_weights: w.each, harvested_on: f.harvested_on } }, CHANGES.trays); toast('Saved') })
  const remove = async () => {
    if (await ask({ title: 'Not harvested after all?', text: `${plural(h.trays, 'tray')} go back on the shelf.`, yes: 'Put back' })) await tryTo(() => write(`/api/harvests/${h.id}`, { method: 'DELETE' }, CHANGES.trays), 'Back on the shelf')
  }
  return (
    <div className="panel"><Form onSave={save}>
      <div className="two"><div className="field"><span>Trays</span><Stepper small value={f.trays} min={1} label="trays" onChange={(v) => setF({ ...f, trays: v })} /></div>
        <Field label="Day"><input type="date" max={isoToday()} value={f.harvested_on} onChange={(e) => setF({ ...f, harvested_on: e.target.value })} /></Field></div>
      <Weight value={f.weight} trays={Number(f.trays) || 1} onChange={(weight) => setF({ ...f, weight })} />
      {h.yield_g == null && h.snipped_g > 0 && <p className="muted">{grams(h.snipped_g)} was snipped earlier and is added to what you type.</p>}
      <Err msg={err} />
      <div className="row">{changed && <Btn className="small" kind="primary" icon="check" busy={busy} onClick={save}>Save</Btn>}<Btn className="small" icon="undo" onClick={remove}>Put back on the shelf</Btn>{h.automatic && <small className="muted">Written down by the app</small>}</div>
      <button type="submit" hidden />
    </Form></div>
  )
}
