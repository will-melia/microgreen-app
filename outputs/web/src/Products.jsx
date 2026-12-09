import { useMemo, useState } from 'react'
import { api as authedFetch } from './auth.jsx'
import { invalidate, keys, useResource } from './data.jsx'
import { AddCropHint, NONE, growingCrops } from './ui.jsx'
import './Products.css'

// auth.jsx's api() resolves to { ok:false, error } on failure; this wrapper throws instead so forms can show the message.
async function api(path, opts) {
  const r = await authedFetch(path, opts)
  if (!r.ok) throw new Error(r.error || 'Request failed.')
  return r
}

const gbp = (v) => (v == null ? '—' : `£${Number(v).toFixed(2)}`)
const g = (v) => `${Number(v).toLocaleString('en-GB', { maximumFractionDigits: 2 })} g`
const PACK_CATEGORIES = [['packaging', 'Packaging (box, bag, punnet)'], ['label', 'Label']]
const blank = () => ({ name: '', description: '', notes: '', active: true, crops: [{ crop_id: '', grams: '' }], packaging: [], default_price: '', customer_prices: [] })

/** A list of [select + amount + remove] rows. `options` = [{ id, name, hint }]. */
function LineEditor({ title, options, lines, idKey, amountKey, amountLabel, step, onChange, empty, share, addText = '+ Add' }) {
  const sum = share ? lines.reduce((a, l) => a + (Number(l[amountKey]) || 0), 0) : 0
  const used = new Set(lines.map((l) => String(l[idKey])))
  const set = (i, patch) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  return (
    <fieldset className="prod-lines">
      <legend>{title}</legend>
      {lines.length === 0 && <p className="muted">{empty}</p>}
      {lines.map((l, i) => (
        <div className="prod-line" key={i}>
          <select value={l[idKey]} required onChange={(e) => set(i, { [idKey]: e.target.value })} aria-label={title}>
            <option value="">Choose…</option>
            {options.map((o) => (
              <option key={o.id} value={o.id} disabled={used.has(String(o.id)) && String(l[idKey]) !== String(o.id)}>{o.name}</option>
            ))}
          </select>
          <input type="number" min="0" step={step} required placeholder={amountLabel} value={l[amountKey]}
            onChange={(e) => set(i, { [amountKey]: e.target.value })} aria-label={`${amountLabel} for line ${i + 1}`} />
          <span className="muted unit">{amountLabel === 'grams' ? 'g' : options.find((o) => String(o.id) === String(l[idKey]))?.hint ?? ''}</span>
          {share && <span className="muted unit share">{sum > 0 && Number(l[amountKey]) > 0 ? `${Math.round((Number(l[amountKey]) / sum) * 100)}%` : ''}</span>}
          <button type="button" className="link" onClick={() => onChange(lines.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>✕</button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...lines, { [idKey]: '', [amountKey]: '' }])}>{addText}</button>
    </fieldset>
  )
}

const MakeCost = ({ cost }) => (!cost ? '…' : cost.unit_cost != null ? gbp(cost.unit_cost)
  : <span className="tag" title={cost.missing.join('\n')}>needs: {cost.missing[0] ?? 'a price'}{cost.missing.length > 1 && ` +${cost.missing.length - 1}`}</span>)
const Margin = ({ price, cost }) => (price == null || cost == null ? '—'
  : <span style={price < cost ? { color: 'var(--loss)' } : undefined}>{gbp(price - cost).replace('£-', '−£')}{price > 0 && <span className="muted"> {Math.round(((price - cost) / price) * 100)}%</span>}</span>)

/** Add a packaging item without leaving the page (prices can be changed later under Costs). Optional first price. */
function NewPackaging({ onCreated }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ name: '', unit: 'each', category: 'packaging', price_paid: '', pack_size: '' })
  const [err, setErr] = useState(null)
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = async () => {
    setErr(null)
    if ((f.price_paid === '') !== (f.pack_size === '')) return setErr('Enter both the price paid and the number in that pack, or leave both blank.')
    if (f.pack_size !== '' && !(Number(f.pack_size) > 0)) return setErr('The number in that pack must be more than 0.')
    try {
      const { id } = await api('/api/costs/items', { method: 'POST', body: { name: f.name, kind: 'consumable', unit: f.unit, category: f.category } })
      if (f.price_paid !== '') {
        await api('/api/costs/purchases', { method: 'POST', body: { item_id: id, purchased_on: new Date().toISOString().slice(0, 10), price_paid: f.price_paid, pack_size: f.pack_size } })
      }
      setOpen(false); setF({ name: '', unit: 'each', category: 'packaging', price_paid: '', pack_size: '' })
      onCreated(id)
    } catch (x) { setErr(x.message) }
  }
  if (!open) return <button type="button" className="link" onClick={() => setOpen(true)}>+ New packaging item</button>
  return (
    <div className="prod-newpack">
      <strong>New packaging item</strong>
      <div className="grow-form">
        <label>Name<input value={f.name} onChange={set('name')} maxLength={120} placeholder="e.g. 500 ml punnet" /></label>
        <label>Type
          <select value={f.category} onChange={set('category')}>{PACK_CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
        <label>Counted in<input value={f.unit} onChange={set('unit')} maxLength={20} size={8} /></label>
        <label>Price paid (£)<input type="number" min="0" step="0.01" value={f.price_paid} onChange={set('price_paid')} /></label>
        <label>Number in that pack<input type="number" min="0" step="any" value={f.pack_size} onChange={set('pack_size')} /></label>
      </div>
      <p className="muted">Price and pack size are optional; without them the cost shows as “—” until you add a purchase.</p>
      {err && <p role="alert" className="grow-err">❌ {err}</p>}
      <button type="button" onClick={save} disabled={!f.name.trim() || !f.unit.trim()}>Add item</button>{' '}
      <button type="button" className="link" onClick={() => setOpen(false)}>Cancel</button>
    </div>
  )
}

export default function Products() {
  // shared cache (data.jsx): on screen at once, refreshed quietly behind
  const productsR = useResource('/api/products')
  const itemsR = useResource(keys.costItems)
  const cropsR = useResource(keys.crops)
  const customersR = useResource(keys.customers)
  const customers = customersR.data?.items ?? NONE
  const products = productsR.data?.items
  const costsR = useResource(keys.productCosts)
  const costOf = useMemo(() => new Map((costsR.data?.items ?? NONE).map((c) => [c.product_id, c])), [costsR.data])
  const items = itemsR.data?.items ?? NONE
  const crops = cropsR.data?.crops ?? NONE
  const [error, setError] = useState(null)
  const [editing, setEditing] = useState(null)       // null = closed, 'new' or a product id
  const [form, setForm] = useState(blank())
  const [saving, setSaving] = useState(false)
  const [q, setQ] = useState('')

  // prices and contents feed the order form, the packing list and the costs, so refresh those too
  const loadProducts = async () => { await productsR.refresh(); invalidate('/api/products/', '/api/product-prices', '/api/packing', '/api/forecast') }
  const loadItems = itemsR.refresh

  const packaging = useMemo(
    () => items.filter((i) => i.category === 'packaging' || i.category === 'label').map((i) => ({ id: i.id, name: i.name, hint: i.unit })),
    [items])

  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return (products || []).filter((p) => !n || p.name.toLowerCase().includes(n))
  }, [products, q])

  const open = (p, copy = false) => {
    setError(null)
    setEditing(p && !copy ? p.id : 'new')
    window.scrollTo({ top: 0, behavior: 'smooth' })
    setForm(p ? {
      name: copy ? `${p.name} copy` : p.name, description: p.description ?? '', notes: p.notes ?? '', active: p.active,
      crops: p.crops.map((c) => ({ crop_id: String(c.crop_id), grams: String(c.grams) })),
      packaging: p.packaging.map((l) => ({ item_id: String(l.item_id), qty: String(l.qty) })),
      default_price: p.default_price == null ? '' : String(p.default_price),
      customer_prices: p.customer_prices.map((c) => ({ customer_id: String(c.customer_id), unit_price: String(c.unit_price) })),
    } : blank())
  }

  const save = async (e) => {
    e.preventDefault()
    setSaving(true); setError(null)
    const body = {
      name: form.name, description: form.description, notes: form.notes, active: form.active,
      crops: form.crops.filter((c) => c.crop_id !== '' || c.grams !== '').map((c) => ({ crop_id: c.crop_id, grams: c.grams })),
      packaging: form.packaging.map((l) => ({ item_id: l.item_id, qty: l.qty })),
      default_price: form.default_price,                              // blank = no default price
      customer_prices: form.customer_prices.map((c) => ({ customer_id: c.customer_id, unit_price: c.unit_price })),
    }
    try {
      await (editing === 'new' ? api('/api/products', { method: 'POST', body }) : api(`/api/products/${editing}`, { method: 'PATCH', body }))
      setEditing(null); await loadProducts()
    } catch (x) { setError(x.message) } finally { setSaving(false) }
  }

  const remove = async (p) => {
    if (!window.confirm(`Delete “${p.name}”? Its recipe and prices are removed. A product that has been ordered cannot be deleted: retire it instead.`)) return
    try { await api(`/api/products/${p.id}`, { method: 'DELETE' }); await loadProducts() } catch (x) { setError(x.message) }
  }

  const cropOptions = useMemo(() => growingCrops(crops, ...form.crops.map((c) => c.crop_id)).map((c) => ({ id: c.id, name: c.name })), [crops, form.crops])
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  return (
    <section className="grow products">
      {error && <p role="alert" className="grow-err">❌ {error}</p>}

      {editing === null && (
        <div className="prod-bar">
          <input type="search" placeholder="Search products…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button type="button" onClick={() => open(null)}>+ New product</button>
        </div>
      )}

      {editing !== null && (
        <form className="prod-form" onSubmit={save}>
          <h3>{editing === 'new' ? 'New product' : 'Edit product'}</h3>
          <div className="grow-form">
            <label className="wide">Name<input value={form.name} onChange={set('name')} required maxLength={120} placeholder="e.g. Salad box 100 g" /></label>
            <label className="wide">Description<input value={form.description} onChange={set('description')} maxLength={1000} /></label>
            <label>Active
              <select value={String(form.active)} onChange={(e) => setForm({ ...form, active: e.target.value === 'true' })}>
                <option value="true">Yes — currently sold</option><option value="false">No — retired</option>
              </select>
            </label>
          </div>
          <LineEditor title="Microgreens in one unit" share addText="+ Add another green" options={cropOptions} lines={form.crops} idKey="crop_id" amountKey="grams"
            amountLabel="grams" step="any" onChange={(crops) => setForm({ ...form, crops })} empty="No microgreens yet." />
          <p className="muted">Put as many greens in one box as you like, one per line. Total: {g(form.crops.reduce((a, c) => a + (Number(c.grams) || 0), 0))}</p>
          <AddCropHint />
          <LineEditor title="Packaging used per unit" options={packaging} lines={form.packaging} idKey="item_id" amountKey="qty"
            amountLabel="qty" step="any" onChange={(packaging) => setForm({ ...form, packaging })} empty="No packaging yet." />
          <NewPackaging onCreated={async (id) => { await loadItems(); setForm((f) => ({ ...f, packaging: [...f.packaging, { item_id: String(id), qty: '1' }] })) }} />
          <fieldset className="prod-lines">
            <legend>Selling price (per unit)</legend>
            <div className="prod-line">
              <label className="prod-price">Default price (£)
                <input type="number" min="0" step="0.01" value={form.default_price} onChange={set('default_price')} placeholder="e.g. 3.50" />
              </label>
              <span className="muted">What everyone pays, unless they have their own price below.</span>
            </div>
            <p className="muted prod-sub">Customers with their own price</p>
            {form.customer_prices.length === 0 && <p className="muted">None: every customer pays the default price.</p>}
            {form.customer_prices.map((c, i) => (
              <div className="prod-line" key={i}>
                <select required aria-label="Customer" value={c.customer_id} onChange={(e) => setForm({ ...form, customer_prices: form.customer_prices.map((x, j) => (j === i ? { ...x, customer_id: e.target.value } : x)) })}>
                  <option value="">Choose customer…</option>
                  {customers.map((cu) => <option key={cu.id} value={cu.id} disabled={form.customer_prices.some((x, j) => j !== i && String(x.customer_id) === String(cu.id))}>{cu.name}</option>)}
                </select>
                <input type="number" min="0" step="0.01" required aria-label={`Price for customer ${i + 1}`} placeholder="£" value={c.unit_price}
                  onChange={(e) => setForm({ ...form, customer_prices: form.customer_prices.map((x, j) => (j === i ? { ...x, unit_price: e.target.value } : x)) })} />
                <button type="button" className="link" onClick={() => setForm({ ...form, customer_prices: form.customer_prices.filter((_, j) => j !== i) })} aria-label={`Remove customer price ${i + 1}`}>✕</button>
              </div>
            ))}
            <button type="button" onClick={() => setForm({ ...form, customer_prices: [...form.customer_prices, { customer_id: '', unit_price: '' }] })}>+ Add a customer price</button>
            <p className="muted prod-sub">Changing a price only affects new orders: orders already placed keep the price they were charged.</p>
          </fieldset>
          <label className="prod-notes">Notes<textarea value={form.notes} onChange={set('notes')} maxLength={2000} /></label>
          <div>
            <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save product'}</button>{' '}
            <button type="button" className="link" onClick={() => { setEditing(null); setError(null) }}>Cancel</button>
          </div>
        </form>
      )}

      {productsR.error && <p role="alert" className="grow-err">{productsR.error}</p>}
      {!products && !error && !productsR.error && <p>Loading…</p>}
      {products && products.length === 0 && editing === null && <p>No products yet. Press “New product” to define your first box.</p>}
      {products && products.length > 0 && <p className="muted">“Costs to make” is today’s cost of the greens and packaging in one unit. Orders keep the cost they were logged with.</p>}
      {products && products.length > 0 && (
        <div className="grow-scroll">
          <table>
            <thead>
              <tr><th>Product</th><th>Microgreens (per unit)</th><th>Total</th><th>Packaging (per unit)</th><th>Costs to make</th><th>Price</th><th>Profit</th><th /></tr>
            </thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.id} className={p.active ? '' : 'faint'}>
                  <td>
                    <strong>{p.name}</strong>{!p.active && <span className="tag"> retired</span>}
                    {p.description && <div className="muted">{p.description}</div>}
                  </td>
                  <td>{p.crops.length ? p.crops.map((c) => <div key={c.id}>{c.crop_name} <span className="muted">{g(c.grams)}</span></div>) : <span className="muted">none</span>}
                    {p.allergens?.length > 0 && <div className="prod-allergen">Contains {p.allergens.join(', ')}</div>}</td>
                  <td className="nowrap">{p.crops.length ? g(p.total_g) : '—'}</td>
                  <td>{p.packaging.length ? p.packaging.map((l) => <div key={l.id}>{l.item_name} <span className="muted">× {l.qty} {l.unit}</span></div>) : <span className="muted">none</span>}</td>
                  <td className="nowrap">{p.active ? <MakeCost cost={costOf.get(p.id)} /> : '—'}</td>
                  <td>
                    {p.default_price == null ? <span className="muted">no price</span> : <b>{gbp(p.default_price)}</b>}
                    {p.customer_prices.map((c) => <div key={c.customer_id} className="muted">{c.customer_name} {gbp(c.unit_price)}</div>)}
                  </td>
                  <td className="nowrap"><Margin price={p.default_price} cost={costOf.get(p.id)?.unit_cost} /></td>
                  <td className="nowrap">
                    <button type="button" onClick={() => open(p)} disabled={editing !== null}>Edit</button>{' '}
                    <button type="button" onClick={() => open(p, true)} disabled={editing !== null} title="Start a new product from this one">Copy</button>{' '}
                    <button type="button" className="link" onClick={() => remove(p)} disabled={editing !== null}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
