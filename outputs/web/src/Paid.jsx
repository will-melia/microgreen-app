import { useState } from 'react'
import { HOW, pay } from './actions.jsx'
import { Btn, Chips, Field, Form, Sheet, Tag, When } from './kit.jsx'
import { fmt, fmtDay, isoToday, money, plural, priceText, sum } from './lib.js'

const pence = (n) => Math.round(Number(n) * 100) / 100
const dated = (d) => (d.slice(0, 4) === isoToday().slice(0, 4) ? fmtDay(d) : fmt(d, { day: 'numeric', month: 'short', year: 'numeric' }))

/** A customer paid: tick the invoices the money was for. The amount follows the ticks; type a smaller one for a part payment. `o` comes from useOwed(). */
export function PickPaid({ o, onClose }) {
  const [on, setOn] = useState(() => new Set(o.rows.length === 1 ? [o.rows[0].id] : []))
  const [typed, setTyped] = useState(null)                          // null = exactly what is ticked
  const [how, setHow] = useState(o.method)
  const [day, setDay] = useState(isoToday())
  const picked = o.rows.filter((r) => on.has(r.id))
  const total = pence(sum(picked, (r) => pence(r.balance_owed)))
  const amount = typed ?? (total ? priceText(total) : '')
  const ok = picked.length > 0 && Number(amount) > 0 && Number(amount) <= total + 0.001
  const pick = (ids) => { setOn(new Set(ids)); setTyped(null) }
  const toggle = (id) => pick(on.has(id) ? [...on].filter((x) => x !== id) : [...on, id])
  const save = async () => { if (ok && await pay({ ...o, amount: Number(amount), order_ids: picked.map((r) => r.id), method: how, paid_on: day })) onClose() }
  const hint = !picked.length ? 'Tick what was paid.'
    : Number(amount) > total + 0.001 ? `The ticked ones come to ${money(total)}. Tick more, or lower the amount.`
      : ok && Number(amount) < total - 0.001 ? `${money(total - Number(amount))} stays owed${picked.length > 1 ? '. The oldest ticked one is paid first.' : '.'}` : null
  return (
    <Sheet tone="money" title={o.name} sub={`Owes ${money(o.owed)} on ${plural(o.rows.length, 'invoice')}`} onClose={onClose}
      foot={<><When value={day} onChange={setDay} label="Paid on" /><Btn kind="tone" icon="paid" disabled={!ok} onClick={save}>{ok ? `Paid ${money(amount)}` : 'Paid'}</Btn></>}>
      <div className="group">
        <h3>Which ones were paid?{o.rows.length > 1 && <button type="button" className="textlink" onClick={() => pick(picked.length === o.rows.length ? [] : o.rows.map((r) => r.id))}>{picked.length === o.rows.length ? 'Untick all' : 'Tick all'}</button>}</h3>
        <ul className="rows panel pick-paid">{o.rows.map((r) => (
          <li key={r.id}><label className="rowhit">
            <input type="checkbox" checked={on.has(r.id)} onChange={() => toggle(r.id)} />
            <span className="grow"><b>{dated(r.delivery_date)}</b><small>{[r.invoice_ref ?? 'No invoice number', r.amount_paid > 0 && `${money(r.amount_paid)} paid`].filter(Boolean).join(' · ')}</small></span>
            {r.days_overdue > 0 && <Tag tone="bad">{plural(r.days_overdue, 'day')} late</Tag>}
            <span className="mono">{money(r.balance_owed)}</span>
          </label></li>
        ))}</ul>
      </div>
      <Form onSave={save}>
        <Field label="How much" hint={hint}><input type="number" inputMode="decimal" step="any" min="0" value={amount} disabled={!picked.length} onChange={(e) => setTyped(e.target.value)} /></Field>
        <Chips label="How" value={how} onChange={setHow} options={HOW} /><button type="submit" hidden />
      </Form>
    </Sheet>
  )
}
