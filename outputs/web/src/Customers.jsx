import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Manage from './Manage.jsx'
import { keys, useResource, write } from './data.jsx'
import { Card, Err, NONE, PageHead, Seg, WEEKDAYS, day10, fmtShort, gbp, isoToday, useAction } from './ui.jsx'

// Customers and everything that hangs off them: what they owe, standing orders (rota) and prices. Random customers order when they like, so they never get standing-order lines.
const TYPES = ['restaurant', 'cafe', 'farm_shop', 'online', 'market', 'private', 'other'].map((v) => [v, v.replace('_', ' ')])
const PATTERNS = [['standing', 'Standing order'], ['mixed', 'Standing + extras'], ['random', 'Random (orders when they like)']]
const TERMS = [['invoice', 'Invoice'], ['sale_and_return', 'Sale or return'], ['cash', 'Cash'], ['prepaid', 'Prepaid']]
const CHANGES = ['/api/customers', '/api/rota', '/api/prices', '/api/product-prices', '/api/products', '/api/pack-weights', '/api/forecast', '/api/orders', '/api/sales', '/api/receivables']
const TABS = [['customers', 'Customers'], ['rota', 'Standing orders'], ['prices', 'Prices']]
const cycleText = { every: 'Every week', week1: 'Week 1 only', week2: 'Week 2 only' }

