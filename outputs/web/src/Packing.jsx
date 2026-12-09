import { Link } from 'react-router-dom'
import { useState } from 'react'
import { useResource } from './data.jsx'
import { Card, NONE, PageHead, Seg, Status, addDays, fmtDay, isoToday, mondayOf, num } from './ui.jsx'

// Packing: for each delivery day, how much of every green to cut, what goes in each box, the packaging to get out, and what each
// customer gets. Worked out from the orders, so it is always up to date. Prints on plain paper.
const grams = (v) => (v >= 1000 ? `${num(v / 1000, 2)} kg` : `${num(v, 1)} g`)
const inside = (list) => list.map((c) => `${c.name} ${num(c.grams, 1)} g`).join(' + ')

function Day({ d, today }) {
  return (
    <Card id={`pk-${d.date}`} className="pack-day" title={d.date === today ? `Today · ${fmtDay(d.date)}` : fmtDay(d.date)}
      aside={<span className="mono muted">{d.orders.length} {d.orders.length === 1 ? 'order' : 'orders'}</span>}>
      {d.not_created > 0 && <p className="foot warn pack-warn">{d.not_created} standing {d.not_created === 1 ? 'order' : 'orders'} for this day {d.not_created === 1 ? 'has' : 'have'} not been created yet, so this list is not complete. Press “Create from standing orders” on the <Link to="/orders">Orders</Link> page.</p>}
      {d.unknown.length > 0 && <p className="foot warn pack-warn">No greens entered for: {d.unknown.join(', ')}. Add what goes in one unit under <Link to="/products">Products</Link>.</p>}
      {d.orders.length > 0 && <>
        <div className="pack-cols">
          <div>
            <h3>Cut</h3>
            {d.crops.length === 0 ? <p className="muted">Nothing to cut.</p> : (
              <table className="tbl small"><tbody>{d.crops.map((c) => <tr key={c.crop_id}><td className="cust">{c.name}</td><td className="r mono">{grams(c.grams)}</td></tr>)}</tbody>
                <tfoot><tr><td>Total</td><td className="r mono"><b>{grams(d.crops.reduce((a, c) => a + c.grams, 0))}</b></td></tr></tfoot></table>
            )}
          </div>
          <div>
            <h3>Pack</h3>
            <table className="tbl small"><tbody>{d.products.map((p) => (
              <tr key={p.key}><td className="r mono pack-n">{num(p.qty)} ×</td><td><b>{p.name}</b>{p.contents.length > 0 && <small className="muted in-each">{inside(p.contents)}</small>}</td></tr>
            ))}</tbody></table>
          </div>
          <div>
            <h3>Packaging</h3>
            {d.packaging.length === 0 ? <p className="muted">None listed on these products.</p> : (
              <table className="tbl small"><tbody>{d.packaging.map((p) => <tr key={p.item_id}><td>{p.name}</td><td className="r mono">{num(p.qty, 2)}{p.unit !== 'each' && ` ${p.unit}`}</td></tr>)}</tbody></table>
            )}
          </div>
        </div>
        <h3 className="pack-h">Deliver</h3>
        <ul className="pack-drops">{d.orders.map((o) => (
          <li key={o.id}>
            <span className="tickbox" aria-hidden="true" />
            <div>
              <b>{o.customer}</b>{o.status === 'draft' && <span className="chip s-wait" style={{ marginLeft: 8 }}>Draft: not confirmed</span>}{o.status === 'delivered' && <span className="chip s-done" style={{ marginLeft: 8 }}>Delivered</span>}
              <div>{o.lines.map((l) => `${num(l.qty)} × ${l.name}`).join(', ') || 'No products on this order'}</div>
              <div className="muted">{[o.address_line1, o.town, o.postcode].filter(Boolean).join(', ') || 'No address'}{o.phone && ` · ${o.phone}`}</div>
              {o.delivery_notes && <div className="muted">Drop-off: {o.delivery_notes}</div>}
              {o.notes && <div>Note: {o.notes}</div>}
            </div>
            <Link className="linkbtn noprint" to={`/orders/${o.id}/delivery-note`}>Delivery note</Link>
          </li>
        ))}</ul>
      </>}
    </Card>
  )
}

export default function Packing() {
  const today = isoToday()
  const [view, setView] = useState('next')
  const [pick, setPick] = useState(today)
  const monday = mondayOf(today)
  const [from, to] = view === 'next' ? [today, addDays(today, 6)] : view === 'week' ? [monday, addDays(monday, 6)] : view === 'nextweek' ? [addDays(monday, 7), addDays(monday, 13)] : [pick || today, pick || today]
  const res = useResource(`/api/packing?from=${from}&to=${to}`)
  const days = res.data?.days ?? NONE
  return (
    <div className="dash packing">
      <PageHead title="Packing" sub="What to cut, what goes in each box, and who gets it.">
        <Seg label="Days" value={view} onChange={setView} options={[['next', 'Next 7 days'], ['week', 'This week'], ['nextweek', 'Next week'], ['day', 'One day']]} />
        {view === 'day' && <input type="date" aria-label="Day" value={pick} onChange={(e) => setPick(e.target.value)} />}
        <button type="button" className="primary" onClick={() => window.print()} disabled={!days.length}>Print</button>
      </PageHead>
      <Status res={res} empty={res.data && days.length === 0} emptyText={<>Nothing to pack in these days. Add an order under <Link to="/orders">Orders</Link>.</>} />
      {days.map((d) => <Day key={d.date} d={d} today={today} />)}
    </div>
  )
}
