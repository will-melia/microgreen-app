import { Link, useParams } from 'react-router-dom'
import { api } from './auth.jsx'
import { keys, useResource } from './data.jsx'
import { NONE, Status, addDays, day10, fmt, gbp, num } from './ui.jsx'

// The paperwork for one order: an invoice (with prices and how to pay) or a delivery note (no prices). Uses the browser's own print,
// which can also save a PDF.
const full = (iso) => fmt(iso, { day: 'numeric', month: 'long', year: 'numeric' })

export default function Paper({ kind }) {
  const { id } = useParams()
  const orderR = useResource(`/api/orders/${id}`)
  const customersR = useResource(keys.customers)
  const settingsR = useResource(keys.settings)
  const productsR = useResource(keys.products)
  const profile = useResource('/api/onboarding', () => api('/api/onboarding')).data
  const o = orderR.data?.order
  if (!o) return <div className="dash"><Status res={orderR} /><p><Link to="/orders">Back to orders</Link></p></div>

  const farm = profile?.farm
  const c = (customersR.data?.items ?? NONE).find((x) => x.id === o.customer_id)
  const s = settingsR.data?.settings
  const products = productsR.data?.items ?? NONE
  const invoice = kind === 'invoice'
  const issued = day10(o.invoiced_on)
  const due = invoice && c?.payment_days != null ? addDays(o.delivery_date, c.payment_days) : null      // same rule as “Waiting to be paid” on the Sales page
  const done = o.status === 'delivered'
  const qty = (l) => (done && l.qty_delivered != null ? l.qty_delivered : l.qty_ordered)
  const anyBack = o.lines.some((l) => l.qty_returned > 0)
  const inside = (l) => products.find((p) => p.id === l.product_id)
  const bad = o.status === 'draft' || o.status === 'cancelled'

  return (
    <div className="paper-wrap">
      <div className="paper-bar noprint">
        <Link to="/orders">← Orders</Link>
        <span style={{ flex: 1 }} />
        {invoice ? <Link to={`/orders/${id}/delivery-note`}>Delivery note</Link> : !bad && o.invoice_ref && <Link to={`/orders/${id}/invoice`}>Invoice</Link>}
        <button type="button" className="primary" onClick={() => window.print()}>Print or save as PDF</button>
      </div>
      {invoice && !farm?.addressLine1 && <p className="foot warn noprint">Your own address is missing from this invoice. Add it in your <Link to="/farm-profile">Farm profile</Link>.</p>}
      {invoice && s && !s.payment_details && <p className="foot warn noprint">No “how to pay” details yet. Add your bank details in <Link to="/settings">Settings</Link>, Invoices.</p>}
      {invoice && (!o.invoice_ref || bad) && <p className="foot warn noprint">This order has no invoice yet. Open it under <Link to="/orders">Orders</Link> and press “Make invoice”.</p>}
      <article className="paper">
        <header>
          <div>
            <div className="paper-farm">{farm?.name || 'Your farm'}</div>
            <div>{[farm?.addressLine1, farm?.addressLine2, farm?.town, farm?.county, farm?.postcode].filter(Boolean).map((x) => <div key={x}>{x}</div>)}</div>
            <div>{[farm?.phone, farm?.website].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="r">
            <h1>{invoice ? 'Invoice' : 'Delivery note'}</h1>
            {invoice && <div>Number <b>{o.invoice_ref ?? '—'}</b></div>}
            {invoice && <div>Date <b>{issued ? full(issued) : '—'}</b></div>}
            <div>{done ? 'Delivered' : 'Delivery'} <b>{full(o.delivery_date)}</b></div>
            {due && <div>Pay by <b>{full(due)}</b></div>}
          </div>
        </header>
        <div className="paper-to">
          <small>{invoice ? 'Invoice to' : 'Deliver to'}</small>
          <div><b>{o.customer_name}</b></div>
          {[c?.contact_name, c?.address_line1, c?.town, c?.postcode].filter(Boolean).map((x) => <div key={x}>{x}</div>)}
          {!invoice && c?.phone && <div>{c.phone}</div>}
          {!invoice && c?.delivery_notes && <div>Drop-off: {c.delivery_notes}</div>}
        </div>
        <table>
          <thead><tr><th>Product</th><th className="r">Qty</th>{invoice && anyBack && <th className="r">Returned</th>}{invoice && <><th className="r">Price</th><th className="r">Amount</th></>}</tr></thead>
          <tbody>{o.lines.map((l) => {
            const p = inside(l)
            return (
              <tr key={l.id}>
                <td><b>{l.name}</b>
                  {p?.crops.length > 0 && <div className="paper-sub">{p.crops.map((x) => (invoice ? x.crop_name : `${x.crop_name} ${num(x.grams, 1)} g`)).join(', ')}</div>}
                  {!invoice && p?.allergens?.length > 0 && <div className="paper-sub">Contains: <b>{p.allergens.join(', ')}</b></div>}
                </td>
                <td className="r">{num(qty(l))}</td>
                {invoice && anyBack && <td className="r">{l.qty_returned || ''}</td>}
                {invoice && <><td className="r">{gbp(l.unit_price)}</td><td className="r">{gbp(l.line_total)}</td></>}
              </tr>
            )
          })}</tbody>
          {invoice && <tfoot>
            {o.delivery_charge > 0 && <tr><td colSpan={anyBack ? 4 : 3} className="r">Delivery</td><td className="r">{gbp(o.delivery_charge)}</td></tr>}
            <tr className="paper-total"><td colSpan={anyBack ? 4 : 3} className="r">Total</td><td className="r">{gbp(o.total)}</td></tr>
            {o.amount_paid > 0 && <>
              <tr><td colSpan={anyBack ? 4 : 3} className="r">Paid</td><td className="r">{gbp(-o.amount_paid)}</td></tr>
              <tr className="paper-total"><td colSpan={anyBack ? 4 : 3} className="r">Still to pay</td><td className="r">{gbp(Math.max(0, o.balance_owed))}</td></tr>
            </>}
          </tfoot>}
        </table>
        {!invoice && o.notes && <p className="paper-note">{o.notes}</p>}
        {invoice && s?.payment_details && o.balance_owed > 0.004 && <div className="paper-pay"><small>How to pay</small><p>{s.payment_details}</p>{o.invoice_ref && <p>Please use <b>{o.invoice_ref}</b> as the reference.</p>}</div>}
        {!invoice && <div className="paper-sign"><span>Received by</span><span>Date</span></div>}
      </article>
    </div>
  )
}
