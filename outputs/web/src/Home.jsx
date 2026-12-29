import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useOwed, useShelf, useSowPlan } from './actions.jsx'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { StackedBars } from './Charts.jsx'
import { keys, useResource } from './data.jsx'
import { Panel, Stat, Wait } from './kit.jsx'
import { NONE, addDays, fmt, fmtDay, fmtLong, gone, isoToday, midDay, money, money0, plural, sum, toLeave } from './lib.js'
import { forOrders } from './planned.js'
import { askTheAssistant } from './agent.js'
import { useAgentExamples } from './agentExamples.js'
import logo from './art/logo-tree.jpg'
import { APP_NAME } from '../shared/app.js'
import './Home.css'

// The front door: the assistant in the middle, then a bit of everything about this week. Every block is a way into the page that has the rest.

const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening' }

export default function Home() {
  const today = isoToday()
  const me = useResource(keys.me).data
  const orderFeed = useResource(keys.orders)
  const orders = orderFeed.data?.orders ?? NONE
  const cutDays = useResource(keys.harvestPlan).data?.days ?? NONE
  const salesFeed = useResource(keys.salesCustomers), weekFeed = useResource(keys.profitWeeks), owedFeed = useResource(keys.receivables)
  const sales = salesFeed.data?.rows ?? NONE
  const weeks = weekFeed.data?.weeks ?? NONE
  const plan = useSowPlan(), shelf = useShelf(), owed = useOwed()
  const [text, setText] = useState('')
  const box = useRef(null)
  const { hints, placeholder } = useAgentExamples(true, text)

  const name = (me?.me?.displayName ?? '').trim().split(/\s+/)[0]
  const days = [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(today, n))
  const end = days[6]
  const live = orders.filter((o) => o.status !== 'cancelled' && !o.shop_bill_for)
  const deliveries = (d) => live.filter((o) => o.delivery_date === d || (d === today && o.delivery_date < d && (o.status === 'confirmed' || toLeave(o))))
  const cuts = (d) => sum((cutDays.find((x) => x.date === d)?.items ?? NONE), (i) => forOrders(i) || (i.part_g > 0 ? 1 : 0))
  const sows = (d) => sum(plan.rows.filter((r) => r.day === d), (r) => r.trays)

  const confirmed = live.filter((o) => o.status === 'confirmed' && !o.is_estimate && o.delivery_date >= today && o.delivery_date <= end)
  const deliveryDays = new Set(confirmed.map((o) => o.delivery_date)).size
  const next = live.filter((o) => !gone(o) && o.delivery_date >= today).sort((a, b) => a.delivery_date.localeCompare(b.delivery_date) || a.customer_name.localeCompare(b.customer_name))
  const week = sales.filter((r) => r.week_start > addDays(today, -7) && r.week_start <= today)
  const lastWeek = sales.filter((r) => r.week_start > addDays(today, -14) && r.week_start <= addDays(today, -7))
  const sold = sum(week, (r) => r.revenue), before = sum(lastWeek, (r) => r.revenue)
  const late = owed.filter((o) => o.due_on <= today)
  const coming = orders.filter((o) => o.status === 'draft' && !o.shop_stock && o.delivery_date >= today)
  const noPrice = [...new Map(coming.filter((o) => o.lines.some((l) => !(l.unit_price > 0) && !l.one_off)).map((o) => [o.customer_id, o])).values()]
  const estimates = coming.filter((o) => o.is_estimate)
  const noRecords = orderFeed.data && shelf.res.data && orders.length === 0 && shelf.rows.length === 0      // a new farm: say clearly where old records go
  const short = plan.uncovered ?? NONE
  const ready = shelf.rows.filter((g) => g.ready && g.ready <= end).sort((a, b) => a.ready.localeCompare(b.ready) || a.crop_name.localeCompare(b.crop_name))
  const toSow = plan.rows.filter((r) => r.day <= end)
  const chart = weeks.slice(-8).map((w) => ({ key: w.week_start, label: fmt(w.ends ?? w.to ?? w.week_start, { day: 'numeric', month: 'short' }), values: { sales: w.revenue } }))
  const looks = [
    late.length > 0 && { k: 'late', icon: 'paid', to: '/money/owed', text: <><b>{plural(late.length, 'customer')} {late.length === 1 ? 'is' : 'are'} late paying</b> {money(sum(late, (o) => o.owed))} to collect</> },
    noPrice.length > 0 && { k: 'price', icon: 'tag', to: '/orders', text: <><b>{plural(noPrice.length, 'order')} with no price</b> {noPrice.slice(0, 3).map((o) => o.customer_name).join(', ')}{noPrice.length > 3 ? ` and ${noPrice.length - 3} more` : ''}</> },
    estimates.length > 0 && { k: 'est', icon: 'note', to: '/orders', text: <><b>{plural(estimates.length, 'estimate')} to confirm</b> {estimates.slice(0, 2).map((o) => `${o.customer_name} ${fmtDay(o.delivery_date)}`).join(', ')}</> },
    short.length > 0 && { k: 'short', icon: 'alert', to: '/trays/to-sow', text: <><b>Not enough growing</b> for {plural(new Set(short.map((u) => u.crop_name)).size, 'crop')} on the orders</> },
  ].filter(Boolean)

  const ask = (q) => { const m = (q ?? text).trim(); if (!m) return; askTheAssistant(m); setText('') }
  const grow = () => { const t = box.current; if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 200)}px` } }

  return (
    <div className="home">
      <section className="home-top">
        <img className="home-mark" src={logo} alt="" draggable={false} />
        <p className="home-name">{APP_NAME}</p>
        <p className="beta"><span className="tag">Beta · early version</span></p>
        <h1>{greeting()}{name ? `, ${name}` : ''}</h1>
        <p className="muted">{fmtLong(today)}{me?.farm?.name ? ` · ${me.farm.name}` : ''}</p>
        <form className="home-ask" onSubmit={(e) => { e.preventDefault(); ask() }}>
          <div className="home-field" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); box.current?.focus() } }}>
            <textarea ref={box} rows={1} value={text} maxLength={4000} aria-label="Ask the assistant" placeholder={placeholder}
              onChange={(e) => { setText(e.target.value); grow() }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); requestAnimationFrame(grow) } }} />
            <button type="submit" className="agent-go" disabled={!text.trim()} aria-label="Ask"><Icon name="send" /></button>
          </div>
        </form>
        <div className="home-asks">{hints.map(h => <button key={h.topic} type="button" title={h.question} onClick={() => ask(h.question)}><Icon name={h.icon} />{h.text}</button>)}</div>
        <div className={`home-import${noRecords ? ' new' : ''}`}>
          {noRecords && <p><b>Already keep records in spreadsheets?</b> Upload them and the assistant brings in your customers, sales, sowings and costs.</p>}
          <Link className={noRecords ? 'btn primary' : 'btn'} to="/setup/import"><Icon name="upload" />Upload your spreadsheets</Link>
        </div>
      </section>

      <section className="home-week" aria-label="This week">
        <header><h2>This week</h2><Link className="textlink" to="/today">Open Today</Link></header>
        <div className="home-days">
          {days.map((d) => {
            const c = [['sow', sows(d), 'to sow'], ['harvest', cuts(d), 'to cut'], ['deliver', deliveries(d).length, 'to deliver']].filter((x) => x[1] > 0)
            return (
              <Link key={d} to={d === today ? '/today' : `/today?day=${d}`} className={d === today ? 'on' : ''} title={c.map((x) => `${x[1]} ${x[2]}`).join(', ') || 'Nothing planned'}>
                <span>{d === today ? 'Today' : fmt(d, { weekday: 'short' })}</span><b>{fmt(d, { day: 'numeric' })}</b>
                <i>{c.map(([k, v]) => <em key={k} className={`tone-${k}`}><Icon name={k} />{v}</em>)}</i>
              </Link>
            )
          })}
        </div>
      </section>

      <div className="stats home-stats">
        <Stat label="Sold this week" value={salesFeed.data ? money0(sold) : '—'} sub={before > 0 ? `${money0(before)} last week` : null} tone="money" />
        <Stat label="Confirmed orders" value={orderFeed.data ? confirmed.length : '—'}
          sub={orderFeed.error ? 'Orders unavailable' : deliveryDays ? `Next 7 days · ${plural(deliveryDays, 'delivery day')}` : 'Next 7 days'} tone="deliver" />
        <Stat label="Trays growing" value={shelf.res.data ? Math.round(sum(shelf.rows, (r) => r.trays_remaining)) : '—'} sub={ready.length ? `${plural(ready.length, 'batch', 'batches')} ready by ${fmt(end, { weekday: 'short' })}` : null} tone="sow" />
        <Stat label="Owed to you" value={owedFeed.data ? money0(sum(owed, (o) => o.owed)) : '—'} sub={!owedFeed.data ? null : late.length ? `${money0(sum(late, (o) => o.owed))} late` : 'nobody late'} tone="harvest" />
      </div>

      {looks.length > 0 && (
        <ul className="hints home-looks">{looks.map((l) => <li key={l.k} className="warn"><Icon name={l.icon} /><span>{l.text}</span><Link to={l.to}>Open</Link></li>)}</ul>
      )}

      <div className="home-grid">
        <Panel title="Coming up" icon="deliver" tone="deliver" aside={<Link className="textlink" to="/orders">Orders</Link>}>
          {!orderFeed.data ? <Wait res={orderFeed} /> : next.length === 0 ? <p className="muted">No deliveries booked.</p> : (
            <ul className="rows">{next.slice(0, 6).map((o) => (
              <li key={o.id}><Link className="rowhit" to={`/today?day=${o.delivery_date}`}><span className="grow"><b>{o.customer_name}</b><small>{o.delivery_date === today ? 'Today' : midDay(o.delivery_date) === 'tomorrow' ? 'Tomorrow' : fmtDay(o.delivery_date)}{o.is_estimate ? ' · Estimate' : ''}</small></span>{!o.shop_stock && <span className="mono">{money(o.total)}</span>}</Link></li>
            ))}</ul>
          )}
        </Panel>

        <Panel title="To sow" icon="sow" tone="sow" aside={<Link className="textlink" to="/trays/to-sow">Plan</Link>}>
          {!plan.res.data ? <Wait res={plan.res} /> : toSow.length === 0 ? <p className="muted">Nothing to sow this week.</p> : (
            <ul className="rows">{toSow.slice(0, 6).map((r) => (
              <li key={`${r.crop_id}|${r.day}`}><Link className="rowhit" to={r.day === today ? '/today' : `/today?day=${r.day}`}><CropArt id={r.crop_id} size={38} /><span className="grow"><b>{shortName(r.crop_name)}</b><small>{r.day === today ? 'Today' : fmtDay(r.day)}</small></span><span className="mono">{plural(r.trays, 'tray')}</span></Link></li>
            ))}</ul>
          )}
        </Panel>

        <Panel title="Ready to cut" icon="harvest" tone="harvest" aside={<Link className="textlink" to="/trays">Trays</Link>}>
          {!shelf.res.data ? <Wait res={shelf.res} /> : ready.length === 0 ? <p className="muted">Nothing ready this week.</p> : (
            <ul className="rows">{ready.slice(0, 6).map((g) => (
              <li key={g.key}><Link className="rowhit" to="/trays"><CropArt id={g.crop_id} size={38} /><span className="grow"><b>{shortName(g.crop_name)}</b><small>{g.ready <= today ? 'Ready now' : `Ready ${fmtDay(g.ready)}`}</small></span><span className="mono">{plural(g.trays_remaining, 'tray')}</span></Link></li>
            ))}</ul>
          )}
        </Panel>

        <Panel title="Get paid" icon="paid" tone="money" aside={<Link className="textlink" to="/money/owed">Owed</Link>}>
          {!owedFeed.data ? <Wait res={owedFeed} /> : owed.length === 0 ? <p className="muted">Nobody owes you anything.</p> : (
            <ul className="rows">{owed.slice(0, 6).map((o) => (
              <li key={o.customer_id}><Link className="rowhit" to="/money/owed"><span className="grow"><b>{o.name}</b><small>{o.overdue > 0 ? `${plural(o.overdue, 'day')} late` : o.due_on <= today ? 'Due today' : `Due ${fmtDay(o.due_on)}`}</small></span><span className="mono">{money(o.owed)}</span></Link></li>
            ))}</ul>
          )}
        </Panel>

        <Panel title="Sales, week by week" icon="chart" className="home-chart" aside={<Link className="textlink" to="/money">Money</Link>}>
          {!weekFeed.data ? <Wait res={weekFeed} /> : chart.length === 0 ? <p className="muted">No sales yet.</p> : <div className="chart"><StackedBars periods={chart} series={[{ id: 'sales', label: 'Sales', color: '#708060' }]} format={(v) => money0(v)} ariaLabel="Sales each of the last weeks" /></div>}
        </Panel>
      </div>
    </div>
  )
}
