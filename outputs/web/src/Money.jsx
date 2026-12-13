import { useState } from 'react'
import { Link } from 'react-router-dom'
import { pay, useOwed, useSoldProducts } from './actions.jsx'
import Icon from './art/icons.jsx'
import { CropArt, ProductArt, shortName } from './art/art.jsx'
import { MAX_SLOTS, OTHER, Pie, SERIES, StackedBars } from './Charts.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Chips, Empty, Head, Panel, Seg, Sheet, Stat, Tag, Wait } from './kit.jsx'
import { NONE, fmt, fmtDay, fmtShort, groupBy, isoToday, mondayOf, moneyRangeStart, money, money0, num, plural, sum } from './lib.js'
import { Tabs } from './nav.jsx'
import { Invoice, OrderPanel } from './Orders.jsx'
import { PickPaid } from './Paid.jsx'
import './Money.css'

const RANGES = [['1', 'Last month'], ['3', 'Last 3 months'], ['6', 'Last 6 months'], ['12', 'Last year'], ['all', 'All time']]
const KEPT = [{ id: 'cost', label: 'Costs', color: '#c98500' }, { id: 'profit', label: 'Profit', color: '#00804a' }]        // checked for colour-blind contrast
const SALES_ONLY = { id: 'sales', label: 'Sales, costs not counted', color: OTHER }
const orDash = (v) => (v == null ? '—' : money(v))
const monthName = (m) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