// One payment that covers everything a customer owes, or part of it. The oldest orders are paid off first.
function TakePayment({ customer, owed, onClose }) {
  const [f, setF] = useState({ amount: owed.toFixed(2), paid_on: isoToday(), method: 'bank_transfer' })
  const [run, busy, err] = useAction()
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const r = await write(`/api/customers/${customer.id}/payments`, { body: f }, CHANGES)
      onClose(`${gbp(f.amount)} from ${customer.name} recorded against ${r.payments.length} ${r.payments.length === 1 ? 'order' : 'orders'}, oldest first.`)
    })
  }
  return (
    <Card id="pay-h" title={`Payment from ${customer.name}`} aside={<span className="mono muted">owes {gbp(owed)}</span>}>
      <form className="mform" onSubmit={save}>
        <label>Amount<input type="number" required min="0.01" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
        <label>Paid on<input type="date" required value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></label>
        <label>Method<select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{[['bank_transfer', 'Bank transfer'], ['cash', 'Cash'], ['card', 'Card'], ['other', 'Other']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Record payment</button><button type="button" onClick={() => onClose()}>Cancel</button></div>
      </form>
      <p className="foot">Pays off the oldest orders first. To pay one particular order, open it under <Link to="/orders">Orders</Link>.</p>
      <Err msg={err} />
    </Card>
  )
}

export default function Customers() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'customers'
  const customersR = useResource(keys.customers)
  const cropsR = useResource(keys.crops)
  const productsR = useResource(keys.products)
  const customers = useMemo(() => customersR.data?.items ?? [], [customersR.data])
  const crops = useMemo(() => cropsR.data?.crops ?? [], [cropsR.data])
  const products = useMemo(() => productsR.data?.items ?? [], [productsR.data])
  const cName = useMemo(() => new Map(customers.map((c) => [c.id, c.name])), [customers])
  const kName = useMemo(() => new Map(crops.map((c) => [c.id, c.name])), [crops])
  const pName = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products])
  const pOpts = products.filter((p) => p.active).map((p) => [p.id, p.name])
  const cOpts = customers.map((c) => [c.id, c.name])
  const productName = (id) => `${pName.get(Number(id)) ?? 'Current product'} (retired)`
  const nonRandom = customers.filter((c) => c.order_pattern !== 'random').map((c) => [c.id, c.name])
  const summaryR = useResource(keys.customerSummary)
  const owed = useMemo(() => new Map((summaryR.data?.customers ?? NONE).map((c) => [c.customer_id, c])), [summaryR.data])
  const [paying, setPaying] = useState(null)
  const [note, setNote] = useState(null)
  const range = (r) => (r.valid_to ? `${fmtShort(day10(r.valid_from))} – ${fmtShort(day10(r.valid_to))}` : `from ${fmtShort(day10(r.valid_from))}`)

  return (
    <div className="dash">
      <PageHead title="Customers" sub="Who you sell to, what they have on standing order, and what you charge them.">
        <Seg label="Section" value={tab} onChange={(t) => setParams(t === 'customers' ? {} : { tab: t }, { replace: true })} options={TABS} />
      </PageHead>

      {tab === 'customers' && note && <p className="foot" role="status">{note}</p>}
      {tab === 'customers' && paying && <TakePayment key={paying.id} customer={paying} owed={owed.get(paying.id)?.balance_owed ?? 0} onClose={(msg) => { setPaying(null); setNote(msg ?? null) }} />}
      {tab === 'customers' && (
        <Manage title="Customers" noun="customer" path="/api/customers" refresh={CHANGES} addLabel="Add customer"
          intro="Random customers order whenever they like with no set amount, so they have no standing order; their orders are typed in one at a time."
          fields={[
            { key: 'name', label: 'Name', required: true, max: 120 },
            { key: 'customer_type', label: 'Type', type: 'select', options: TYPES, required: true, default: 'restaurant' },
            { key: 'order_pattern', label: 'Orders', type: 'select', options: PATTERNS, required: true, default: 'random' },
            { key: 'terms', label: 'Payment terms', type: 'select', options: TERMS, required: true, default: 'invoice' },
            { key: 'payment_days', label: 'Days to pay', type: 'number', step: 1 },
            { key: 'contact_name', label: 'Contact' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'phone', label: 'Phone' },
            { key: 'address_line1', label: 'Address' }, { key: 'town', label: 'Town' }, { key: 'postcode', label: 'Postcode' },
            { key: 'delivery_notes', label: 'Delivery notes (gate code, drop-off)', wide: true }, { key: 'notes', label: 'Notes', wide: true },
            { key: 'active', label: 'Still buying', type: 'checkbox', default: true },
          ]}
          columns={[
            { key: 'name', label: 'Customer', render: (r) => <b>{r.name}</b> },
            { key: 'customer_type', label: 'Type', render: (r) => r.customer_type.replace('_', ' ') },
            { key: 'order_pattern', label: 'Orders', render: (r) => PATTERNS.find(([k]) => k === r.order_pattern)?.[1] },
            { key: 'terms', label: 'Terms', render: (r) => `${TERMS.find(([k]) => k === r.terms)?.[1]}${r.payment_days != null ? ` · ${r.payment_days}d` : ''}` },
            { key: 'contact', label: 'Contact', render: (r) => [r.contact_name, r.phone || r.email].filter(Boolean).join(' · ') || '—' },
            { key: 'owed', label: 'Owes you', right: true, render: (r) => { const v = owed.get(r.id)?.balance_owed ?? 0; return v > 0.004 ? <b>{gbp(v)}</b> : '—' } },
            { key: 'active', label: 'Status', render: (r) => (r.active ? <span className="chip ok">Active</span> : <span className="chip s-off">Stopped</span>) },
          ]}
          extraActions={(r) => (owed.get(r.id)?.balance_owed ?? 0) > 0.004 && <button type="button" className="plain linkbtn" onClick={() => { setNote(null); setPaying(r); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>Take payment</button>} />
      )}

      {tab === 'rota' && (
        <Manage title="Standing orders" noun="standing order" path="/api/rota" refresh={CHANGES} addLabel="Add standing order"
          intro="What a regular customer takes every delivery. Press “Create from standing orders” on the Orders page to turn these into orders. To change one, end the old line (valid to) and add a new one, so past weeks stay correct."
          empty={nonRandom.length ? 'No standing orders yet.' : 'Add a customer who is not set to Random first.'}
          fields={[
            { key: 'customer_id', label: 'Customer', type: 'select', options: nonRandom, required: true },
            { key: 'product_id', label: 'Product', type: 'select', options: pOpts, required: true, nameOf: productName },
            { key: 'weekday', label: 'Delivery day', type: 'select', options: WEEKDAYS, required: true },
            { key: 'cycle', label: 'Which weeks', type: 'select', required: true, default: 'every', options: Object.entries(cycleText) },
            { key: 'qty', label: 'Quantity', type: 'number', step: 1, required: true },
            { key: 'valid_from', label: 'From', type: 'date', must: true, hint: 'Blank = today. Use an earlier date to cover past weeks.' },
            { key: 'valid_to', label: 'Until', type: 'date' },
          ]}
          columns={[
            { key: 'customer', label: 'Customer', render: (r) => <b>{cName.get(r.customer_id) ?? r.customer_id}</b> },
            { key: 'day', label: 'Day', render: (r) => WEEKDAYS.find(([k]) => k === r.weekday)?.[1] },
            { key: 'product', label: 'Product', render: (r) => (r.product_id ? pName.get(r.product_id) ?? r.product_id : kName.get(r.crop_id) ?? r.crop_id) },
            { key: 'qty', label: 'Quantity', right: true, render: (r) => String(r.qty) },
            { key: 'cycle', label: 'Weeks', render: (r) => cycleText[r.cycle] },
            { key: 'range', label: 'Valid', render: range },
            { key: 'now', label: '', render: (r) => (!r.valid_to || day10(r.valid_to) >= isoToday() ? <span className="chip ok">Current</span> : <span className="chip s-off">Ended</span>) },
          ]} />
      )}

      {tab === 'prices' && (
        <Manage title="Prices" noun="price" path="/api/product-prices" refresh={CHANGES} addLabel="Add price"
          intro="The price of each product. Leave customer blank for the default price; a customer's own price wins. Past orders keep the price they were charged, so add a new row with a new start date rather than editing. (Quick changes to current prices can also be made on the Products page.)"
          fields={[
            { key: 'product_id', label: 'Product', type: 'select', options: pOpts, required: true, nameOf: productName },
            { key: 'customer_id', label: 'Customer (blank = everyone)', type: 'select', options: cOpts },
            { key: 'unit_price', label: 'Price', type: 'number', required: true },
            { key: 'valid_from', label: 'From', type: 'date', must: true, hint: 'Blank = today.' }, { key: 'valid_to', label: 'Until', type: 'date' },
          ]}
          columns={[
            { key: 'product', label: 'Product', render: (r) => <b>{pName.get(r.product_id) ?? r.product_id}</b> },
            { key: 'customer', label: 'For', render: (r) => (r.customer_id ? cName.get(r.customer_id) : 'Everyone (default)') },
            { key: 'price', label: 'Price', right: true, render: (r) => gbp(r.unit_price) },
            { key: 'range', label: 'Valid', render: range },
          ]} />
      )}
    </div>
  )
}
