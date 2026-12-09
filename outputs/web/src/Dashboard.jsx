import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from './auth.jsx'
import { bySowing, useResource } from './data.jsx'
import './Dashboard.css'

// ---------------------------------------------------------------- dates (ISO 'YYYY-MM-DD' strings, UTC, same as the server)
const isoToday = () => new Date().toISOString().slice(0, 10)
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const mondayOf = (iso) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7))
const day10 = (v) => (v ? String(v).slice(0, 10) : '')
const fmt = (iso, opts) => new Date(`${day10(iso)}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts })
const fmtDay = (iso) => fmt(iso, { weekday: 'short', day: 'numeric', month: 'short' })
const fmtShort = (iso) => fmt(iso, { day: 'numeric', month: 'short' })

const gbp = (v, dp = 0) => {
  if (v == null || Number.isNaN(v)) return '—'
  const s = Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })
  return `${v < 0 ? '−' : ''}£${s}`
}
const num = (v, dp = 0) => (v == null ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: dp }))

// Everything below reads from the shared cache (data.jsx): what is cached shows at once, and a fresh copy loads quietly behind it.
function useApi(path) {
  const r = useResource(path)
  return r.data ? { path, data: r.data } : r.error ? { path, error: r.error } : { loading: true }
}

function Card({ title, aside, children, className = '', id }) {
  return (
    <section className={`card ${className}`} aria-labelledby={id}>
      <header className="card-head">
        <h2 id={id}>{title}</h2>
        {aside && <div className="card-aside">{aside}</div>}
      </header>
      {children}
    </section>
  )
}

const Status = ({ state, empty, emptyText }) => {
  if (state.loading) return <p className="state">Loading…</p>
  if (state.error) return <p className="state err" role="alert">{state.error}</p>
  if (empty) return <p className="state">{emptyText}</p>
  return null
}

// ---------------------------------------------------------------- sales over time + headline numbers
const WEEKS = 13   // 13 weeks = the 90 days in the plan, rounded to whole Monday-to-Sunday weeks

async function fetchFinance(monday) {
  const starts = Array.from({ length: WEEKS }, (_, i) => addDays(monday, -7 * (WEEKS - 1 - i)))
  const all = await Promise.all([
    ...starts.map((s) => api(`/api/profit?from=${s}&to=${addDays(s, 6)}`)),
    api('/api/profit?period=month'),
  ])
  const bad = all.find((r) => !r.ok)
  if (bad) return { ok: false, error: bad.error || 'Could not load.' }
  const weeks = all.slice(0, WEEKS).map((r, i) => ({ start: starts[i], sales: r.revenue, cost: r.costs.total, profit: r.profit }))
  return { ok: true, weeks, month: all[WEEKS], missing: all.some((r) => r.recipe_lines_missing_cost > 0) }
}

function useFinance() {
  const monday = mondayOf(isoToday())
  const res = useResource(`dash:finance:${monday}`, () => fetchFinance(monday))
  return res.data ?? (res.error ? { error: res.error } : { loading: true })
}

function niceMax(v) {
  if (v <= 0) return 100
  const p = 10 ** Math.floor(Math.log10(v))
  const f = v / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}

function SalesChart({ weeks, showProfit }) {
  const wrap = useRef(null)
  const [w, setW] = useState(560)
  const [hover, setHover] = useState(null)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))))
    ro.observe(wrap.current)
    return () => ro.disconnect()
  }, [])

  const H = w < 480 ? 240 : 330, m = { t: 14, r: 18, b: 30, l: 48 }
  const iw = w - m.l - m.r, ih = H - m.t - m.b
  const vals = weeks.flatMap((k) => (showProfit ? [k.sales, k.profit] : [k.sales]))
  const top = niceMax(Math.max(...vals, 0))
  const lo = Math.min(...vals, 0)
  const bottom = lo < 0 ? -niceMax(-lo) : 0
  const x = (i) => m.l + (iw * i) / (weeks.length - 1)
  const y = (v) => m.t + ih * (1 - (v - bottom) / (top - bottom))
  const ticks = [...new Set([bottom, ...[1, 2, 3, 4].map((i) => bottom + ((top - bottom) * i) / 4)])]
  const path = (key) => weeks.map((k, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(k[key]).toFixed(1)}`).join('')
  const last = weeks.length - 1
  // the line up to the current (unfinished) week is solid; the final step is dashed so it reads as "so far"
  const solid = (key) => weeks.slice(0, last).map((k, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(k[key]).toFixed(1)}`).join('')
  const tail = (key) => `M${x(last - 1).toFixed(1)},${y(weeks[last - 1][key]).toFixed(1)}L${x(last).toFixed(1)},${y(weeks[last][key]).toFixed(1)}`
  const area = `${path('sales')}L${x(last)},${y(0)}L${x(0)},${y(0)}Z`

  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * w
    setHover(Math.max(0, Math.min(last, Math.round(((px - m.l) / iw) * last))))
  }
  const onKey = (e) => {
    if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? last) - 1))
    else if (e.key === 'ArrowRight') setHover((h) => Math.min(last, (h ?? last) + 1))
    else if (e.key === 'Escape') setHover(null)
  }
  const hk = hover == null ? null : weeks[hover]
  const labelEvery = w < 420 ? 4 : 2

  return (
    <div className="chart" ref={wrap}>
      <svg viewBox={`0 0 ${w} ${H}`} width={w} height={H} role="img" tabIndex={0}
        aria-label={`Weekly sales${showProfit ? ' and profit' : ''} for the last ${WEEKS} weeks. Use the arrow keys to read each week.`}
        onPointerMove={onMove} onPointerLeave={() => setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={m.l} x2={w - m.r} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis0' : 'grid'} />
            <text x={m.l - 8} y={y(t) + 4} textAnchor="end" className="tick">{gbp(t)}</text>
          </g>
        ))}
        {weeks.map((k, i) => (i % labelEvery === (last % labelEvery) ? (
          <text key={k.start} x={x(i)} y={H - 8} textAnchor="middle" className="tick">{fmtShort(k.start)}</text>
        ) : null))}

        <path d={area} className="area-sales" />
        <path d={solid('sales')} className="line sales" />
        <path d={tail('sales')} className="line sales dash" />
        {showProfit && <>
          <path d={solid('profit')} className="line profit" />
          <path d={tail('profit')} className="line profit dash" />
        </>}

        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} className="cross" />}
        {[['sales', 'sales'], ...(showProfit ? [['profit', 'profit']] : [])].map(([key, cls]) => {
          const i = hover ?? last
          return <circle key={key} cx={x(i)} cy={y(weeks[i][key])} r={5} className={`dot ${cls}`} />
        })}
      </svg>
      {hk && (
        <div className="tip" style={{ left: Math.min(Math.max(x(hover), 90), w - 90) }} role="status">
          <div className="tip-h">{hover === last ? 'This week so far' : `Week of ${fmtShort(hk.start)}`}</div>
          <div className="tip-r"><i className="key sales" /><b>{gbp(hk.sales)}</b><span>sales</span></div>
          {showProfit && <div className="tip-r"><i className="key profit" /><b>{gbp(hk.profit)}</b><span>profit</span></div>}
        </div>
      )}
    </div>
  )
}

function SalesPanel({ f }) {
  const [showProfit, setShowProfit] = useState(true)
  const [table, setTable] = useState(false)
  const range = f.weeks ? `${fmtShort(f.weeks[0].start)} – ${fmtShort(addDays(f.weeks[WEEKS - 1].start, 6))}` : ''
  return (
    <Card id="sales-h" className="sales" title="Sales over time" aside={<span className="mono muted">Last 3 months · weekly</span>}>
      <Status state={f} />
      {f.weeks && <>
        <div className="chart-bar">
          <div className="legend">
            <span><i className="key sales" />Sales</span>
            {showProfit && <span><i className="key profit" />Profit</span>}
          </div>
          <div className="chart-ctl">
            <label className="check"><input type="checkbox" checked={showProfit} onChange={(e) => setShowProfit(e.target.checked)} />Include profit</label>
            <button type="button" className="plain linkbtn" onClick={() => setTable(!table)} aria-pressed={table}>{table ? 'View chart' : 'View as table'}</button>
          </div>
        </div>
        {table ? (
          <div className="scroll"><table className="tbl">
            <caption className="sr">Weekly sales, cost and profit, {range}</caption>
            <thead><tr><th>Week of</th><th className="r">Sales</th><th className="r">Cost</th><th className="r">Profit</th></tr></thead>
            <tbody>{[...f.weeks].reverse().map((k) => (
              <tr key={k.start}><td>{fmtShort(k.start)}</td><td className="r">{gbp(k.sales, 2)}</td><td className="r">{gbp(k.cost, 2)}</td><td className={`r${k.profit < 0 ? ' neg' : ''}`}>{gbp(k.profit, 2)}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <SalesChart weeks={f.weeks} showProfit={showProfit} />}
        <p className="foot">Dashed line = this week, still in progress. Weeks run Monday to Sunday.</p>
      </>}
    </Card>
  )
}

function Stat({ label, value, sub, tone, kind }) {
  return (
    <div className={`stat ${kind || ''}`}>
      <div className="stat-l">{label}</div>
      <div className={`stat-v${tone === 'neg' ? ' neg' : ''}`}>{value}</div>
      <div className="stat-s mono">{sub}</div>
    </div>
  )
}

function StatsPanel({ f }) {
  const today = isoToday()
  const monday = mondayOf(today)
  const wk = f.weeks?.[WEEKS - 1]
  const mo = f.month
  const sub = { w: `${fmtShort(monday)} – ${fmtShort(addDays(monday, 6))}`, m: fmt(today, { month: 'long', year: 'numeric' }) }
  const tone = (v) => (v < 0 ? 'neg' : undefined)
  return (
    <Card id="stats-h" className="stats" title="This week and month">
      <Status state={f} />
      {wk && mo && <>
        <div className="stat-grid">
          <Stat label="Week sales" value={gbp(wk.sales)} sub={sub.w} />
          <Stat label="Month sales" value={gbp(mo.revenue)} sub={sub.m} />
          <Stat label="Week cost" value={gbp(wk.cost)} sub={sub.w} kind="cost" />
          <Stat label="Month cost" value={gbp(mo.costs.total)} sub={sub.m} kind="cost" />
          <Stat label="Week profit" value={gbp(wk.profit)} sub={sub.w} tone={tone(wk.profit)} kind="hl" />
          <Stat label="Month profit" value={gbp(mo.profit)} sub={sub.m} tone={tone(mo.profit)} kind="hl" />
        </div>
        {f.missing && <p className="foot warn">Some recipe ingredients have no price yet, so costs are understated and profit overstated.</p>}
      </>}
    </Card>
  )
}

// ---------------------------------------------------------------- planting forecast
function Forecast() {
  const today = isoToday()
  const s = useApi(`/api/forecast?from=${today}&to=${addDays(today, 13)}`)
  const days = useMemo(() => {
    const items = s.data?.items ?? []
    const map = new Map()
    for (const it of items) {
      if (it.trays_to_sow === 0) continue          // already sown, nothing to do
      if (!map.has(it.sow_by)) map.set(it.sow_by, [])
      map.get(it.sow_by).push(it)
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
  }, [s.data])
  const miss = s.data?.missing
  const gaps = miss ? ['pack_weights', 'product_crops', 'mix_components', 'yield', 'days_to_harvest'].reduce((a, k) => a + (miss[k]?.length ?? 0), 0) : 0
  return (
    <Card id="forecast-h" className="forecast" title="Planting forecast" aside={<Link to="/forecast" className="mono">Full forecast →</Link>}>
      <p className="lede">What to plant, and on which day.</p>
      <Status state={s} empty={s.data && days.length === 0} emptyText="Nothing to sow for the orders and standing orders in the next 14 days." />
      {days.length > 0 && (
        <ol className="sow">
          {days.map(([date, items]) => (
            <li key={date} className={date < today ? 'late' : date === today ? 'now' : ''}>
              <div className="sow-day">
                <b>{date === today ? 'Today' : fmtDay(date)}</b>
                {date < today && <span className="pill warn">Overdue</span>}
                {items.some((i) => i.trays_to_sow != null) && <span className="mono muted">{num(items.reduce((a, i) => a + (i.trays_to_sow ?? 0), 0))} trays</span>}
              </div>
              <ul>
                {items.map((it) => (
                  <li key={it.crop_id}>
                    <span>{it.crop_name}</span>
                    <b className="mono">{it.trays_to_sow == null ? 'no yield yet' : `${it.trays_to_sow} ${it.trays_to_sow === 1 ? 'tray' : 'trays'}`}</b>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {gaps > 0 && <p className="foot warn">Incomplete: {gaps} {gaps === 1 ? 'thing is' : 'things are'} missing (pack weights, mix recipes, yields or days to harvest), so some crops may not appear.</p>}
    </Card>
  )
}

// ---------------------------------------------------------------- this week's customer orders
async function fetchWeekOrders(monday, sunday) {
  const [orders, rota] = await Promise.all([api(`/api/orders?from=${monday}&to=${sunday}&lines=true`), api(`/api/rota/week?start=${monday}`)])
  if (!orders.ok) return { ok: false, error: orders.error }
  if (!rota.ok) return { ok: false, error: rota.error }
  const rows = orders.orders.filter((o) => o.status !== 'cancelled').map((o) => ({
    key: `o${o.id}`, date: o.delivery_date, customer: o.customer_name, total: o.total, kind: o.status === 'draft' ? 'draft' : 'verified', status: o.status,
    lines: o.lines.map((l) => ({ name: l.name ?? l.crop_name, qty: l.qty_ordered, unit: l.unit })),
  }))
  for (const d of rota.days) {
    const by = new Map()
    for (const l of d.lines) {
      if (l.has_order) continue
      if (!by.has(l.customer_id)) by.set(l.customer_id, { key: `r${d.date}-${l.customer_id}`, date: day10(d.date), customer: l.customer_name, total: null, kind: 'predicted', lines: [] })
      by.get(l.customer_id).lines.push({ name: l.name ?? l.crop_name, qty: l.qty, unit: l.unit })
    }
    rows.push(...by.values())
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.customer.localeCompare(b.customer))
  return { ok: true, rows, monday, sunday, needsAnchor: rota.needs_anchor }
}

function useWeekOrders() {
  const monday = mondayOf(isoToday())
  const sunday = addDays(monday, 6)
  const res = useResource(`dash:week:${monday}`, () => fetchWeekOrders(monday, sunday))
  return res.data ?? (res.error ? { error: res.error } : { loading: true })
}

const lineText = (l) => `${l.name} ×${num(l.qty)}`

function Orders() {
  const s = useWeekOrders()
  const [show, setShow] = useState('all')
  const today = isoToday()
  const rows = s.rows ?? []
  const verified = rows.filter((r) => r.kind === 'verified')
  const unverified = rows.filter((r) => r.kind !== 'verified')
  const shown = rows.filter((r) => show === 'all' || (show === 'verified') === (r.kind === 'verified'))
  const days = [...new Set(shown.map((r) => r.date))]
  return (
    <Card id="orders-h" className="orders" title="This week’s customer orders"
      aside={s.rows && <div className="seg" role="group" aria-label="Filter orders">
        {[['all', `All ${rows.length}`], ['verified', `Verified ${verified.length}`], ['unverified', `Unverified ${unverified.length}`]].map(([k, label]) => (
          <button key={k} type="button" className={`plain${show === k ? ' on' : ''}`} aria-pressed={show === k} onClick={() => setShow(k)}>{label}</button>
        ))}
      </div>}>
      <Status state={s} empty={s.rows && rows.length === 0} emptyText="No orders or standing orders due this week." />
      {s.rows && rows.length > 0 && <>
        <p className="lede"><b>{gbp(verified.reduce((a, r) => a + r.total, 0), 2)}</b> verified across {verified.length} {verified.length === 1 ? 'order' : 'orders'}
          {unverified.length > 0 && <> · {unverified.length} still to be confirmed</>}</p>
        <div className="scroll">
          <table className="tbl orders-t">
            <thead><tr><th>Customer</th><th>Order</th><th className="r">Value</th><th>Status</th></tr></thead>
            {days.map((d) => (
              <tbody key={d}>
                <tr className={`daystrip${d === today ? ' today' : ''}`}><th colSpan={4} scope="colgroup">{d === today ? `Today · ${fmtDay(d)}` : fmtDay(d)}</th></tr>
                {shown.filter((r) => r.date === d).map((r) => (
                  <tr key={r.key} className={r.kind === 'verified' ? '' : 'unv'}>
                    <td className="cust">{r.customer}</td>
                    <td className="items">{r.lines.length ? r.lines.map(lineText).join(', ') : '—'}</td>
                    <td className="r mono">{r.total == null ? '—' : gbp(r.total, 2)}</td>
                    <td>
                      <span className={`chip ${r.kind === 'verified' ? 'ok' : 'wait'}`}>{r.kind === 'verified' ? 'Verified' : 'Unverified'}</span>
                      <span className="chip-sub">{r.kind === 'predicted' ? 'predicted' : r.kind === 'draft' ? 'draft' : r.status === 'delivered' ? 'delivered' : ''}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
        {s.needsAnchor && <p className="foot warn">Set which week is “week 1” in settings so alternate-week standing orders are predicted correctly.</p>}
      </>}
    </Card>
  )
}

// ---------------------------------------------------------------- planted this week / latest harvested
function Planted() {
  const s = useApi('/api/plantings')
  const monday = mondayOf(isoToday())
  const rows = bySowing((s.data?.plantings ?? []).filter((p) => day10(p.sown_on) >= monday)).sort((a, b) => day10(a.sown_on).localeCompare(day10(b.sown_on)) || a.crop_name.localeCompare(b.crop_name))
  const trays = rows.reduce((a, p) => a + p.trays, 0)
  return (
    <Card id="planted-h" className="planted" title="Planted this week"
      aside={s.data && <span className="mono muted">{trays} {trays === 1 ? 'tray' : 'trays'} · {new Set(rows.map((r) => r.crop_id)).size} crops</span>}>
      <Status state={s} empty={s.data && rows.length === 0} emptyText="Nothing sown yet this week." />
      {rows.length > 0 && (
        <ul className="tiles">
          {rows.map((p) => (
            <li key={p.key} className="tile">
              <div className="tile-t">{p.crop_name}</div>
              <div className="tile-n mono">{p.trays}<small>{p.trays === 1 ? ' tray' : ' trays'}</small></div>
              <div className="tile-s">Sown {fmtDay(p.sown_on)}</div>
              <div className="tile-s">{p.expected_harvest_on ? `Harvest ~${fmtDay(p.expected_harvest_on)}` : <Link to="/settings#crops">Set days to harvest</Link>}</div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function Harvested() {
  const s = useApi('/api/harvests')
  const from = addDays(isoToday(), -6)
  const rows = (s.data?.harvests ?? []).filter((h) => day10(h.harvested_on) >= from)
  const g = rows.reduce((a, h) => a + Number(h.yield_g), 0)
  const t = rows.reduce((a, h) => a + h.trays, 0)
  return (
    <Card id="harvest-h" className="harvested" title="Latest harvested crops"
      aside={s.data && <span className="mono muted">Last 7 days · {num(t)} trays · {num(g / 1000, 1)} kg</span>}>
      <Status state={s} empty={s.data && rows.length === 0} emptyText="Nothing harvested in the last 7 days." />
      {rows.length > 0 && (
        <div className="scroll"><table className="tbl">
          <thead><tr><th>Harvested</th><th>Crop</th><th className="r">Trays</th><th className="r">Yield</th><th className="r">Per tray</th></tr></thead>
          <tbody>{rows.map((h) => (
            <tr key={h.id}>
              <td>{fmtDay(h.harvested_on)}</td><td className="cust">{h.crop_name}</td>
              <td className="r mono">{h.trays}</td><td className="r mono">{h.yield_g == null ? 'not weighed' : `${num(h.yield_g)} g`}</td><td className="r mono">{h.yield_g == null ? '—' : `${num(h.yield_g_per_tray)} g`}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------- current tray / product cost
function Costs() {
  const cost = useApi('/api/costs/per-tray')
  const stats = useApi('/api/yield')
  const packs = useApi('/api/pack-weights')
  const rows = useMemo(() => {
    if (!cost.data) return []
    const yieldOf = new Map((stats.data?.yield ?? []).map((y) => [y.crop_id, Number(y.avg_yield_g_per_tray)]))
    const packOf = new Map((packs.data?.items ?? []).map((p) => [p.crop_id, p]))
    return cost.data.crops.map((c) => {
      const y = yieldOf.get(c.crop_id), p = packOf.get(c.crop_id)
      const perUnit = c.total_per_tray != null && y && p ? c.total_per_tray / (y / Number(p.grams)) : null
      return { ...c, perUnit, unit: p?.unit || 'punnet', grams: p ? Number(p.grams) : null }
    })
  }, [cost.data, stats.data, packs.data])
  const max = Math.max(0, ...rows.map((r) => r.total_per_tray ?? 0))
  return (
    <Card id="cost-h" className="costs" title="Current tray and product cost"
      aside={cost.data && <span className="mono muted">Overheads spread over {num(cost.data.trays_sown_per_day_28d, 1)} trays/day</span>}>
      <Status state={cost} empty={cost.data && rows.length === 0} emptyText="No crop recipes yet. Add what goes into a tray under Costs to see this." />
      {rows.length > 0 && (
        <div className="scroll"><table className="tbl cost-t">
          <thead><tr><th>Crop</th><th className="r">Ingredients</th><th className="r">Tray + overhead</th><th className="bar-h">Cost per tray</th><th className="r">Per punnet</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.crop_id}>
              <td className="cust">{r.name}</td>
              <td className="r mono">{gbp(r.consumables_per_tray, 2)}</td>
              <td className="r mono">{r.overhead_per_tray == null ? gbp(r.tray_depreciation, 2) : gbp(r.tray_depreciation + r.overhead_per_tray, 2)}</td>
              <td className="bar-c">
                {r.total_per_tray == null
                  ? <span className="chip wait">Needs ingredient price</span>
                  : <div className="bar-row"><div className="bar" style={{ width: `${max ? (r.total_per_tray / max) * 100 : 0}%` }} /><b className="mono">{gbp(r.total_per_tray, 2)}</b></div>}
              </td>
              <td className="r mono">{r.perUnit == null ? <span className="muted" title="Needs a logged yield and a pack weight">—</span> : <>{gbp(r.perUnit, 2)}<small className="muted"> /{r.grams} g</small></>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------- page
const hour = () => new Date().getHours()

export default function Dashboard({ user }) {
  const f = useFinance()
  const first = (user.displayName || '').split(' ')[0]
  const greet = hour() < 12 ? 'Good morning' : hour() < 18 ? 'Good afternoon' : 'Good evening'
  return (
    <div className="dash">
      <div className="dash-head">
        <h1>{greet}{first ? `, ${first}` : ''}</h1>
        <p className="mono muted">{fmt(isoToday(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
      </div>
      <div className="row-top">
        <SalesPanel f={f} />
        <StatsPanel f={f} />
        <Forecast />
      </div>
      <Orders />
      <Planted />
      <Harvested />
      <Costs />
    </div>
  )
}