// How the farm is doing: cost, sales and profit by week and month, then who buys and what sells.
export default function Money() {
  const weeksR = useResource('/api/profit/weeks?money=1')
  const custR = useResource(keys.salesCustomers + '?money=1')
  const weekly = useResource(keys.salesWeekly()).data?.weeks ?? NONE
  const product = useSoldProducts()
  const [by, setBy] = useState('kept')
  const [range, setRange] = useState('3')
  const [history, setHistory] = useState('3')
  const [table, setTable] = useState(false)
  const rows = custR.data?.rows ?? NONE
  const allWeeks = weeksR.data?.weeks ?? NONE, month = weeksR.data?.month, allMonths = weeksR.data?.months ?? NONE
  const now = allWeeks.at(-1), before = allWeeks.at(-2)
  const [week, setWeek] = useState(null)
  const today = isoToday()
  const start = moneyRangeStart(today, history)
  const pending = weeksR.data?.sales_through < mondayOf(today)
  const harvest = weeksR.data?.first_harvest
  const weeks = allWeeks.filter((w) => w.week_start >= start && !(pending && w === now))
  // Omit a partial first month so its total never includes hidden weeks.
  const months = allMonths.filter((m) => m.from >= start)
  const weekLabel = (day) => day.slice(0, 4) === today.slice(0, 4) ? fmtShort(day) : fmt(day, { day: 'numeric', month: 'short', year: '2-digit' })

  // one fixed colour per customer for good (the biggest first), so changing the range never repaints anyone
  const all = [...groupBy(rows, (r) => r.customer_id)].map(([id, g]) => [id, sum(g, (r) => r.revenue)]).sort((a, b) => b[1] - a[1])
  const slot = new Map(all.slice(0, MAX_SLOTS).map(([id], i) => [id, SERIES[i]]))
  const from = moneyRangeStart(today, range)
  const customers = [...groupBy(rows.filter((r) => r.week_start >= from), (r) => r.customer_id)].map(([id, g]) => ({ id, name: g[0].customer_name, orders: sum(g, (r) => r.orders), revenue: sum(g, (r) => r.revenue), profit: sum(g, (r) => r.profit), unpriced: sum(g, (r) => r.unpriced_lines), costed: sum(g, (r) => r.cost) > 0, color: slot.get(id) ?? OTHER })).sort((a, b) => b.revenue - a.revenue)
  const rest = customers.filter((c) => !slot.has(c.id) && c.revenue > 0)
  const slices = [...customers.filter((c) => slot.has(c.id) && c.revenue > 0).map((c) => ({ id: c.id, label: c.name, value: c.revenue, color: c.color })), ...(rest.length ? [{ id: 'other', label: rest.length === 1 ? rest[0].name : `${rest.length} others`, value: sum(rest, (c) => c.revenue), color: OTHER }] : [])]
  const sold = [...groupBy(weekly.filter((w) => w.week_start >= from).flatMap((w) => [...(w.products ?? NONE).map((p) => ({ k: `p${p.product_id}`, p: p.product_id, name: p.product_name, n: p.items_sold, v: p.revenue })), ...w.crops.map((c) => ({ k: `c${c.crop_id}`, c: c.crop_id, name: c.crop_name, n: c.items_sold, v: c.revenue }))]), (x) => x.k).values()]
    .map((g) => ({ ...g[0], n: sum(g, (x) => x.n), v: sum(g, (x) => x.v) })).sort((a, b) => b.v - a.v)
  const most = Math.max(0, ...sold.map((s) => s.v))
  const unpriced = sum(customers, (c) => c.unpriced)
  const unitemised = sum(weekly.filter((w) => w.week_start >= from), (w) => w.unitemised_revenue)

  const anyCosted = customers.some((c) => c.costed)
  const kept = by === 'kept'
  const periods = weeks.map((w) => ({ key: w.week_start, label: weekLabel(w.ends ?? w.to), values: !kept ? {} : w.costs ? { cost: w.costs.total - Math.max(0, -w.profit), profit: w.profit } : { sales: w.revenue } }))
  const byWeek = new Map(periods.map((p) => [p.key, p]))
  if (!kept) for (const r of rows) { const p = byWeek.get(r.week_start); if (p) { const k = slot.has(r.customer_id) ? r.customer_id : 'other'; p.values[k] = (p.values[k] ?? 0) + r.revenue } }
  const series = kept ? (weeks.some((w) => !w.costs) ? [...KEPT, SALES_ONLY] : KEPT) : [...all.slice(0, MAX_SLOTS).map(([id]) => ({ id, label: rows.find((r) => r.customer_id === id).customer_name, color: slot.get(id) })), ...(all.length > MAX_SLOTS ? [{ id: 'other', label: 'Others', color: OTHER }] : [])]
  const axis = (v, short) => (short ? money0(v) : money(v))

  return (
    <>
      <Head title="Money"><Tabs of="/money" /></Head>
      <Wait res={weeksR} />
      {now && month && <div className="money-3 mb">
        {before && <Period title="Last week" when={`ending ${fmtDay(before.ends ?? before.to)}`} cost={before.costs?.total} sales={before.revenue} third={['Profit', before.profit]} onMore={() => setWeek(before)} />}
        <Period title="This week so far" when={`ending ${fmtDay(now.ends ?? now.to)}`} cost={now.costs?.total} sales={pending ? null : now.revenue} third={['Trays ready', now.trays_ready, true]} onMore={() => setWeek(now)} />
        <Period title={monthName(month.month ?? month.from.slice(0, 7))} when={month.weeks ? `${plural(month.weeks, 'week')} finished` : 'no week finished yet'} cost={month.costs?.total} sales={month.revenue} third={['Profit', month.profit]} />
      </div>}
      {pending && <p className="muted mb">{harvest ? `This week’s sales will appear on ${fmtDay(harvest)}, your first harvest day.` : 'No harvest is scheduled this week. Sales are on hold.'}</p>}
      {allWeeks.length > 0 && <Panel className="mb" title="Weekly sales" icon="chart" aside={<Seg label="Split by" value={by} onChange={setBy} options={[['kept', 'Profit'], ['who', 'Customers']]} />}>
        <Chips label="Sales history" value={history} onChange={setHistory} options={RANGES} />
        <div className="scroll-x"><div style={{ minWidth: weeks.length * 14 }}>
          <StackedBars key={history} periods={periods} series={series} format={axis} ariaLabel={kept ? 'Sales each week, split into costs and profit' : 'Sales each week by customer'} />
        </div></div>
        <div className="legend">{series.map((s) => <span key={s.id}><i className="swatch" style={{ background: s.color }} />{s.label}</span>)}</div>
      </Panel>}
      {weeks.length > 0 && <div className="money-2 mb">
        <Panel title="Week by week" icon="chart">
          <div className="scroll-x" style={{ maxHeight: 560 }}><table className="table"><thead><tr><th>Week ending</th><th className="r">Cost</th><th className="r">Sales</th><th className="r">Profit</th></tr></thead>
            <tbody>{[...weeks].reverse().map((w) => <tr key={w.week_start}><td><button type="button" className="textlink" onClick={() => setWeek(w)}>{weekLabel(w.ends ?? w.to)}</button>{w.complete === false && <small className="muted"> so far</small>}</td><td className="r mono">{orDash(w.costs?.total)}</td><td className="r mono">{money(w.revenue)}</td><td className={`r mono${w.profit < 0 ? ' bad-text' : ''}`}>{w.complete === false ? '—' : orDash(w.profit)}</td></tr>)}</tbody></table></div>
        </Panel>
        <Panel title="Months" icon="chart">
          <div className="scroll-x"><table className="table"><thead><tr><th>Month</th><th className="r">Cost</th><th className="r">Sales</th><th className="r">Profit</th></tr></thead>
            <tbody>{[...months].reverse().map((m) => <tr key={m.month}><td>{monthName(m.month)}</td><td className="r mono">{orDash(m.costs?.total)}</td><td className="r mono">{money(m.revenue)}</td><td className={`r mono${m.profit < 0 ? ' bad-text' : ''}`}>{orDash(m.profit)}</td></tr>)}</tbody></table></div>
          <p className="muted" style={{ marginTop: 8 }}>A month is the finished weeks that end in it.{weeksR.data?.counted_from ? ` Costs are counted from ${fmtShort(weeksR.data.counted_from)}.` : ''}</p>
        </Panel>
      </div>}
      {week && <WeekSheet pending={pending && week.week_start === now?.week_start} w={week} onClose={() => setWeek(null)} />}
      <div className="row wrap mb range"><h2>Who buys, what sells</h2><Chips label="Period" value={range} onChange={setRange} options={RANGES} /></div>
      <div className="money-2">
        <Panel title="Who buys" icon="customers" aside={<Seg label="View" value={table} onChange={setTable} options={[[false, 'Chart'], [true, 'Table']]} />}>
          {!customers.length && <p className="muted">No sales in this time.</p>}
          {customers.length > 0 && !table && slices.length > 0 && <Pie slices={slices} format={money0} totalLabel="sold" ariaLabel="Share of sales by customer" />}
          {customers.length > 0 && table && <div className="scroll-x"><table className="table"><thead><tr><th>Customer</th><th className="r">Orders</th><th className="r">Sold</th>{anyCosted && <th className="r">Profit</th>}</tr></thead>
            <tbody>{customers.map((c) => <tr key={c.id}><td><Link className="plainlink" to={`/customers?id=${c.id}`}><i className="swatch" style={{ background: c.color }} />{c.name}</Link></td><td className="r mono">{c.orders}</td><td className="r mono">{money(c.revenue)}</td>{anyCosted && <td className={`r mono${c.profit < 0 && !c.unpriced ? ' bad-text' : ''}`}>{c.unpriced ? '—' : money(c.profit)}</td>}</tr>)}</tbody></table></div>}
          {unpriced > 0 && table && <p className="muted" style={{ marginTop: 8 }}>{anyCosted ? 'A dash means some of what they bought has no known cost yet.' : 'Profit for each customer shows once what you sell has a known cost, which needs weighed harvests.'}</p>}
        </Panel>
        <Panel title="What sells" icon="products">
          {!sold.length && <p className="muted">{unitemised > 0 ? 'No items recorded in this time.' : 'Nothing sold in this time.'}</p>}
          <ul className="rows tight">{sold.slice(0, 10).map((s) => (
            <li key={s.k}>{s.p ? <ProductArt crops={product(s.p)?.crops} size={40} /> : <CropArt id={s.c} size={36} />}<span className="grow"><b>{shortName(s.name)}</b><span className="hbar"><i style={{ width: `${most ? (s.v / most) * 100 : 0}%` }} /></span></span><span className="r"><b className="mono">{money0(s.v)}</b><small>{num(s.n)} sold</small></span></li>
          ))}</ul>
          {unitemised > 0 && <p className="muted" style={{ marginTop: 8 }}>{money0(unitemised)} of sales were recorded as a total only, so they are not split by product here.</p>}
        </Panel>
      </div>
    </>
  )
}

