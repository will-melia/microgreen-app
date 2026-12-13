import { useState } from 'react'
import { Link } from 'react-router-dom'
import { shortName } from './art/art.jsx'
import Icon from './art/icons.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Chips, Wait } from './kit.jsx'
import { NONE, addDays, day10, fmt, isoToday, plural, sum } from './lib.js'

const PERIODS = [['91', '3 months'], ['365', '12 months'], ['', 'Everything']]
const full = (iso) => fmt(iso, { day: 'numeric', month: 'short', year: 'numeric' })

// What was sown, when, and from which bag of seed: the paper an environmental health inspector asks for.
export default function SeedRecord() {
  const res = useResource(keys.plantings)
  const seed = useResource(keys.seed)
  const farm = useResource(keys.me).data?.farm
  const [days, setDays] = useState('365')
  const bags = new Map((seed.data?.batches ?? NONE).map((b) => [b.id, b]))
  const from = days ? addDays(isoToday(), -Number(days)) : ''

  // one line for each day, crop and bag, however many groups it was sown in
  const lines = new Map()
  for (const p of res.data?.plantings ?? NONE) {
    const on = day10(p.sown_on)
    if (on < from) continue
    const key = `${on}|${p.crop_id}|${p.seed_batch_id}`
    const line = lines.get(key) ?? lines.set(key, { key, on, crop: shortName(p.crop_name), batch: p.seed_batch_ref, supplier: bags.get(p.seed_batch_id)?.supplier, trays: 0 }).get(key)
    line.trays += p.trays
  }
  const rows = [...lines.values()].sort((a, b) => b.on.localeCompare(a.on) || a.crop.localeCompare(b.crop))
  const missing = sum(rows.filter((r) => !r.batch), (r) => r.trays)
  const ready = res.data && seed.data

  return (
    <div className="paper-wrap">
      <div className="paper-bar noprint">
        <Link className="btn" to="/trays/seed"><Icon name="left" /><span>Seed</span></Link>
        <Chips label="How far back" value={days} onChange={setDays} options={PERIODS} />
        <span className="grow" />
        <Btn kind="primary" icon="print" disabled={!ready || !rows.length} onClick={() => window.print()}>Print</Btn>
      </div>
      <Wait res={res.data ? seed : res} />
      {ready && missing > 0 && <p className="say warn noprint mb">{plural(missing, 'tray')} here {missing === 1 ? 'has' : 'have'} no batch number. Choose the seed bag for the sowing in History.<Link to="/trays/history">Open History</Link></p>}
      {ready && (
        <div className="paper">
          <header>
            <div><h1>Seed record</h1><p>{rows.length ? `Sowings from ${full(rows.at(-1).on)} to ${full(rows[0].on)}` : 'No sowings in this time'}</p><p className="paper-sub">Made {full(isoToday())}</p></div>
            {farm && <div className="r"><div className="paper-farm">{farm.name}</div>{[farm.addressLine1, farm.addressLine2, farm.town, farm.county, farm.postcode].filter(Boolean).map((t, i) => <div key={i}>{t}</div>)}</div>}
          </header>
          {rows.length > 0 && <table>
            <thead><tr><th>Sown</th><th>Crop</th><th className="r">Trays</th><th>Seed batch number</th><th>Supplier</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.key}><td>{full(r.on)}</td><td>{r.crop}</td><td className="r">{r.trays}</td><td style={{ overflowWrap: 'anywhere' }}>{r.batch ?? 'Not recorded'}</td><td>{r.supplier ?? '—'}</td></tr>)}</tbody>
          </table>}
        </div>
      )}
    </div>
  )
}
