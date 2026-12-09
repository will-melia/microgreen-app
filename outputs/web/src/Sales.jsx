import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { OTHER, MAX_SLOTS, Pie, SERIES, StackedBars } from './Charts.jsx'
import { keys, useResource } from './data.jsx'
import { Card, PageHead, Seg, Status, addDays, fmtMonth, fmtShort, gbp, isoToday, mondayOf, num } from './ui.jsx'

// Sales: who buys what, what it earns and what it cost. Customer revenue / profit come from the cost logged on every order line when
// it was added (never recalculated), so this page matches the orders and does not move when prices change.
const RANGES = { 4: 'Last 4 weeks', 13: 'Last 13 weeks', 26: 'Last 6 months', 52: 'Last 12 months', all: 'All time' }

const monthKey = (iso) => iso.slice(0, 7)
const monthStart = (key) => `${key}-01`
const nextMonth = (key) => { const [y, m] = key.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}` }

function useCustomerSales(range, measure) {
  const res = useResource(keys.salesCustomers)
  const rows = res.data?.rows ?? []
  return useMemo(() => {
    const today = isoToday()
    const from = range === 'all' ? '0000' : mondayOf(addDays(today, -7 * (Number(range) - 1)))
    // one fixed colour per customer for the whole history (biggest first), so a filter never repaints anyone
    const lifetime = new Map()
    for (const r of rows) lifetime.set(r.customer_id, (lifetime.get(r.customer_id) ?? 0) + r.revenue)
    const order = [...lifetime.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
    const slotOf = new Map(order.slice(0, MAX_SLOTS).map((id, i) => [id, i]))
    const inRange = rows.filter((r) => r.week_start >= from)

    const by = new Map()
    for (const r of inRange) {
      const c = by.get(r.customer_id) ?? { id: r.customer_id, name: r.customer_name, orders: 0, revenue: 0, cost: 0, profit: 0, unpriced: 0 }
      c.orders += r.orders; c.revenue += r.revenue; c.cost += r.cost; c.profit += r.profit; c.unpriced += r.unpriced_lines
      by.set(r.customer_id, c)
    }
    const customers = [...by.values()].map((c) => ({ ...c, color: slotOf.has(c.id) ? SERIES[slotOf.get(c.id)] : OTHER, slot: slotOf.get(c.id) ?? null }))
      .sort((a, b) => b[measure] - a[measure])
    const total = customers.reduce((a, c) => ({ revenue: a.revenue + c.revenue, cost: a.cost + c.cost, profit: a.profit + c.profit, orders: a.orders + c.orders, unpriced: a.unpriced + c.unpriced }), { revenue: 0, cost: 0, profit: 0, orders: 0, unpriced: 0 })

    // pie: positive parts only (a share of a loss is meaningless); customers without their own colour fold into "Other"
    const pos = customers.filter((c) => c[measure] > 0)
    const slices = pos.filter((c) => c.slot != null).map((c) => ({ id: c.id, label: c.name, value: c[measure], color: c.color }))
    const rest = pos.filter((c) => c.slot == null)
    if (rest.length) slices.push({ id: 'other', label: rest.length === 1 ? rest[0].name : `Other (${rest.length} customers)`, value: rest.reduce((a, c) => a + c[measure], 0), color: OTHER })
    const losing = customers.filter((c) => c[measure] < 0)

    // over time: weekly columns for short ranges, monthly for long ones
    const weekly = range === '4' || range === '13'
    const bucket = (w) => (weekly ? w : monthKey(w))
    const periods = []
    const first = inRange.length ? inRange[0].week_start : from
    if (weekly) for (let w = mondayOf(from); w <= today; w = addDays(w, 7)) periods.push({ key: w, label: fmtShort(w), values: {} })
    else for (let m = monthKey(range === 'all' ? first : from); m <= monthKey(today); m = nextMonth(m)) periods.push({ key: m, label: fmtMonth(monthStart(m)), values: {} })
    const at = new Map(periods.map((p) => [p.key, p]))
    for (const r of inRange) {
      const p = at.get(bucket(r.week_start)); if (!p) continue
      const k = slotOf.has(r.customer_id) ? r.customer_id : 'other'
      p.values[k] = (p.values[k] ?? 0) + r[measure]
    }
    const series = [...order.slice(0, MAX_SLOTS).filter((id) => by.has(id)).map((id) => ({ id, label: by.get(id).name, color: SERIES[slotOf.get(id)] })), ...(customers.some((c) => c.slot == null) ? [{ id: 'other', label: 'Other customers', color: OTHER }] : [])]
    return { customers, total, slices, losing, periods, series, weekly, from }
  }, [rows, range, measure]) // eslint-disable-line react-hooks/exhaustive-deps
}

function ByCrop({ range }) {
  const res = useResource(keys.salesWeekly())
  const rows = useMemo(() => {
    const from = range === 'all' ? '0' : mondayOf(addDays(isoToday(), -7 * (Number(range) - 1)))
    const m = new Map()
    for (const w of res.data?.weeks ?? []) {
      if (w.week_start < from) continue
      for (const c of w.crops) { const x = m.get(`c${c.crop_id}`) ?? { id: `c${c.crop_id}`, name: c.crop_name, items: 0, revenue: 0 }; x.items += c.items_sold; x.revenue += c.revenue; m.set(`c${c.crop_id}`, x) }
      for (const c of w.products ?? []) { const x = m.get(`p${c.product_id}`) ?? { id: `p${c.product_id}`, name: c.product_name, items: 0, revenue: 0 }; x.items += c.items_sold; x.revenue += c.revenue; m.set(`p${c.product_id}`, x) }
    }
    return [...m.values()].sort((a, b) => b.revenue - a.revenue)
  }, [res.data, range])
  const max = Math.max(0, ...rows.map((r) => r.revenue))
  return (
    <Card id="crop-h" title="What sold" aside={<span className="mono muted">{RANGES[range]}{range === 'all' ? ' (last 12 months)' : ''}</span>}>
      <Status res={res} empty={res.data && rows.length === 0} emptyText="Nothing sold in this period." />
      {rows.length > 0 && (
        <div className="scroll"><table className="tbl cost-t">
          <thead><tr><th>Product</th><th className="r">Sold</th><th className="bar-h">Revenue</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td className="cust">{r.name}</td><td className="r mono">{num(r.items)}</td>
              <td className="bar-c"><div className="bar-row"><div className="bar" style={{ width: `${max ? (r.revenue / max) * 100 : 0}%` }} /><b className="mono">{gbp(r.revenue, 0)}</b></div></td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  )
}

function Owed() {
  const res = useResource(keys.receivables)
  const items = res.data?.items ?? []
  return (
    <Card id="owed-h" title="Waiting to be paid" aside={res.data && <span className="mono muted">{gbp(res.data.total_owed, 0)} owed</span>}>
      <Status res={res} empty={res.data && items.length === 0} emptyText="Nothing owed. Everyone has paid." />
      {items.length > 0 && (
        <div className="scroll"><table className="tbl">
          <thead><tr><th>Customer</th><th>Delivered</th><th>Due</th><th className="r">Owed</th></tr></thead>
          <tbody>{items.slice(0, 12).map((r) => (
            <tr key={r.id}><td className="cust"><Link to={`/orders?pay=${r.customer_id}`} title="Record a payment">{r.customer_name}</Link></td><td>{fmtShort(r.delivery_date)}</td>
              <td>{fmtShort(r.due_on)}{r.days_overdue > 0 && <span className="pill warn" style={{ marginLeft: 8 }}>{r.days_overdue} days late</span>}</td>
              <td className="r mono">{gbp(r.balance_owed)}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      {items.length > 0 && <p className="foot">Been paid? Press the customer’s name to log it.</p>}
      {items.length > 12 && <p className="foot">{items.length - 12} more on the Orders page (filter: Unpaid).</p>}
    </Card>
  )
}

export default function Sales() {
  const [range, setRange] = useState('13')
  const [measure, setMeasure] = useState('revenue')
  const [view, setView] = useState('chart')
  const res = useResource(keys.salesCustomers)
  const d = useCustomerSales(range, measure)
  const label = measure === 'revenue' ? 'revenue' : 'profit'
  const margin = d.total.revenue ? d.total.profit / d.total.revenue : null
  const fmtAxis = (v, axis) => (axis ? gbp(v, 0) : gbp(v, 2))

  return (
    <div className="dash">
      <PageHead title="Sales" sub="Who you sell to, what it earns, and what it cost.">
        <Seg label="Period" value={range} onChange={setRange} options={Object.entries(RANGES).map(([k, v]) => [k, v.replace('Last ', '')])} />
      </PageHead>

      <div className="stat-grid four">
        <div className="stat"><div className="stat-l">Revenue</div><div className="stat-v">{gbp(d.total.revenue, 0)}</div><div className="stat-s mono">{d.total.orders} orders · {RANGES[range].toLowerCase()}</div></div>
        <div className="stat"><div className="stat-l">Cost (as logged)</div><div className="stat-v">{gbp(d.total.cost, 0)}</div><div className="stat-s mono">written down when each line was added</div></div>
        <div className="stat hl"><div className="stat-l">Profit</div><div className={`stat-v${d.total.profit < 0 ? ' neg' : ''}`}>{gbp(d.total.profit, 0)}</div><div className="stat-s mono">{margin == null ? '—' : `${Math.round(margin * 100)}% margin`}</div></div>
        <div className="stat"><div className="stat-l">Customers</div><div className="stat-v">{d.customers.length}</div><div className="stat-s mono">bought in this period</div></div>
      </div>
      {d.total.unpriced > 0 && <p className="foot warn">{d.total.unpriced} order {d.total.unpriced === 1 ? 'line has' : 'lines have'} no cost logged, so profit is overstated. Fix the missing prices under <Link to="/costs">Costs</Link>, then use “Log missing costs” on the <Link to="/orders">orders</Link>.</p>}

      <Card id="cust-h" title={`Customer ${label}`}
        aside={<div className="filters">
          <Seg label="Measure" value={measure} onChange={setMeasure} options={[['revenue', 'Revenue'], ['profit', 'Profit']]} />
          <Seg label="View" value={view} onChange={setView} options={[['chart', 'Chart'], ['table', 'Table']]} />
        </div>}>
        <Status res={res} empty={res.data && d.customers.length === 0} emptyText="No sales in this period yet." />
        {d.customers.length > 0 && (view === 'chart' ? (
          <div className="cust-charts">
            <div>
              <h3 className="sub-h">Share of {label}</h3>
              {d.slices.length > 0
                ? <Pie slices={d.slices} format={(v) => gbp(v, 0)} totalLabel={`total ${label}`} ariaLabel={`Share of ${label} by customer, ${RANGES[range]}`} />
                : <p className="state">No customer made a profit in this period.</p>}
              {d.losing.length > 0 && <p className="foot warn">Not in the pie (a loss): {d.losing.map((c) => `${c.name} ${gbp(c.profit, 0)}`).join(', ')}.</p>}
            </div>
            <div>
              <h3 className="sub-h">{label[0].toUpperCase() + label.slice(1)} over time · {d.weekly ? 'by week' : 'by month'}</h3>
              <StackedBars periods={d.periods} series={d.series} format={fmtAxis} ariaLabel={`${label} per ${d.weekly ? 'week' : 'month'}, split by customer`} />
              <div className="legend wrap">{d.series.map((s) => <span key={s.id}><i className="swatch" style={{ background: s.color }} />{s.label}</span>)}</div>
            </div>
          </div>
        ) : null)}
        {d.customers.length > 0 && (
          <div className="scroll"><table className="tbl">
            <caption className="sr">Revenue, cost and profit by customer, {RANGES[range]}</caption>
            <thead><tr><th>Customer</th><th className="r">Orders</th><th className="r">Revenue</th><th className="r">Cost</th><th className="r">Profit</th><th className="r">Margin</th><th className="r">Share</th></tr></thead>
            <tbody>{d.customers.map((c) => (
              <tr key={c.id}>
                <td className="cust"><i className="swatch" style={{ background: c.color }} /> {c.name}{c.unpriced > 0 && <span className="chip wait" style={{ marginLeft: 8 }} title="Some lines have no cost logged">cost missing</span>}</td>
                <td className="r mono">{c.orders}</td><td className="r mono">{gbp(c.revenue)}</td><td className="r mono">{gbp(c.cost)}</td>
                <td className={`r mono${c.profit < 0 ? ' neg' : ''}`}>{gbp(c.profit)}</td>
                <td className="r mono">{c.revenue ? `${Math.round((c.profit / c.revenue) * 100)}%` : '—'}</td>
                <td className="r mono">{d.total[measure] > 0 && c[measure] > 0 ? `${Math.round((c[measure] / d.total[measure]) * 100)}%` : '—'}</td>
              </tr>
            ))}</tbody>
            <tfoot><tr><td><b>Total</b></td><td className="r mono">{d.total.orders}</td><td className="r mono"><b>{gbp(d.total.revenue)}</b></td><td className="r mono"><b>{gbp(d.total.cost)}</b></td><td className={`r mono${d.total.profit < 0 ? ' neg' : ''}`}><b>{gbp(d.total.profit)}</b></td><td className="r mono">{margin == null ? '—' : `${Math.round(margin * 100)}%`}</td><td /></tr></tfoot>
          </table></div>
        )}
        <p className="foot">Costs are the ones written down on each order line at the time. Changing a price or a recipe later does not change them. Delivery charges count as revenue.</p>
      </Card>

      <div className="two-col">
        <ByCrop range={range} />
        <Owed />
      </div>
    </div>
  )
}