/** Cost, sales and profit of one week or month. */
function Period({ title, when, cost, sales, third: [label, value, count], onMore }) {
  return (
    <Panel title={title} aside={<span className="muted">{when}</span>}>
      <div className="figs">
        <Stat label="Cost" value={cost == null ? '—' : money0(cost)} />
        <Stat label="Sales" value={sales == null ? '—' : money0(sales)} />
        <Stat label={label} value={value == null ? '—' : count ? num(value) : money0(value)} tone={count ? undefined : value < 0 ? 'money' : 'sow'} />
      </div>
      {onMore && <button type="button" className="textlink" onClick={onMore}>How it was worked out</button>}
    </Panel>
  )
}

function WeekSheet({ w, pending, onClose }) {
  const c = w.costs
  const lines = c ? [['Seed', c.seed], ['Compost', c.consumables - c.seed], ...(c.running ?? NONE).map((r) => [r.name, r.amount]), ['Equipment wearing out', c.equipment_depreciation + c.tray_depreciation], ['Equipment bought', c.equipment_expensed], ['Packaging', c.packaging]].filter(([, v]) => v > 0.004) : NONE
  const gaps = c ? [
    w.sowings_without_recipe > 0 && `${plural(w.sowings_without_recipe, 'sowing')} with nothing listed as going into the tray`,
    w.recipe_lines_missing_cost > 0 && `${plural(w.recipe_lines_missing_cost, 'seed or compost line')} with no price or amount`,
    w.items_without_packaging > 0 && `${plural(w.items_without_packaging, 'item')} sold with no packaging listed`,
    w.packaging_missing_price > 0 && 'packaging with no price',
    w.sales_without_items > 0 && `packaging for ${plural(w.sales_without_items, 'sale')} recorded as a total only`,
  ].filter(Boolean) : NONE
  return (
    <Sheet title={`Week ending ${fmtDay(w.ends ?? w.to)}`} sub={`${fmtShort(w.week_start)} to ${fmtShort(w.ends ?? w.to)}`} onClose={onClose}>
      {!c && <p className="muted">Costs were not being counted yet, so only sales are shown.</p>}
      {c && <table className="table"><tbody>
        {lines.map(([name, v]) => <tr key={name}><td>{name}</td><td className="r mono">{money(v)}</td></tr>)}
        <tr><td><b>Total cost</b></td><td className="r mono"><b>{money(c.total)}</b></td></tr>
      </tbody></table>}
      <table className="table"><tbody>
        <tr><td>{w.complete === false ? 'Sales so far' : 'Sales'}</td><td className="r mono">{pending ? '—' : money(w.revenue)}</td></tr>
        {c && w.complete !== false && <tr><td><b>Profit</b></td><td className={`r mono${w.profit < 0 ? ' bad-text' : ''}`}><b>{money(w.profit)}</b></td></tr>}
      </tbody></table>
      {c && <p className="muted">{plural(w.trays_ready, 'tray')} came ready{c.consumables_wasted > 0.004 ? `, ${money(c.consumables_wasted)} of seed and compost in trays thrown away` : ''}. {plural(w.items_packed, 'item')} packed.</p>}
      {gaps.length > 0 && <p className="muted">Not counted: {gaps.join('; ')}.</p>}
    </Sheet>
  )
}

