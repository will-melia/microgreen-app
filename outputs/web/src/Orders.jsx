import { Fragment, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import RecordPayment from './RecordPayment.jsx'
import StandingOrderForm from './StandingOrder.jsx'
import { keys, useResource, write } from './data.jsx'
import { Card, CostCell, NONE, Err, PageHead, Seg, Status, addDays, day10, fmtDay, fmtShort, gbp, isoToday, mondayOf, num, useAction } from './ui.jsx'

// Orders: what customers ordered, delivered, paid, and what it cost. Every line carries the cost it had on the day it was added
// (order_lines.unit_cost), so profit here never moves when prices or recipes change later.
const REFRESH = ['/api/orders', '/api/packing', '/api/sales', '/api/forecast', '/api/receivables', '/api/customers', '/api/profit', '/api/rota', '/api/reminders', 'dash:']
const STATUS = { draft: ['Draft', 'wait'], confirmed: ['Confirmed', 'ok'], delivered: ['Delivered', 'done'], cancelled: ['Cancelled', 'off'] }
const removeOrder = (o) => write(`/api/orders/${o.id}`, { method: 'DELETE' }, REFRESH)
/** What the pop-up asks before an order is deleted. */
const deleteText = (o) => [`Delete this order for ${o.customer_name}, ${fmtDay(o.delivery_date)}${o.payments.length ? ', and its payments' : ''}? This cannot be undone.`,
  o.source === 'rota' && 'Only this delivery goes. Their standing order carries on as normal after it.',
  o.invoice_ref && `It has invoice number ${o.invoice_ref}. To keep your invoice records complete, use “Cancel order” instead.`].filter(Boolean).join('\n\n')
const blankLine = () => ({ product_id: '', qty_ordered: '', unit_price: '' })

// the price this customer would be charged, shown in the price box until a price is typed: their own price, else the default
function listed(products, customerId, l) {
  const p = products.find((x) => String(x.id) === String(l.product_id))
  if (!p) return { text: 'Price (from list)', price: null }
  const own = customerId ? p.customer_prices.find((c) => String(c.customer_id) === String(customerId)) : null
  if (own) return { text: `${gbp(own.unit_price, 2)} · their price`, price: own.unit_price }
  if (p.default_price != null) return { text: `${gbp(p.default_price, 2)} · default`, price: p.default_price }
  return { text: 'No price set: type one', price: null }
}
const contentsText = (p) => p?.crops.map((c) => `${c.crop_name} ${num(c.grams, 1)} g`).join(' + ')

/** The product lines of an order, for both the new and the edit form. `delivered` adds the delivered / came back boxes. */
function LineRows({ lines, setLines, products, customerId, delivered = false }) {
  const setLine = (i, p) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)))
  const taken = new Set(lines.map((l) => String(l.product_id)))
  const total = lines.reduce((a, l) => {
    const price = l.unit_price !== '' && l.unit_price != null ? Number(l.unit_price) : listed(products, customerId, l).price ?? 0
    const qty = delivered && l.id ? Number(l.qty_delivered === '' ? l.qty_ordered : l.qty_delivered) - Number(l.qty_returned || 0) : Number(l.qty_ordered || 0)
    return a + price * qty
  }, 0)
  return (
    <fieldset className="lines wide-all">
      <legend>What they ordered</legend>
      {lines.map((l, i) => {
        const p = products.find((x) => String(x.id) === String(l.product_id))
        return (
          <div className="line-row" key={l.id ?? `n${i}`}>
            {l.id
              ? <b className="line-name">{l.name}</b>
              : <select required aria-label="Product" value={l.product_id} onChange={(e) => setLine(i, { product_id: e.target.value })}>
                  <option value="">Choose product…</option>
                  {products.filter((c) => c.active).map((c) => <option key={c.id} value={c.id} disabled={taken.has(String(c.id)) && String(l.product_id) !== String(c.id)}>{c.name}</option>)}
                </select>}
            <label className="mini">Ordered<input type="number" required min="1" step="1" aria-label="Quantity" placeholder="Qty" value={l.qty_ordered} onChange={(e) => setLine(i, { qty_ordered: e.target.value })} /></label>
            {delivered && l.id && <>
              <label className="mini">Delivered<input type="number" required min="0" step="1" aria-label={`Delivered ${l.name}`} value={l.qty_delivered} onChange={(e) => setLine(i, { qty_delivered: e.target.value })} /></label>
              <label className="mini">Came back<input type="number" min="0" step="1" aria-label={`Returned ${l.name}`} placeholder="0" value={l.qty_returned} onChange={(e) => setLine(i, { qty_returned: e.target.value })} /></label>
            </>}
            <label className="mini price">Price each<input type="number" min="0" step="0.01" required={!!l.id} aria-label="Unit price" placeholder={listed(products, customerId, l).text} value={l.unit_price} onChange={(e) => setLine(i, { unit_price: e.target.value })} /></label>
            {lines.length > 1 && <button type="button" className="plain linkbtn danger" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</button>}
            {p?.crops.length > 0 && <small className="line-in muted">In each: {contentsText(p)}</small>}
          </div>
        )
      })}
      <div className="line-foot">
        <button type="button" onClick={() => setLines([...lines, blankLine()])}>+ Add product</button>
        <span className="muted">Goods total <b className="mono">{gbp(total)}</b></span>
      </div>
    </fieldset>
  )
}

