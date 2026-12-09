import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keys, useResource, write } from './data.jsx'
import { Err, NONE, WEEKDAYS, addDays, fmtDay, isoToday, useAction } from './ui.jsx'

// Type in a standing order by hand: who, which delivery day, from when, until when (optional), and what they take each time.
// Used on the Orders page and on Customers > Standing orders. Each product becomes one line there, where it can be changed or ended.
const REFRESH = ['/api/rota', '/api/customers', '/api/orders', '/api/packing', '/api/forecast', '/api/reminders', 'dash:']
const CYCLES = [['every', 'Every week'], ['week1', 'Week 1 only'], ['week2', 'Week 2 only']]
const DAY = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday', 7: 'Sunday' }
const isoDow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
const firstOn = (from, weekday) => addDays(from, (weekday - isoDow(from) + 7) % 7)

export default function StandingOrderForm({ onDone, onCancel }) {
  const customers = (useResource(keys.customers).data?.items ?? NONE).filter((c) => c.active)
  const products = (useResource(keys.products).data?.items ?? NONE).filter((p) => p.active)
  const anchor = useResource(keys.settings).data?.settings?.rota_week1_start
  const [f, setF] = useState({ customer_id: '', weekday: '', cycle: 'every', valid_from: isoToday(), valid_to: '', lines: [{ product_id: '', qty: '' }] })
  const [run, busy, err] = useAction()
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const setLine = (i, v) => setF({ ...f, lines: f.lines.map((l, j) => (j === i ? { ...l, ...v } : l)) })
  const taken = new Set(f.lines.map((l) => String(l.product_id)))
  const customer = customers.find((c) => String(c.id) === String(f.customer_id))
  const random = customer?.order_pattern === 'random'
  const first = f.weekday && f.valid_from ? firstOn(f.valid_from, Number(f.weekday)) : null
  const never = first && f.valid_to && f.valid_to < first

  const save = (e) => {
    e.preventDefault()
    run(async () => {
      if (never) throw new Error(`There is no ${DAY[f.weekday]} between those dates, so nothing would ever be delivered.`)
      await write('/api/standing-orders', { body: { ...f, make_regular: random } }, REFRESH)
      onDone(`Standing order saved for ${customer.name}: ${f.cycle === 'every' ? 'every' : f.cycle === 'week1' ? 'week 1' : 'week 2'} ${DAY[f.weekday]} from ${fmtDay(f.valid_from)}${f.valid_to ? ` until ${fmtDay(f.valid_to)}` : ', with no end date'}.`)
    })
  }
  return (
    <>
      {(!customers.length || !products.length) && <p className="foot warn">You need at least one <Link to="/customers">customer</Link> and one <Link to="/products">product</Link> first.</p>}
      <form className="mform" onSubmit={save}>
        <label>Customer
          <select required value={f.customer_id} onChange={set('customer_id')}>
            <option value="">Choose customer…</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label>Delivery day
          <select required value={f.weekday} onChange={set('weekday')}>
            <option value="">Choose day…</option>
            {WEEKDAYS.map(([d]) => <option key={d} value={d}>{DAY[d]}</option>)}
          </select>
        </label>
        <label>Which weeks<select value={f.cycle} onChange={set('cycle')}>{CYCLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>Start date<input type="date" required value={f.valid_from} onChange={set('valid_from')} /></label>
        <label>End date (optional)<input type="date" min={f.valid_from} value={f.valid_to} onChange={set('valid_to')} /></label>
        <fieldset className="lines wide-all">
          <legend>What they get each delivery</legend>
          {f.lines.map((l, i) => (
            <div className="line-row" key={i}>
              <select required aria-label={`Product ${i + 1}`} value={l.product_id} onChange={(e) => setLine(i, { product_id: e.target.value })}>
                <option value="">Choose product…</option>
                {products.map((p) => <option key={p.id} value={p.id} disabled={taken.has(String(p.id)) && String(l.product_id) !== String(p.id)}>{p.name}</option>)}
              </select>
              <label className="mini">Quantity<input type="number" required min="1" step="1" aria-label={`Quantity ${i + 1}`} value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></label>
              {f.lines.length > 1 && <button type="button" className="plain linkbtn danger" onClick={() => setF({ ...f, lines: f.lines.filter((_, j) => j !== i) })}>Remove</button>}
            </div>
          ))}
          <div className="line-foot"><button type="button" onClick={() => setF({ ...f, lines: [...f.lines, { product_id: '', qty: '' }] })}>+ Add product</button></div>
        </fieldset>
        <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Save standing order</button>{onCancel && <button type="button" onClick={onCancel}>Cancel</button>}</div>
      </form>
      {random && <p className="foot warn">{customer.name} is set to “Random”. Saving this changes them to “Standing + extras”, so you can still add one-off orders.</p>}
      {f.cycle !== 'every' && !anchor && <p className="foot warn">For alternate weeks, first say which week is week 1 under <Link to="/farm-week">Farm week</Link>.</p>}
      {never ? <p className="foot warn">There is no {DAY[f.weekday]} between those dates.</p>
        : first && f.cycle === 'every' && <p className="foot">First delivery {fmtDay(first)}. Prices come from your price list.</p>}
      <Err msg={err} />
    </>
  )
}
