import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keys, useResource } from './data.jsx'
import { Card, PageHead, Seg, Status, fmtDay, fmtShort, isoToday, num } from './ui.jsx'

// Planting forecast: how many trays to sow, of what, and by which day, to meet orders and standing orders.
// Worked out on the server from pack weights, mixes, your logged yield and days to harvest. Anything it cannot work out is listed
// as missing (with where to fix it) rather than guessed.
const FIX = {
  pack_weights: ['Pack weight missing', 'Say how many grams are in one unit you sell.', '/customers?tab=packs'],
  product_crops: ['Product has no microgreens listed', 'Say which microgreens, and how many grams, go in this product.', '/products'],
  mix_components: ['Mix recipe missing', 'Say what each mix is made of.', '/crops'],
  yield: ['No harvest logged yet', 'Log a harvest so grams per tray is known.', '/tray-log'],
  days_to_harvest: ['Days to harvest missing', 'Set days to harvest in the planting guide.', '/growing'],
}

export default function Forecast() {
  const [days, setDays] = useState(14)
  const res = useResource(keys.forecast(days))
  const data = res.data
  const today = isoToday()
  const groups = useMemo(() => {
    const map = new Map()
    for (const it of data?.items ?? []) { if (!map.has(it.sow_by)) map.set(it.sow_by, []); map.get(it.sow_by).push(it) }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [data])
  const perCrop = useMemo(() => {
    const m = new Map()
    for (const it of data?.items ?? []) {
      const c = m.get(it.crop_id) ?? { id: it.crop_id, name: it.crop_name, needed: 0, have: 0, sow: 0, grams: 0, unknown: false }
      c.needed += it.trays_needed ?? 0; c.have += it.already_sown; c.sow += it.trays_to_sow ?? 0; c.grams += it.grams_needed
      if (it.trays_to_sow == null) c.unknown = true
      m.set(it.crop_id, c)
    }
    return [...m.values()].sort((a, b) => b.sow - a.sow || a.name.localeCompare(b.name))
  }, [data])
  const totalSow = perCrop.reduce((a, c) => a + c.sow, 0)
  const overdue = (data?.items ?? []).filter((i) => i.sow_by < today && i.trays_to_sow > 0)
  const missing = data ? Object.entries(FIX).flatMap(([k, [title, hint, to]]) => (data.missing[k] ?? []).map((m) => ({ k, title, hint, to, name: m.crop_name ?? m.product_name, unit: m.unit }))) : []

  return (
    <div className="dash">
      <PageHead title="Planting forecast" sub="What to sow, and on which day, to fill your orders and standing orders.">
        <Seg label="Look ahead" value={String(days)} onChange={(v) => setDays(Number(v))} options={[['14', '14 days'], ['28', '4 weeks'], ['56', '8 weeks']]} />
      </PageHead>

      <div className="stat-grid four">
        <div className="stat hl"><div className="stat-l">Trays to sow</div><div className="stat-v">{num(totalSow)}</div><div className="stat-s mono">next {days} days of deliveries</div></div>
        <div className="stat"><div className="stat-l">Crops</div><div className="stat-v">{perCrop.filter((c) => c.sow > 0).length}</div><div className="stat-s mono">with something to sow</div></div>
        <div className="stat"><div className="stat-l">Overdue</div><div className={`stat-v${overdue.length ? ' neg' : ''}`}>{num(overdue.reduce((a, i) => a + i.trays_to_sow, 0))}</div><div className="stat-s mono">trays past their sow day</div></div>
        <div className="stat"><div className="stat-l">Already sown</div><div className="stat-v">{num(perCrop.reduce((a, c) => a + c.have, 0))}</div><div className="stat-s mono">trays counted against the need</div></div>
      </div>

      {missing.length > 0 && (
        <Card id="gaps-h" title="Needs your input" aside={<span className="pill warn">{missing.length} {missing.length === 1 ? 'gap' : 'gaps'}</span>}>
          <p className="lede">The forecast never guesses. These crops are left out or incomplete until you fill the gap:</p>
          <ul className="plain-list">{missing.map((m, i) => (
            <li key={i}><b>{m.name}</b>{m.unit ? ` (per ${m.unit})` : ''} · {m.title}. <Link to={m.to}>{m.hint}</Link></li>
          ))}</ul>
          {data.missing.rota_anchor && <p className="foot warn">Some customers are on alternate weeks. <Link to="/farm-week">Set which week is week 1</Link>.</p>}
        </Card>
      )}

      <div className="two-col fc">
        <Card id="fc-days-h" title="Sow by day" aside={<span className="mono muted">{fmtShort(data?.from)} – {fmtShort(data?.to)} deliveries</span>}>
          <Status res={res} empty={data && groups.length === 0} emptyText={`Nothing to sow for the orders and standing orders in the next ${days} days.`} />
          {groups.length > 0 && (
            <ol className="sow tall">
              {groups.map(([date, items]) => (
                <li key={date} className={date < today ? 'late' : date === today ? 'now' : ''}>
                  <div className="sow-day">
                    <b>{date === today ? `Today · ${fmtDay(date)}` : fmtDay(date)}</b>
                    {date < today && <span className="pill warn">Overdue</span>}
                    <span className="mono muted">{num(items.reduce((a, i) => a + (i.trays_to_sow ?? 0), 0))} trays</span>
                  </div>
                  <ul>
                    {items.map((it) => (
                      <li key={`${it.crop_id}`} className="fc-row">
                        <span>{it.crop_name}<small className="muted"> · harvest in {it.days_to_harvest} days · {num(it.grams_needed)} g wanted{it.already_sown > 0 ? ` · ${it.already_sown} already sown` : ''}</small></span>
                        <b className="mono">{it.trays_to_sow == null ? 'no yield yet' : it.trays_to_sow === 0 ? 'covered' : `${it.trays_to_sow} ${it.trays_to_sow === 1 ? 'tray' : 'trays'}`}</b>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          )}
          <p className="foot">Sow days follow your planting and harvest days in <Link to="/farm-week">Farm week</Link>. Log what you sow on the <Link to="/tray-log">Tray log</Link>.</p>
        </Card>

        <Card id="fc-crops-h" title="By crop">
          <Status res={res} empty={data && perCrop.length === 0} emptyText="No crops needed in this window." />
          {perCrop.length > 0 && (
            <div className="scroll"><table className="tbl">
              <thead><tr><th>Crop</th><th className="r">Wanted</th><th className="r">Sown</th><th className="r">To sow</th></tr></thead>
              <tbody>{perCrop.map((c) => (
                <tr key={c.id}><td className="cust">{c.name}</td><td className="r mono">{num(c.grams)} g</td><td className="r mono">{c.have}</td><td className="r mono"><b>{c.unknown ? '—' : c.sow}</b></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      </div>
    </div>
  )
}
