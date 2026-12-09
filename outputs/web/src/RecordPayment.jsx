import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keys, useResource, write } from './data.jsx'
import { Card, Err, NONE, day10, fmtShort, gbp, isoToday, useAction } from './ui.jsx'

// Log money a customer has paid you. It pays off their oldest invoice first and works up, the last one in part if the money runs out,
// unless the invoices they said they were paying are ticked. What will happen is shown before saving.
const REFRESH = ['/api/orders', '/api/customers', '/api/receivables', '/api/sales', '/api/profit', '/api/reminders', 'dash:']
const METHODS = [['bank_transfer', 'Bank transfer'], ['cash', 'Cash'], ['card', 'Card'], ['other', 'Other']]
const pence = (n) => Math.round(n * 100) / 100

export default function RecordPayment({ customerId = '', onDone, onCancel }) {
  const owedR = useResource(keys.receivables)
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const items = owedR.data?.items ?? NONE
  const [cust, setCust] = useState(String(customerId))
  const [typed, setTyped] = useState(null)              // null = the amount box follows what is owed
  const [f, setF] = useState({ paid_on: isoToday(), method: 'bank_transfer', notes: '' })
  const [picked, setPicked] = useState(() => new Set())
  const [run, busy, err, setErr] = useAction()

  const payers = useMemo(() => {
    const m = new Map()
    for (const r of items) { const c = m.get(r.customer_id) ?? { id: r.customer_id, name: r.customer_name, owed: 0 }; c.owed += r.balance_owed; m.set(r.customer_id, c) }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [items])
  // same order as the server pays them in
  const due = useMemo(() => items.filter((r) => String(r.customer_id) === cust).sort((a, b) => a.delivery_date.localeCompare(b.delivery_date) || a.id - b.id), [items, cust])
  const chosen = picked.size ? due.filter((r) => picked.has(r.id)) : due
  const total = pence(chosen.reduce((a, r) => a + pence(r.balance_owed), 0))
  const amount = typed ?? (total ? total.toFixed(2) : '')
  let left = Math.min(Number(amount) || 0, total)
  const pays = new Map()
  for (const r of chosen) { const p = pence(Math.min(left, pence(r.balance_owed))); pays.set(r.id, p); left = pence(left - p) }
  const tooMuch = Number(amount) > total + 0.001

  const received = useMemo(() => orders.filter((o) => String(o.customer_id) === cust)
    .flatMap((o) => (o.payments ?? []).map((p) => ({ ...p, order: o }))).sort((a, b) => b.paid_on.localeCompare(a.paid_on) || b.id - a.id), [orders, cust])
  const who = payers.find((c) => String(c.id) === cust)?.name ?? orders.find((o) => String(o.customer_id) === cust)?.customer_name
  const pick = (id) => { const n = new Set(picked); if (!n.delete(id)) n.add(id); setPicked(n); setTyped(null) }
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const r = await write(`/api/customers/${cust}/payments`, { body: { ...f, amount, order_ids: [...picked] } }, REFRESH)
      const part = r.payments.find((p) => p.still_owed > 0.004)
      onDone(`${gbp(amount)} from ${who} recorded against ${r.payments.length} ${r.payments.length === 1 ? 'order' : 'orders'}${picked.size ? '' : ', oldest first'}.${part ? ` The one delivered ${fmtShort(part.delivery_date)} is part paid, with ${gbp(part.still_owed)} still to come.` : ''}`)
    })
  }

  return (
    <Card id="pay-h" title={who ? `Payment from ${who}` : 'Record a payment'} aside={<button type="button" onClick={onCancel}>Close</button>}>
      <form className="mform" onSubmit={save}>
        <label>Who paid
          <select required value={cust} onChange={(e) => { setCust(e.target.value); setPicked(new Set()); setTyped(null); setErr(null) }}>
            <option value="">Choose customer…</option>
            {cust && !payers.some((c) => String(c.id) === cust) && <option value={cust}>{who ?? 'This customer'} · owes nothing</option>}
            {payers.map((c) => <option key={c.id} value={c.id}>{c.name} · owes {gbp(c.owed)}</option>)}
          </select>
        </label>
        <label>Amount received<input type="number" required min="0.01" step="0.01" value={amount} onChange={(e) => setTyped(e.target.value)} /></label>
        <label>Paid on<input type="date" required value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></label>
        <label>Method<select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="wide">Notes<input maxLength={1000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
        <div className="mform-act"><button type="submit" className="primary" disabled={busy || !due.length || tooMuch}>Save payment</button></div>
      </form>
      {tooMuch && cust && <p className="foot warn">{picked.size ? `The invoices you ticked only come to ${gbp(total)}. Tick more, or lower the amount.` : `${who ?? 'This customer'} only owes ${gbp(total)}.`}</p>}
      <Err msg={err} />
      {cust && due.length === 0 && owedR.data && <p className="foot">{who ?? 'This customer'} does not owe anything.</p>}
      {due.length > 0 && <>
        <p className="lede pay-how">{picked.size ? 'Paying only the ticked invoices.' : 'Pays the oldest first. If they told you which invoices it is for, tick those.'}</p>
        <div className="scroll"><table className="tbl small">
          <thead><tr><th>Only these</th><th>Invoice</th><th>Invoice date</th><th>Delivered</th><th className="r">Owed</th><th className="r">This payment</th><th className="r">Left to pay</th></tr></thead>
          <tbody>{due.map((r) => {
            const p = pays.get(r.id) ?? 0
            return (
              <tr key={r.id} className={p ? '' : 'unpaid-row'}>
                <td><input type="checkbox" aria-label={`Pay ${r.invoice_ref ?? `the order delivered ${fmtShort(r.delivery_date)}`}`} checked={picked.has(r.id)} onChange={() => pick(r.id)} /></td>
                <td className="cust">{r.invoice_ref ?? <span className="muted">not invoiced</span>}</td>
                <td>{r.invoiced_on ? fmtShort(day10(r.invoiced_on)) : '—'}</td>
                <td>{fmtShort(r.delivery_date)}{r.days_overdue > 0 && <span className="pill warn" style={{ marginLeft: 8 }}>{r.days_overdue} days late</span>}</td>
                <td className="r mono">{gbp(r.balance_owed)}{r.amount_paid > 0.004 && <small className="muted in-each">of {gbp(r.total)}</small>}</td>
                <td className="r mono">{p ? <b>{gbp(p)}</b> : '—'}</td>
                <td className="r mono">{p >= pence(r.balance_owed) ? 'Paid' : gbp(r.balance_owed - p)}</td>
              </tr>
            )
          })}</tbody>
        </table></div>
      </>}
      {received.length > 0 && (
        <details className="pay-log">
          <summary>Payments already logged ({received.length})</summary>
          <ul className="plain-list">{received.slice(0, 30).map((p) => (
            <li key={p.id}><span className="mono">{gbp(p.amount)}</span> on {fmtShort(p.paid_on)} · {p.method.replace('_', ' ')} · for {p.order.invoice_ref ?? 'the order'} delivered {fmtShort(p.order.delivery_date)}{p.notes && ` · ${p.notes}`}{' '}
              <button type="button" className="plain linkbtn danger" disabled={busy} onClick={() => confirm(`Remove this ${gbp(p.amount)} payment? ${who} will owe it again.`) && run(() => write(`/api/order-payments/${p.id}`, { method: 'DELETE' }, REFRESH))}>Remove</button></li>
          ))}</ul>
          {received.length > 30 && <p className="foot">The latest 30. Older ones are on each order under <Link to="/orders">Orders</Link>.</p>}
        </details>
      )}
    </Card>
  )
}