// ---- who owes what --------------------------------------------------------------------------------------------------
export function Owed() {
  const res = useResource(keys.receivables)
  const owed = useOwed()
  const [pick, setPick] = useState(null)
  const [open, setOpen] = useState(null)
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const late = owed.filter((o) => o.overdue > 0)
  return (
    <>
      <Head title="Owed" sub={owed.length ? `${money(sum(owed, (o) => o.owed))}${late.length ? `, ${money(sum(late, (o) => o.owed))} of it late` : ', none of it late'}` : null}><Tabs of="/money" /></Head>
      <Wait res={res} />
      {res.data && !owed.length && <Empty art={<Icon name="paid" size={56} />} title="Everyone has paid" />}
      <div className="grid" style={{ '--w': '330px' }}>
        {owed.map((o) => (
          <section key={o.customer_id} className="panel tone-money owe">
            <header><h2>{o.name}</h2>{o.overdue > 0 ? <Tag tone="bad">{plural(o.overdue, 'day')} late</Tag> : <Tag>due {fmtShort(o.due_on)}</Tag>}</header>
            <div className="row owe-go"><Btn kind="tone" icon="paid" className="grow" onClick={() => pay(o)}>{o.rows.length > 1 ? 'All paid' : 'Paid'} {money(o.owed)}</Btn><Btn onClick={() => setPick(o)}>{o.rows.length > 1 ? 'Choose' : 'Part'}</Btn></div>
            <Debts rows={o.rows} orders={orders} onOpen={setOpen} />
          </section>
        ))}
      </div>
      {pick && <PickPaid o={pick} onClose={() => setPick(null)} />}
      {open && <OrderPanel id={open} onClose={() => setOpen(null)} />}
    </>
  )
}

/** The deliveries not paid for, oldest first. Only the first few show until you ask for the rest. */
function Debts({ rows, orders, onOpen }) {
  const [all, setAll] = useState(false)
  return (
    <>
      <ul className="rows tight">{(all || rows.length < 5 ? rows : rows.slice(0, 3)).map((r) => { const ord = orders.find((x) => x.id === r.id); return <li key={r.id}><button type="button" className="rowhit" onClick={() => onOpen(r.id)}><span className="grow"><b>{fmtDay(r.delivery_date)}</b></span><span className="mono">{money(r.balance_owed)}</span></button>{ord && <Invoice o={ord} small short />}</li> })}</ul>
      {!all && rows.length > 4 && <button type="button" className="textlink" onClick={() => setAll(true)}>{rows.length - 3} more</button>}
    </>
  )
}