// An order is never delivered before it was placed, so bringing the delivery date back takes the order date with it.
const withDelivery = (f, delivery_date) => ({ ...f, delivery_date, order_date: delivery_date && f.order_date > delivery_date ? delivery_date : f.order_date })

function NewOrder({ customers, products, onDone, onStanding, onCancel }) {
  const [kind, setKind] = useState('once')
  const [f, setF] = useState({ customer_id: '', order_date: isoToday(), delivery_date: addDays(isoToday(), 1), delivery_charge: '', notes: '', lines: [blankLine()] })
  const [run, busy, err] = useAction()
  const submit = (e) => {
    e.preventDefault()
    run(async () => {
      const r = await write('/api/orders', { body: { ...f, lines: f.lines.map((l) => ({ ...l, unit_price: l.unit_price === '' ? undefined : l.unit_price })) } }, REFRESH)
      onDone(r.order)
    })
  }
  const ready = customers.some((c) => c.active) && products.some((p) => p.active)
  return (
    <Card id="new-order-h" title="New order" aside={<div className="filters"><Seg label="Kind of order" value={kind} onChange={setKind} options={[['once', 'One-off'], ['standing', 'Standing order']]} /><button type="button" onClick={onCancel}>Cancel</button></div>}>
      {kind === 'standing' ? <StandingOrderForm onDone={onStanding} /> : <>
      {!ready && <p className="foot warn">To take an order you need at least one <Link to="/customers">customer</Link> and one <Link to="/products">product</Link>.</p>}
      <form className="mform" onSubmit={submit}>
        <label>Customer
          <select required value={f.customer_id} onChange={(e) => setF({ ...f, customer_id: e.target.value })}>
            <option value="">Choose customer…</option>
            {customers.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label>Order date<input type="date" required max={f.delivery_date} value={f.order_date} onChange={(e) => setF({ ...f, order_date: e.target.value })} /></label>
        <label>Delivery date<input type="date" required value={f.delivery_date} onChange={(e) => setF(withDelivery(f, e.target.value))} /></label>
        <label>Delivery charge<input type="number" min="0" step="0.01" value={f.delivery_charge} onChange={(e) => setF({ ...f, delivery_charge: e.target.value })} placeholder="0" /></label>
        <label className="wide">Notes (printed on the packing list and delivery note)<input maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
        <LineRows lines={f.lines} setLines={(lines) => setF({ ...f, lines })} products={products} customerId={f.customer_id} />
        <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Save order</button></div>
      </form>
      <p className="foot">Leave the price blank to use this customer’s price for the product, then its default price. Need a box with a different mix of greens? <Link to="/products">Add it under Products</Link> first.</p>
      <Err msg={err} />
      </>}
    </Card>
  )
}

function EditOrder({ o, products, onDone }) {
  const delivered = o.status === 'delivered'
  const [f, setF] = useState({
    order_date: o.order_date, delivery_date: o.delivery_date, delivery_charge: o.delivery_charge || '', invoice_ref: o.invoice_ref ?? '', notes: o.notes ?? '',
    lines: o.lines.map((l) => ({ id: l.id, name: l.name ?? l.crop_name, product_id: l.product_id, qty_ordered: l.qty_ordered, unit_price: l.unit_price, qty_delivered: l.qty_delivered ?? l.qty_ordered, qty_returned: l.qty_returned || '' })),
  })
  const [run, busy, err] = useAction()
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const lines = f.lines.map((l) => (l.id
        ? { id: l.id, qty_ordered: l.qty_ordered, unit_price: l.unit_price, ...(delivered ? { qty_delivered: l.qty_delivered, qty_returned: l.qty_returned } : {}) }
        : { product_id: l.product_id, qty_ordered: l.qty_ordered, unit_price: l.unit_price }))
      await write(`/api/orders/${o.id}`, { method: 'PUT', body: { ...f, lines } }, REFRESH)
      onDone()
    })
  }
  return (
    <form className="mform" onSubmit={save}>
      {o.source === 'rota' && <p className="foot wide-all">This changes only the delivery on {fmtDay(o.delivery_date)}. Their standing order stays the same.</p>}
      <label>Order date<input type="date" required max={f.delivery_date} value={f.order_date} onChange={(e) => setF({ ...f, order_date: e.target.value })} /></label>
      <label>Delivery date<input type="date" required value={f.delivery_date} onChange={(e) => setF(withDelivery(f, e.target.value))} /></label>
      <label>Delivery charge<input type="number" min="0" step="0.01" placeholder="0" value={f.delivery_charge} onChange={(e) => setF({ ...f, delivery_charge: e.target.value })} /></label>
      <label>Invoice number<input maxLength={40} placeholder="given when invoiced" value={f.invoice_ref} onChange={(e) => setF({ ...f, invoice_ref: e.target.value })} /></label>
      <label className="wide">Notes (printed on the packing list and delivery note)<input maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <LineRows lines={f.lines} setLines={(lines) => setF({ ...f, lines })} products={products} customerId={o.customer_id} delivered={delivered} />
      <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Save changes</button><button type="button" onClick={onDone}>Cancel</button></div>
      <Err msg={err} />
    </form>
  )
}

