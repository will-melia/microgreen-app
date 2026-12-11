import { useState } from 'react'
import { items, useSoldProducts } from './actions.jsx'
import Icon from './art/icons.jsx'
import { ProductArt, shortName } from './art/art.jsx'
import { CHANGES, invalidate, write } from './data.jsx'
import { Btn, Err, Field, Sheet, Stepper, toast, useSave } from './kit.jsx'
import { fmtDay, gone, money, sum } from './lib.js'

/**
 * What actually reached the customer: ordered beside delivered, line by line. The order keeps what was ordered; the money and the paperwork
 * follow what was delivered. "Nothing went" records a missed stop, which is never marked delivered by itself.
 */
export default function Handover({ o, onClose }) {
  const sold = useSoldProducts()
  const lines = items(o)
  const shop = o.shop_stock                                       // left with a sale-or-return shop: nothing is charged for it now
  const done = gone(o)
  const was = (l) => (done ? l.qty_delivered ?? l.qty_ordered : l.qty_ordered)
  const [got, setGot] = useState(() => Object.fromEntries(lines.map((l) => [l.id, was(l)])))
  const [note, setNote] = useState('')
  const [missing, setMissing] = useState(false)
  const [run, busy, err] = useSave()
  const ordered = sum(lines, (l) => l.qty_ordered), went = sum(lines, (l) => Number(got[l.id]) || 0)
  const none = missing || went === 0
  const total = none ? 0 : sum(lines, (l) => Math.max(0, (Number(got[l.id]) || 0) - l.qty_returned) * l.unit_price) + sum(o.lines.filter((l) => l.unit === 'receipt'), (l) => l.line_total) + o.delivery_charge
  const quantities = (of) => lines.map((l) => ({ id: l.id, qty_delivered: of(l), qty_returned: Math.min(l.qty_returned, of(l)) }))

  const putBack = async () => {
    if (!shop || none) await write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: shop ? 'draft' : 'confirmed' } })
    else await write(`/api/orders/${o.id}/left`, { body: { left: false } })
    if (done) await write(`/api/orders/${o.id}/deliver`, { body: { lines: quantities(was) } })
    invalidate(...CHANGES.orders)
  }
  const save = () => run(async () => {
    if (none) {
      await write(`/api/orders/${o.id}/missed`, { body: { note: note || null } }, CHANGES.orders)
      toast(`${o.customer_name}: missed. Nothing is owed`, { undo: putBack })
    } else {
      await write(`/api/orders/${o.id}/deliver`, { body: { lines: quantities((l) => Number(got[l.id]) || 0) } }, CHANGES.orders)
      toast(`${o.customer_name}: ${shop ? `${went} left at the shop` : went === ordered ? 'delivered in full' : `delivered ${went} of ${ordered}`}`, { undo: putBack })
    }
    onClose()
  })

  return (
    <Sheet tone="deliver" title={done ? 'What was delivered' : 'Short or missed'} sub={`${o.customer_name} · ${fmtDay(o.delivery_date)}`} onClose={onClose}
      foot={<>{!shop && <span className="total"><small>{none ? 'Owed' : 'To charge'}</small><b>{money(total)}</b></span>}
        <Btn kind={none ? 'danger' : 'tone'} icon={none ? 'alert' : 'deliver'} busy={busy} onClick={save}>{none ? 'Record a missed stop' : shop ? `Left ${went} of ${ordered}` : went === ordered ? 'Delivered in full' : `Delivered ${went} of ${ordered}`}</Btn></>}>
      {!missing && <>
        <ul className="rows oline-list handover">
          {lines.map((l) => (
            <li key={l.id}>
              <ProductArt crops={sold(l.product_id)?.crops ?? (l.crop_id ? [{ crop_id: l.crop_id }] : [])} size={40} />
              <span className="grow"><b>{shortName(l.name)}</b><small>Ordered {l.qty_ordered}</small></span>
              <Stepper small value={got[l.id]} min={0} max={100000} label={`${l.name} delivered`} suffix="went" onChange={(v) => setGot((g) => ({ ...g, [l.id]: v }))} />
            </li>
          ))}
        </ul>
        {went === 0 && <p className="say warn"><Icon name="alert" />Nothing on any line: this is a missed stop.</p>}
        <div><button type="button" className="textlink" onClick={() => setMissing(true)}>The whole stop was missed</button></div>
      </>}
      {none && <>
        <p className="say warn"><Icon name="alert" /><span><b>Missed stop.</b> The order is kept and marked Missed. Nothing is owed, and the app will not mark it delivered later.</span></p>
        <Field label="Why"><input type="text" maxLength={500} placeholder="e.g. van broke down" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {missing && <div><button type="button" className="textlink" onClick={() => setMissing(false)}>Something did go</button></div>}
      </>}
      {o.invoice_ref && <p className="say"><Icon name="invoice" />Invoice {o.invoice_ref} keeps its number and will show these amounts. If the customer already has it, send the new one.</p>}
      {o.amount_paid > 0 && <p className="say warn"><Icon name="paid" />{money(o.amount_paid)} is already recorded as paid on this order. It stays recorded: sort out any refund or credit with them.</p>}
      <Err msg={err} />
    </Sheet>
  )
}
