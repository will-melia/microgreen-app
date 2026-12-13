import { shortName } from './art/art.jsx'
import { Link, useParams } from 'react-router-dom'
import { useSoldProducts } from './actions.jsx'
import Icon from './art/icons.jsx'
import { CHANGES, keys, useResource, write } from './data.jsx'
import { Btn, Wait, toast, tryTo } from './kit.jsx'
import { NONE, addDays, day10, fmt, money, num } from './lib.js'
import { download, invoiceFileName, pdfBytes } from './pdf.js'

// The paperwork for one order: an invoice (with prices and how to pay) or a delivery note (no prices). Both print; an invoice is also
// downloaded as a PDF file ready to attach. Nothing is ever sent from here.
const full = (iso) => fmt(iso, { day: 'numeric', month: 'long', year: 'numeric' })

export default function Paper({ kind }) {
  const { id } = useParams()
  const orderR = useResource(`/api/orders/${id}`)
  const customersR = useResource(keys.customers)
  const settingsR = useResource(keys.settings)
  const sold = useSoldProducts()
  const profile = useResource(keys.me).data
  const logoR = useResource(keys.logo)
  const o = orderR.data?.order
  if (!o) return <div className="stack"><Wait res={orderR} /><p><Link to="/orders">Back to orders</Link></p></div>

  const farm = profile?.farm
  const c = (customersR.data?.items ?? NONE).find((x) => x.id === o.customer_id)
  const s = settingsR.data?.settings
  const invoice = kind === 'invoice'
  const issued = day10(o.invoiced_on)
  const due = invoice && c?.payment_days != null ? addDays(o.delivery_date, c.payment_days) : null      // same rule as “Waiting to be paid” on the Sales page
  const done = o.status === 'delivered'
  const qty = (l) => (done && l.qty_delivered != null ? l.qty_delivered : l.qty_ordered)
  const anyBack = o.lines.some((l) => l.qty_returned > 0)
  const short = done && o.lines.some((l) => l.qty_delivered != null && l.qty_delivered !== l.qty_ordered)      // say what was ordered as well as what came
  const span = 3 + (anyBack ? 1 : 0) + (short ? 1 : 0)
  const inside = (l) => sold(l.product_id)
  const bad = o.status === 'draft' || o.status === 'cancelled'
  // who it is from, the same on the page and in the file
  const logo = logoR.data?.logo
  const sender = [
    farm?.legalName !== farm?.name && farm?.legalName, farm?.addressLine1, farm?.addressLine2, farm?.town, farm?.county, farm?.postcode,
    [farm?.phone, farm?.email, farm?.website].filter(Boolean).join(' · '),
    invoice && farm?.vatNumber && `VAT number ${farm.vatNumber}`, invoice && farm?.companyNumber && `Company number ${farm.companyNumber}`,
  ].filter(Boolean)

  // the same facts as the page below, as a file
  const ready = invoice && !bad && !!o.invoice_ref && !!s && !logoR.loading && (!!c || customersR.data != null)
  const fileName = invoiceFileName(o.invoice_ref, o.customer_name)
  const makeFile = () => new File([pdfBytes({
    title: 'Invoice',
    logo,
    from: [farm?.name || 'Your farm', ...sender],
    meta: [['Number', o.invoice_ref], ...(issued ? [['Date', full(issued)]] : []), [done ? 'Delivered' : 'Delivery', full(o.delivery_date)], ...(due ? [['Pay by', full(due)]] : [])],
    toTitle: 'Invoice to',
    to: [o.customer_name, ...[c?.contact_name, c?.address_line1, c?.town, c?.postcode].filter(Boolean)],
    columns: [...(short ? ['Ordered'] : []), short ? 'Delivered' : 'Qty', ...(anyBack ? ['Returned'] : []), 'Price', 'Amount'],
    rows: o.lines.map((l) => ({
      name: l.name, sub: inside(l)?.crops.length > 1 ? inside(l).crops.map((x) => shortName(x.crop_name)).join(', ') : '',
      cells: [...(short ? [num(l.qty_ordered)] : []), num(qty(l)), ...(anyBack ? [String(l.qty_returned || '')] : []), money(l.unit_price), money(l.line_total)],
    })),
    totals: [...(o.delivery_charge > 0 ? [['Delivery', money(o.delivery_charge)]] : []), ['Total', money(o.total), true],
      ...(o.amount_paid > 0 ? [['Paid', money(-o.amount_paid)], ['Still to pay', money(Math.max(0, o.balance_owed)), true]] : [])],
    notes: s.payment_details && o.balance_owed > 0.004 ? [{ title: 'How to pay', text: `${s.payment_details}\nPlease use ${o.invoice_ref} as the reference.` }] : [],
  })], fileName, { type: 'application/pdf' })
  const save = () => { download(makeFile()); toast(`${fileName} is in your downloads`) }
  const canShare = ready && typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] })
  const share = async () => {
    try { await navigator.share({ files: [makeFile()], title: `Invoice ${o.invoice_ref}` }) } catch (e) { if (e.name !== 'AbortError') save() }
  }
  const mail = c?.email && `mailto:${c.email}?subject=${encodeURIComponent(`Invoice ${o.invoice_ref}${farm?.name ? ` from ${farm.name}` : ''}`)}&body=${encodeURIComponent(
    `Hello,\n\nPlease find attached invoice ${o.invoice_ref} for ${money(o.total)}, ${done ? 'delivered' : 'for delivery'} ${full(o.delivery_date)}.\n\nThank you${farm?.name ? `,\n${farm.name}` : ''}`)}`

  return (
    <div className="paper-wrap">
      <div className="paper-bar noprint">
        <Link className="btn" to="/orders"><Icon name="left" /><span>Orders</span></Link><span className="grow" />
        {invoice ? <Link className="btn" to={`/orders/${id}/delivery-note`}><Icon name="note" /><span>Delivery note</span></Link> : !bad && o.invoice_ref && <Link className="btn" to={`/orders/${id}/invoice`}><Icon name="invoice" /><span>Invoice</span></Link>}
        <Btn kind={ready || (invoice && !bad && !o.invoice_ref) ? undefined : 'primary'} icon="print" onClick={() => window.print()}>Print</Btn>
        {ready && mail && <a className="btn" href={mail} onClick={save}><Icon name="mail" /><span>Email</span></a>}
        {canShare && <Btn icon="link" onClick={share}>Share</Btn>}
        {ready && <Btn kind="primary" icon="invoice" onClick={save}>PDF</Btn>}
        {invoice && !bad && !o.invoice_ref && <Btn kind="primary" icon="invoice" onClick={() => tryTo(() => write(`/api/orders/${o.id}/invoice`, {}, CHANGES.orders))}>Give it a number</Btn>}
      </div>
      {ready && <p className="say noprint mb"><Icon name="mail" /><span>{mail ? <>This app cannot attach files to an email. <b>Email</b> downloads <b>{fileName}</b> and opens a message to {c.email}: attach that file, then send it yourself.</>
        : <>There is no email address for {o.customer_name}. <b>PDF</b> gives you {fileName} to attach.</>} Nothing is sent from here.</span></p>}
      {invoice && !farm?.addressLine1 && <p className="say warn noprint mb">Your address is missing.<Link to="/setup">Add it</Link></p>}
      {invoice && s && !s.payment_details && <p className="say warn noprint mb">There is nothing here about how to pay you.<Link to="/setup">Add it</Link></p>}
      {invoice && bad && <p className="say warn noprint mb">This order is {o.status !== 'draft' ? 'cancelled' : o.is_estimate ? 'an estimate nobody has confirmed' : 'waiting for a price'}, so it has no invoice.</p>}
      <article className="paper">
        <header>
          <div>
            {logo && <img className="paper-logo" src={logo} alt="" />}
            <div className="paper-farm">{farm?.name || 'Your farm'}</div>
            <div>{sender.map((x, i) => <div key={i}>{x}</div>)}</div>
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
          <thead><tr><th>Product</th>{short && <th className="r">Ordered</th>}<th className="r">{short ? 'Delivered' : 'Qty'}</th>{invoice && anyBack && <th className="r">Returned</th>}{invoice && <><th className="r">Price</th><th className="r">Amount</th></>}</tr></thead>
          <tbody>{o.lines.map((l) => {
            const p = inside(l)
            return (
              <tr key={l.id}>
                <td><b>{l.name}</b>
                  {p && (invoice ? p.crops.length > 1 : p.crops.length > 0) && <div className="paper-sub">{p.crops.map((x) => (invoice ? shortName(x.crop_name) : `${shortName(x.crop_name)} ${num(x.grams, 1)} g`)).join(', ')}</div>}
                  {!invoice && p?.allergens?.length > 0 && <div className="paper-sub">Contains: <b>{p.allergens.join(', ')}</b></div>}
                </td>
                {short && <td className="r">{num(l.qty_ordered)}</td>}
                <td className="r">{num(qty(l))}</td>
                {invoice && anyBack && <td className="r">{l.qty_returned || ''}</td>}
                {invoice && <><td className="r">{money(l.unit_price)}</td><td className="r">{money(l.line_total)}</td></>}
              </tr>
            )
          })}</tbody>
          {invoice && <tfoot>
            {o.delivery_charge > 0 && <tr><td colSpan={span} className="r">Delivery</td><td className="r">{money(o.delivery_charge)}</td></tr>}
            <tr className="paper-total"><td colSpan={span} className="r">Total</td><td className="r">{money(o.total)}</td></tr>
            {o.amount_paid > 0 && <>
              <tr><td colSpan={span} className="r">Paid</td><td className="r">{money(-o.amount_paid)}</td></tr>
              <tr className="paper-total"><td colSpan={span} className="r">Still to pay</td><td className="r">{money(Math.max(0, o.balance_owed))}</td></tr>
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