function PaymentForm({ o }) {
  const [pay, setPay] = useState({ amount: o.balance_owed.toFixed(2), paid_on: isoToday(), method: 'bank_transfer' })
  const [run, busy, err] = useAction()
  return (
    <form className="mform tight" onSubmit={(e) => { e.preventDefault(); run(() => write(`/api/orders/${o.id}/payments`, { body: pay }, REFRESH)) }}>
      <label>Amount<input type="number" required min="0.01" step="0.01" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></label>
      <label>Paid on<input type="date" required value={pay.paid_on} onChange={(e) => setPay({ ...pay, paid_on: e.target.value })} /></label>
      <label>Method<select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>{[['bank_transfer', 'Bank transfer'], ['cash', 'Cash'], ['card', 'Card'], ['other', 'Other']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <div className="mform-act"><button type="submit" disabled={busy}>Add payment</button></div>
      <Err msg={err} />
    </form>
  )
}

function Detail({ o, products, edit = false }) {
  const navigate = useNavigate()
  const [run, busy, err] = useAction()
  const [editing, setEditing] = useState(edit)
  const [dropped, setDropped] = useState(null)       // null = not delivering; else { lineId: { delivered, returned } }
  const act = (fn) => () => run(fn)
  const patch = (body) => act(() => write(`/api/orders/${o.id}`, { method: 'PATCH', body }, REFRESH))
  const open = o.status === 'draft' || o.status === 'confirmed'
  const live = o.status === 'confirmed' || o.status === 'delivered'
  const free = o.lines.filter((l) => !l.unit_price).length
  const setDrop = (l, k) => (e) => setDropped({ ...dropped, [l.id]: { ...dropped[l.id], [k]: e.target.value } })
  const deliver = () => run(async () => {
    const lines = Object.entries(dropped).map(([id, v]) => ({ id, qty_delivered: v.delivered === '' ? null : Number(v.delivered), qty_returned: Number(v.returned || 0) }))
    await write(`/api/orders/${o.id}/deliver`, { body: { lines } }, REFRESH)
    setDropped(null)
  })
  const confirmOrder = () => {
    if (free && !confirm(`${free} ${free === 1 ? 'line has' : 'lines have'} a price of £0. Confirm the order anyway?`)) return
    run(() => write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: 'confirmed' } }, REFRESH))
  }
  const invoice = () => run(async () => {
    if (!o.invoice_ref || !o.invoiced_on) await write(`/api/orders/${o.id}/invoice`, {}, [...REFRESH, '/api/settings'])
    navigate(`/orders/${o.id}/invoice`)
  })
  if (editing) return <div className="detail"><EditOrder o={o} products={products} onDone={() => setEditing(false)} /></div>
  return (
    <div className="detail">
      <p className="foot detail-note">Ordered {fmtShort(o.order_date)}{(o.invoice_ref || o.notes) && ' · '}{o.invoice_ref && <>Invoice <b>{o.invoice_ref}</b>{o.invoiced_on && ` · ${fmtShort(o.invoiced_on)}`}{o.notes && ' · '}</>}{o.notes}</p>
      {o.status === 'draft' && free > 0 && <p className="foot warn">{free} {free === 1 ? 'line has' : 'lines have'} no price. Press Edit order and type {free === 1 ? 'it' : 'them'} in before confirming.</p>}
      <div className="scroll"><table className="tbl small">
        <thead><tr><th>Product</th><th className="r">Ordered</th><th className="r">Sold</th><th className="r">Price</th><th className="r">Revenue</th><th className="r" title="Cost per unit, written down when the line was added">Unit cost (logged)</th><th className="r">Cost</th><th className="r">Profit</th></tr></thead>
        <tbody>{o.lines.map((l) => (
          <tr key={l.id}>
            <td className="cust">{l.name ?? l.crop_name}{l.cost_snapshot?.basis && l.cost_snapshot.basis !== 'logged' && <span className="muted"> · {l.cost_snapshot.basis}</span>}
              {contentsText(products.find((p) => p.id === l.product_id)) && <small className="muted in-each">{contentsText(products.find((p) => p.id === l.product_id))}</small>}</td>
            <td className="r mono">{l.qty_ordered}{l.unit !== 'each' && ` ${l.unit}`}</td>
            <td className="r mono">
              {dropped ? <><input className="ret" type="number" min="0" aria-label={`Delivered ${l.name}`} value={dropped[l.id].delivered} onChange={setDrop(l, 'delivered')} /> − <input className="ret" type="number" min="0" aria-label={`Returned ${l.name}`} value={dropped[l.id].returned} placeholder="0" onChange={setDrop(l, 'returned')} /> back</> : <>{num(l.qty_sold)}{l.qty_returned > 0 && <small className="muted"> ({l.qty_returned} back)</small>}</>}
            </td>
            <td className="r mono">{gbp(l.unit_price)}</td>
            <td className="r mono">{gbp(l.line_total)}</td>
            <td className="r"><CostCell value={l.unit_cost} snapshot={l.cost_snapshot} /></td>
            <td className="r mono">{l.line_cost == null ? '—' : gbp(l.line_cost)}</td>
            <td className={`r mono${l.line_profit < 0 ? ' neg' : ''}`}>{l.line_profit == null ? '—' : gbp(l.line_profit)}</td>
          </tr>
        ))}</tbody>
        <tfoot><tr>
          <td colSpan={4} className="r muted">{o.delivery_charge > 0 ? `incl. ${gbp(o.delivery_charge)} delivery` : ''}</td>
          <td className="r mono"><b>{gbp(o.total)}</b></td><td />
          <td className="r mono"><b>{gbp(o.cost)}</b></td><td className={`r mono${o.profit < 0 ? ' neg' : ''}`}><b>{gbp(o.profit)}</b></td>
        </tr></tfoot>
      </table></div>
      {o.unpriced_lines > 0 && <p className="foot warn">{o.unpriced_lines} {o.unpriced_lines === 1 ? 'line has' : 'lines have'} no cost yet, so profit is overstated. Missing: {[...new Set(o.lines.filter((l) => l.unit_cost == null).flatMap((l) => l.cost_snapshot?.missing ?? []))].slice(0, 4).join('; ') || 'not worked out yet'}. Fill that in, then press “Log missing costs”.</p>}

      <div className="detail-cols">
        <div>
          <h3>Payments</h3>
          {o.payments.length === 0 ? <p className="muted">No payments yet.</p> : (
            <ul className="plain-list">{o.payments.map((p) => (
              <li key={p.id}><span className="mono">{gbp(p.amount)}</span> · {fmtShort(day10(p.paid_on))} · {p.method.replace('_', ' ')}{' '}
                <button type="button" className="plain linkbtn danger" disabled={busy} onClick={() => confirm(`Remove this ${gbp(p.amount)} payment?`) && run(() => write(`/api/order-payments/${p.id}`, { method: 'DELETE' }, REFRESH))}>Remove</button></li>
            ))}</ul>
          )}
          {live && o.balance_owed > 0.004 && <PaymentForm key={o.balance_owed} o={o} />}
          {live && o.total > 0 && Math.abs(o.balance_owed) <= 0.004 && <p className="foot">Paid in full.</p>}
          {o.balance_owed < -0.004 && <p className="foot warn">Paid {gbp(-o.balance_owed)} more than the order is now worth. You owe the customer this.</p>}
        </div>
        <div className="detail-act">
          <h3>Actions</h3>
          {o.status === 'draft' && <button type="button" className="primary" disabled={busy} onClick={confirmOrder}>Confirm order</button>}
          {o.status === 'confirmed' && !dropped && <button type="button" className="primary" disabled={busy} onClick={() => setDropped(Object.fromEntries(o.lines.map((l) => [l.id, { delivered: l.qty_ordered, returned: '' }])))}>Mark delivered…</button>}
          {dropped && <><p className="muted wide-all">Change “Sold” above if you delivered a different amount or some came back, then confirm.</p><button type="button" className="primary" disabled={busy} onClick={deliver}>Confirm delivered</button><button type="button" onClick={() => setDropped(null)}>Back</button></>}
          {!dropped && <>
            {o.status !== 'cancelled' && <button type="button" disabled={busy} onClick={() => setEditing(true)}>{o.status === 'delivered' ? 'Edit / record returns' : 'Edit order'}</button>}
            {live && <button type="button" disabled={busy} onClick={invoice}>{o.invoice_ref ? 'Open invoice' : 'Make invoice'}</button>}
            {o.status !== 'cancelled' && <button type="button" onClick={() => navigate(`/orders/${o.id}/delivery-note`)}>Delivery note</button>}
            {o.status === 'delivered' && <button type="button" disabled={busy} onClick={() => confirm('Set this order back to “Confirmed”? The delivered and returned amounts are cleared.') && run(() => write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: 'confirmed' } }, REFRESH))}>Undo delivered</button>}
            {o.status === 'cancelled' && <button type="button" disabled={busy} onClick={patch({ status: 'confirmed' })}>Restore order</button>}
            {open && <button type="button" disabled={busy} onClick={act(() => write(`/api/orders/${o.id}/log-costs`, { body: { recost: true } }, REFRESH))} title="Re-price every line at today’s costs. Only possible until delivery.">Re-log costs at today’s prices</button>}
            {o.unpriced_lines > 0 && <button type="button" disabled={busy} onClick={act(() => write(`/api/orders/${o.id}/log-costs`, { body: {} }, REFRESH))}>Log missing costs</button>}
            {open && <button type="button" disabled={busy} onClick={patch({ status: 'cancelled' })}>Cancel order</button>}
            <button type="button" className="danger" disabled={busy} onClick={() => confirm(deleteText(o)) && run(() => removeOrder(o))}>Delete</button>
          </>}
          <Err msg={err} />
        </div>
      </div>
    </div>
  )
}

export default function Orders() {
  const ordersR = useResource(keys.orders)
  const customersR = useResource(keys.customers)
  const productsR = useResource(keys.products)
  const [status, setStatus] = useState('all')
  const [period, setPeriod] = useState('week')
  const [customer, setCustomer] = useState('')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(null)               // the order shown in full: { id, edit }
  const [adding, setAdding] = useState(false)
  const [run, busy, err] = useAction()
  const today = isoToday()
  const monday = mondayOf(today)
  const orders = ordersR.data?.orders ?? NONE
  const customers = customersR.data?.items ?? NONE
  const products = productsR.data?.items ?? NONE

  const [params, setParams] = useSearchParams()         // ?pay=<customer id> opens the payment form for them, ?pay= for anyone
  const paying = params.get('pay')
  const setPaying = (v) => setParams(v == null ? {} : { pay: v }, { replace: true })

  const [from, to] = period === 'week' ? [monday, addDays(monday, 6)] : period === 'nextweek' ? [addDays(monday, 7), addDays(monday, 13)] : period === 'next' ? [today, addDays(today, 13)] : period === '30' ? [addDays(today, -30), '9999'] : period === '90' ? [addDays(today, -90), '9999'] : ['0', '9999']
  const shown = useMemo(() => orders.filter((o) => {
    if (o.delivery_date < from || o.delivery_date > to) return false
    if (status === 'unpaid' ? !(o.balance_owed > 0.004) : status !== 'all' && o.status !== status) return false
    if (customer && String(o.customer_id) !== customer) return false
    if (q && !`${o.customer_name} ${o.invoice_ref ?? ''} ${(o.lines ?? []).map((l) => l.name ?? l.crop_name).join(' ')}`.toLowerCase().includes(q.toLowerCase())) return false
    return true
  }), [orders, from, to, status, customer, q])
  const live = shown.filter((o) => o.status === 'confirmed' || o.status === 'delivered')
  const sum = (k) => live.reduce((a, o) => a + o[k], 0)
  // standing orders due in these days that are not orders yet: shown so one delivery can be changed or left out before it is made
  const rotaWeek = (n, on) => (on ? `/api/rota/week?start=${addDays(monday, 7 * n)}` : null)
  const w0 = useResource(rotaWeek(0, period === 'week' || period === 'next')).data
  const w1 = useResource(rotaWeek(1, period === 'nextweek' || period === 'next')).data
  const w2 = useResource(rotaWeek(2, period === 'next')).data
  const coming = useMemo(() => {
    if (status !== 'all') return []
    const by = new Map()
    for (const d of [w0, w1, w2].flatMap((w) => w?.days ?? [])) {
      if (d.date < today || d.date < from || d.date > to) continue
      for (const l of d.lines) {
        if (l.has_order || (customer && String(l.customer_id) !== customer)) continue
        const key = `${d.date}|${l.customer_id}`
        const g = by.get(key) ?? { key, date: d.date, customer_id: l.customer_id, customer_name: l.customer_name, items: [] }
        g.items.push(`${l.name} ×${l.qty}`)
        by.set(key, g)
      }
    }
    return [...by.values()].filter((g) => !q || `${g.customer_name} ${g.items.join(' ')}`.toLowerCase().includes(q.toLowerCase()))
  }, [w0, w1, w2, from, to, today, status, customer, q])
  const editComing = (g) => run(async () => {           // make just this one into an order, and open it to edit
    const r = await write('/api/orders/generate', { body: { from: g.date, to: g.date, customer_id: g.customer_id } }, REFRESH)
    if (r.orders[0]) setOpen({ id: r.orders[0].id, edit: true })
  })
  const skipComing = (g) => confirm(`Leave out ${g.customer_name}’s standing order on ${fmtDay(g.date)}?\n\nOnly this delivery goes. Their standing order carries on as normal after it.`)
    && run(() => write('/api/rota/skip', { body: { customer_id: g.customer_id, date: g.date } }, REFRESH))
  const days = [...new Set([...shown.map((o) => o.delivery_date), ...coming.map((g) => g.date)])].sort((a, b) => (period === 'next' || period === 'nextweek' ? a.localeCompare(b) : b.localeCompare(a)))
  const counts = { all: orders.length, draft: orders.filter((o) => o.status === 'draft').length, confirmed: orders.filter((o) => o.status === 'confirmed').length, delivered: orders.filter((o) => o.status === 'delivered').length, unpaid: orders.filter((o) => o.balance_owed > 0.004).length }
  const [note, setNote] = useState(null)
  const backfill = () => run(async () => {
    const r = await write('/api/snapshots/backfill', {}, REFRESH)
    setNote(`${r.lines_costed} of ${r.lines_checked} order lines and ${r.trays_costed} of ${r.trays_checked} trays got a cost, using the prices of their own day. Anything still missing needs a recipe, price or harvest first.`)
  })
  const unpricedAll = orders.reduce((a, o) => a + (o.status === 'cancelled' ? 0 : o.unpriced_lines), 0)
  const [range, setRange] = useState(null)             // null = closed; else the delivery dates to create standing orders for
  const generate = () => run(async () => {
    const r = await write('/api/orders/generate', { body: range }, REFRESH)
    const span = `between ${fmtDay(range.from)} and ${fmtDay(range.to)}`
    const drafts = r.orders.filter((o) => o.status === 'draft').length
    setNote(r.created === 0
      ? (r.skipped_existing ? `Nothing new: the ${r.skipped_existing} standing ${r.skipped_existing === 1 ? 'order' : 'orders'} due ${span} already ${r.skipped_existing === 1 ? 'exists' : 'exist'}.` : `No standing orders are due ${span}. To add one, press New order and choose Standing order.`)
      : `Created ${r.created} ${r.created === 1 ? 'order' : 'orders'} for deliveries ${span}${r.skipped_existing ? ` (${r.skipped_existing} already existed)` : ''}.${drafts ? ` ${drafts} ${drafts === 1 ? 'is a draft' : 'are drafts'} because a product has no price yet.` : ''}`)
    if (r.skipped_deleted) setNote((t) => `${t} ${r.skipped_deleted} you deleted ${r.skipped_deleted === 1 ? 'was' : 'were'} left out.`)
    if (r.created) { setStatus('all'); setCustomer(''); setQ(''); setPeriod(range.from >= today && range.to <= addDays(today, 13) ? 'next' : 'all') }
    setRange(null)
  })
  const added = (o) => {                      // show the new order straight away, whichever filter was on
    setAdding(false); setStatus('all'); setCustomer(''); setQ('')
    setPeriod(o.delivery_date >= monday && o.delivery_date <= addDays(monday, 6) ? 'week' : o.delivery_date >= addDays(monday, 7) && o.delivery_date <= addDays(monday, 13) ? 'nextweek' : o.delivery_date >= today && o.delivery_date <= addDays(today, 13) ? 'next' : 'all')
    setOpen({ id: o.id })
  }

  return (
    <div className="dash">
      <PageHead title="Orders" sub="Every order, what it cost, and whether it has been paid.">
        {unpricedAll > 0 && <button type="button" onClick={backfill} disabled={busy} title="Writes a cost on every order line that has none yet, using the prices that applied on its own delivery day. Lines that already have a cost are never touched.">Log missing costs ({unpricedAll})</button>}
        <button type="button" onClick={() => { setNote(null); setPaying(paying == null ? '' : null) }} aria-expanded={paying != null}>Record payment</button>
        <button type="button" onClick={() => { setNote(null); setRange(range ? null : { from: today, to: addDays(today, 13), include_deleted: false }) }} aria-expanded={!!range} title="Creates the orders due from your standing orders, for the dates you choose. Safe to repeat.">Create from standing orders</button>
        <button type="button" className="primary" onClick={() => setAdding(true)}>New order</button>
      </PageHead>
      <Err msg={err} />
      {note && <p className="foot" role="status">{note}</p>}
      {paying != null && <RecordPayment key={paying} customerId={paying} onCancel={() => setPaying(null)} onDone={(msg) => { setPaying(null); setNote(msg) }} />}
      {adding && <NewOrder customers={customers} products={products} onDone={added} onCancel={() => setAdding(false)}
        onStanding={(msg) => { setAdding(false); setNote(`${msg} Press “Create from standing orders” to turn it into orders.`) }} />}
      {range && (
        <Card id="gen-h" title="Create orders from your standing orders" aside={<button type="button" onClick={() => setRange(null)}>Cancel</button>}>
          <form className="mform" onSubmit={(e) => { e.preventDefault(); generate() }}>
            <label>Deliveries from<input type="date" required value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
            <label>To<input type="date" required min={range.from} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
            <label className="inline"><input type="checkbox" checked={range.include_deleted} onChange={(e) => setRange({ ...range, include_deleted: e.target.checked })} />Bring back deliveries I deleted</label>
            <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Create orders</button></div>
          </form>
          <p className="foot">Up to 62 days at a time. Orders that already exist are left alone. See or change your standing orders under <Link to="/customers?tab=rota">Customers, Standing orders</Link>.</p>
        </Card>
      )}

      <div className="stat-grid four">
        <div className="stat"><div className="stat-l">Orders</div><div className="stat-v">{live.length}</div><div className="stat-s mono">confirmed + delivered in view</div></div>
        <div className="stat"><div className="stat-l">Value</div><div className="stat-v">{gbp(sum('total'), 0)}</div><div className="stat-s mono">{gbp(sum('amount_paid'), 0)} paid</div></div>
        <div className="stat"><div className="stat-l">Cost (as logged)</div><div className="stat-v">{gbp(sum('cost'), 0)}</div><div className="stat-s mono">{live.some((o) => o.unpriced_lines > 0) ? 'some lines unpriced' : 'every line priced'}</div></div>
        <div className="stat hl"><div className="stat-l">Profit</div><div className={`stat-v${sum('profit') < 0 ? ' neg' : ''}`}>{gbp(sum('profit'), 0)}</div><div className="stat-s mono">{sum('total') ? `${Math.round((sum('profit') / sum('total')) * 100)}% margin` : '—'}</div></div>
      </div>

      <Card id="orders-list-h" title="All orders"
        aside={<div className="filters">
          <Seg label="Status" value={status} onChange={setStatus} options={[['all', `All ${counts.all}`], ['draft', `Draft ${counts.draft}`], ['confirmed', `Confirmed ${counts.confirmed}`], ['delivered', `Delivered ${counts.delivered}`], ['unpaid', `Unpaid ${counts.unpaid}`]]} />
          <Seg label="Period" value={period} onChange={setPeriod} options={[['week', 'This week'], ['nextweek', 'Next week'], ['next', 'Next 14 days'], ['30', '30 days'], ['90', '90 days'], ['all', 'All']]} />
          <select aria-label="Customer" value={customer} onChange={(e) => setCustomer(e.target.value)}><option value="">All customers</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <input type="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search orders" />
        </div>}>
        <Status res={ordersR} empty={ordersR.data && shown.length === 0 && coming.length === 0} emptyText={orders.length ? 'No orders match these filters.' : <>No orders yet. Add a customer under <Link to="/customers">Customers</Link>, then create an order.</>} />
        {days.length > 0 && (
          <div className="scroll"><table className="tbl orders-t">
            <thead><tr><th>Customer</th><th>Order</th><th>Status</th><th className="r">Value</th><th className="r">Cost</th><th className="r">Profit</th><th className="r">Owed</th><th /></tr></thead>
            {days.map((d) => (
              <tbody key={d}>
                <tr className={`daystrip${d === today ? ' today' : ''}`}><th colSpan={8} scope="colgroup">{d === today ? `Today · ${fmtDay(d)}` : fmtDay(d)}</th></tr>
                {shown.filter((o) => o.delivery_date === d).map((o) => (
                  <Fragment key={o.id}>
                    <tr className={`clickrow${open?.id === o.id ? ' open' : ''}${o.status === 'cancelled' ? ' cancelled' : ''}`} onClick={() => setOpen(open?.id === o.id ? null : { id: o.id })}>
                      <td className="cust"><button type="button" className="plain rowbtn" aria-expanded={open?.id === o.id}>{o.customer_name}</button></td>
                      <td className="items">{(o.lines ?? []).map((l) => `${l.name ?? l.crop_name} ×${l.qty_ordered}`).join(', ') || '—'}</td>
                      <td><span className={`chip s-${STATUS[o.status][1]}`}>{STATUS[o.status][0]}</span>{o.source === 'rota' && <span className="chip-sub">standing</span>}</td>
                      <td className="r mono">{gbp(o.total)}</td>
                      <td className="r mono">{o.unpriced_lines > 0 ? <span className="chip wait">No cost</span> : gbp(o.cost)}</td>
                      <td className={`r mono${o.profit < 0 ? ' neg' : ''}`}>{o.status === 'cancelled' || o.status === 'draft' ? '—' : gbp(o.profit)}</td>
                      <td className="r mono">{o.balance_owed > 0.004 ? gbp(o.balance_owed) : '—'}</td>
                      <td className="r act" onClick={(e) => e.stopPropagation()}>
                        {o.status !== 'cancelled' && <button type="button" className="plain linkbtn" aria-label={`Edit ${o.customer_name}, ${fmtDay(d)}`} onClick={() => setOpen({ id: o.id, edit: true })}>Edit</button>}
                        <button type="button" className="plain linkbtn danger" disabled={busy} aria-label={`Delete ${o.customer_name}, ${fmtDay(d)}`} onClick={() => confirm(deleteText(o)) && run(() => removeOrder(o))}>Delete</button>
                      </td>
                    </tr>
                    {open?.id === o.id && <tr className="detailrow"><td colSpan={8}><Detail key={open.edit ? 'edit' : 'view'} edit={open.edit} o={o} products={products} /></td></tr>}
                  </Fragment>
                ))}
                {coming.filter((g) => g.date === d).map((g) => (
                  <tr key={g.key} className="coming">
                    <td className="cust">{g.customer_name}</td>
                    <td className="items">{g.items.join(', ')}</td>
                    <td><span className="chip s-wait">Not created</span><span className="chip-sub">standing</span></td>
                    <td className="r">—</td><td className="r">—</td><td className="r">—</td><td className="r">—</td>
                    <td className="r act">
                      <button type="button" className="plain linkbtn" disabled={busy} aria-label={`Edit ${g.customer_name}, ${fmtDay(d)}`} onClick={() => editComing(g)}>Edit</button>
                      <button type="button" className="plain linkbtn danger" disabled={busy} aria-label={`Delete ${g.customer_name}, ${fmtDay(d)}`} onClick={() => skipComing(g)}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table></div>
        )}
      </Card>
    </div>
  )
}
