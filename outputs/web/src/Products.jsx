import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { itemIcon } from './Adding.jsx'
import Icon from './art/icons.jsx'
import { CropArt, ProductArt, shortName } from './art/art.jsx'
import { CHANGES, keys, useResource, write } from './data.jsx'
import { Btn, Empty, Err, Field, Form, Head, More, Sheet, Switch, Tag, Wait, ask, toast, tryTo, useSave } from './kit.jsx'
import { priceOf } from './OrderForm.jsx'
import { NONE, grams, money, moneySign, num, numOrNull, pct, plural, sum, priceText } from './lib.js'

// What you sell. Each card shows what is in the punnet, what you charge and what is left after it is made. The first list is what anybody can
// order; things made for one customer, taken off the list, or archived are folded away below it.
export default function Products() {
  const res = useResource(keys.products)
  const costs = useResource(keys.productCosts).data?.items ?? NONE
  const products = res.data?.items ?? NONE
  const [params, setParams] = useSearchParams()
  const [form, setForm] = useState(null)                     // a product, or a blank / copied one
  const open = form ?? products.find((p) => String(p.id) === params.get('id')) ?? null
  const close = () => { setForm(null); setParams({}, { replace: true }) }
  const live = products.filter((p) => p.active), old = products.filter((p) => !p.active)
  const main = live.filter((p) => !p.shelved && !p.only_for), theirs = live.filter((p) => !p.shelved && p.only_for), aside = live.filter((p) => p.shelved)
  const needs = (list) => list.some((p) => p.unpriced?.length)                   // something folded away that needs a price stays in view
  const card = (p) => {
    const c = costs.find((x) => x.product_id === p.id), profit = !p.only_for && p.default_price != null && c?.unit_cost != null ? p.default_price - c.unit_cost : null
    const own = (p.customer_prices ?? NONE).map((x) => x.unit_price), lo = Math.min(...own), hi = Math.max(...own)
    const forOne = p.only_for ? priceOf(p, p.only_for) : null
    // most things are sold at each customer's own price, so a missing normal price is a fact to show, not a warning
    const price = p.only_for ? (forOne != null ? money(forOne) : <Tag>No price for them</Tag>)
      : p.default_price != null ? money(p.default_price) : own.length ? (lo === hi ? money(lo) : `${money(lo)} to ${money(hi)}`) : p.active ? <Tag>No default price</Tag> : null
    const note = !p.active ? (p.used?.orders ? `Kept: on ${plural(p.used.orders, 'order')}` : 'Not on any order')
      : p.only_for ? `Only for ${p.only_for_name}`
      : p.default_price == null && own.length ? `${plural(own.length, 'customer price')}, no default` : null
    return (
      <button key={p.id} type="button" className={`card prod${p.active ? '' : ' off'}`} onClick={() => setForm(p)}>
        <ProductArt crops={p.crops} size={112} />
        <b>{p.name}</b>
        <small>{p.crops.length ? `${grams(p.total_g)} · ${p.crops.map((x) => shortName(x.crop_name)).join(', ')}` : <span className="bad-text">Nothing in it yet</span>}</small>
        {p.active && p.unpriced?.length > 0 && <Tag tone="warn" icon="tag">No price for {p.unpriced.join(', ')}</Tag>}
        <span className="prod-n"><span className="price">{price}</span>
          {note ? <small>{note}</small> : profit != null ? <small className={profit < 0 ? 'bad-text' : ''}>{money(profit)} profit</small>
            : p.active && c?.missing.length ? <small title={c.missing.join('; ')}>cost not known</small> : null}</span>
      </button>
    )
  }
  const grid = (list) => <div className="grid" style={{ '--w': '196px' }}>{list.map(card)}</div>
  return (
    <>
      <Head title="Products"><Btn icon="plus" kind="primary" onClick={() => setForm({})}>New product</Btn></Head>
      <Wait res={res} />
      {res.data && !products.length && <Empty art={<ProductArt size={110} />} title="Nothing to sell yet" action={<Btn icon="plus" kind="primary" onClick={() => setForm({})}>New product</Btn>}>A product is one thing a customer buys: a punnet, a bag, a salad box.</Empty>}
      {grid(main)}
      {theirs.length > 0 && <More label={`Made for one customer (${theirs.length})`} open={needs(theirs)}>{grid(theirs)}</More>}
      {aside.length > 0 && <More label={`Off the main list (${aside.length})`} open={needs(aside)}>{grid(aside)}</More>}
      {old.length > 0 && <More label={`Archived (${old.length})`}>{grid(old)}</More>}
      {open && <ProductForm key={open.id ?? 'new'} p={open} cost={costs.find((c) => c.product_id === open.id)} onClose={close} onCopy={(c) => setForm(c)} />}
    </>
  )
}

/** Tap a picture to put it in, then say how many grams (or how many, for packaging). */
export function Pick({ items, value, onChange, suffix, start }) {
  const set = (id, v) => { const next = { ...value }; if (v === undefined) delete next[id]; else next[id] = v; onChange(next) }
  return (
    <ul className="tiles pick">{items.map((it) => {
      const on = value[it.id] !== undefined
      return (
        <li key={it.id} className={`tile${on ? ' on' : ''}`}>
          <button type="button" className="tile-hit" aria-pressed={on} title={it.full ?? it.name} onClick={() => set(it.id, on ? undefined : it.start ?? start)}>{it.art}<b>{it.name}</b>{it.sub && <small>{it.sub}</small>}</button>
          {on && <span className="with-suffix"><input type="number" inputMode="decimal" step="any" min="0" aria-label={`${it.name}, ${suffix}`} value={value[it.id]} onChange={(e) => set(it.id, e.target.value)} onFocus={(e) => e.target.select()} /><i>{suffix}</i></span>}
        </li>
      )
    })}</ul>
  )
}

function ProductForm({ p, cost, onClose, onCopy }) {
  const crops = useResource(keys.crops).data?.crops ?? NONE
  const items = useResource(keys.costItems).data?.items ?? NONE
  const customers = useResource(keys.customers).data?.items ?? NONE
  const products = useResource(keys.products).data?.items ?? NONE
  const [f, setF] = useState({
    name: p.name ?? '', price: priceText(p.default_price), description: p.description ?? '', notes: p.notes ?? '',
    crops: Object.fromEntries((p.crops ?? NONE).map((c) => [c.crop_id, c.grams])), packaging: Object.fromEntries((p.packaging ?? NONE).map((k) => [k.item_id, k.qty])),
    own: Object.fromEntries((p.customer_prices ?? NONE).map((c) => [c.customer_id, c.unit_price])), only: p.only_for ?? '',
  })
  const [every, setEvery] = useState(false)
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const offered = crops.filter((c) => c.growing || f.crops[c.id] !== undefined).sort((a, b) => (f.crops[b.id] !== undefined) - (f.crops[a.id] !== undefined) || a.name.localeCompare(b.name))
  const packs = items.filter((i) => i.kind === 'consumable' && (['packaging', 'label'].includes(i.category) || f.packaging[i.id] !== undefined) && (!i.archived || f.packaging[i.id] !== undefined))
  const picked = Object.keys(f.crops).map(Number)
  const g = sum(Object.values(f.crops), (v) => v)
  const usual = sum(products, (x) => x.total_g) / (products.filter((x) => x.total_g > 0).length || 1) || 50
  const name = f.name.trim() || (picked.length === 1 ? shortName(crops.find((c) => c.id === picked[0])?.name) : '')
  const profit = f.price !== '' && cost?.unit_cost != null ? Number(f.price) - cost.unit_cost : null
  const save = () => run(async () => {
    const body = { name, default_price: numOrNull(f.price), description: f.description || null, notes: f.notes || null,
      ...(String(f.only) !== String(p.only_for ?? '') || (!p.id && f.only) ? { only_for: f.only === '' ? null : Number(f.only) } : {}),
      crops: Object.entries(f.crops).filter(([, v]) => Number(v) > 0).map(([id, v]) => ({ crop_id: Number(id), grams: Number(v) })),
      packaging: Object.entries(f.packaging).filter(([, v]) => Number(v) > 0).map(([id, v]) => ({ item_id: Number(id), qty: Number(v) })),
      customer_prices: Object.entries(f.own).filter(([, v]) => v !== '').map(([id, v]) => ({ customer_id: Number(id), unit_price: Number(v) })) }
    await write(p.id ? `/api/products/${p.id}` : '/api/products', { method: p.id ? 'PATCH' : 'POST', body }, CHANGES.products)
    toast(p.id ? 'Saved' : `${name} added`); onClose()
  })
  const change = (body, said) => tryTo(async () => { await write(`/api/products/${p.id}`, { method: 'PATCH', body }, CHANGES.products); onClose() }, said)
  const used = p.used ?? null
  const kept = used && (used.orders > 0 || used.standing > 0)                    // old orders keep naming it, so it cannot be deleted
  const remove = async () => {
    if (!(await ask({ title: `Delete ${p.name}?`, text: 'Nothing refers to it, so it is gone for good.', yes: 'Delete', danger: true }))) return
    if (await tryTo(() => write(`/api/products/${p.id}`, { method: 'DELETE' }, CHANGES.products), 'Deleted')) onClose()
  }
  const own = customers.filter((c) => f.own[c.id] !== undefined || (every && (c.stage ?? 'customer') === 'customer'))
  return (
    <Sheet wide tone="sow" title={p.id ? p.name : 'New product'} art={<ProductArt crops={picked.map((id) => ({ crop_id: id }))} size={58} />} sub={g > 0 ? grams(g) : 'Tap what goes in it'} onClose={onClose}
      foot={<>{f.price !== '' && <span className="total"><small>{profit != null ? `${money(profit)} profit${Number(f.price) > 0 ? `, ${pct(profit / f.price)}` : ''}` : 'Price'}</small><b>{money(f.price)}</b></span>}<Btn kind="primary" icon="check" busy={busy} disabled={!name} onClick={save}>{p.id ? 'Save' : 'Add product'}</Btn></>}>
      <Form onSave={save}>
        <div className="two"><Field label="Name"><input type="text" value={f.name} placeholder={name || 'e.g. Pea shoots 50 g'} onChange={set('name')} maxLength={120} /></Field>
          <Field label={`Normal price (${moneySign()})`} hint={Object.keys(f.own).length ? 'Optional: your customers each have their own price below.' : 'Optional if each customer has their own price (see below).'}><input type="number" inputMode="decimal" step="any" min="0" value={f.price} onChange={set('price')} /></Field></div>
        <Field label="Who can order it"><select value={f.only} onChange={set('only')}><option value="">Anyone</option>{customers.filter((c) => String(c.id) === String(f.only) || (c.stage ?? 'customer') === 'customer').map((c) => <option key={c.id} value={c.id}>Only {c.name}</option>)}</select></Field>
        <div className="group"><h3><Icon name="crops" />What is in one</h3>
          <Pick items={offered.map((c) => ({ id: c.id, name: shortName(c.name), full: c.name, art: <CropArt crop={c} size={52} /> }))} value={f.crops} onChange={set('crops')} suffix="g" start={Math.round(usual)} />
          {!offered.length && <p className="muted">Pick the crops you grow first, under Crops.</p>}</div>
        <div className="group"><h3><Icon name="box" />Packed in</h3>
          {packs.length ? <Pick items={packs.map((i) => ({ id: i.id, name: i.name, art: <Icon name={itemIcon(i.category)} size={34} />, sub: i.unit_cost == null ? 'no price' : money(i.unit_cost, i.unit_cost < 0.1 ? 3 : 2) }))} value={f.packaging} onChange={set('packaging')} suffix="×" start={1} /> : <p className="muted">Add punnets or bags with the Add button, Bought something. Then they count in what it costs to make.</p>}</div>
        {p.id && cost && <p className="muted">{cost.unit_cost != null ? `Costs ${money(cost.unit_cost)} to make: the greens, the packaging and a share of running costs.` : `Cost not known yet: ${cost.missing.join('; ')}.`}</p>}
        <More label={`Different prices for some customers${Object.keys(f.own).length ? ` (${Object.keys(f.own).length})` : ''}`} open={Object.keys(f.own).length > 0}>
          {own.length > 0 && <div className="three">{own.map((c) => <Field key={c.id} label={c.name}><input type="number" inputMode="decimal" step="any" min="0" placeholder={f.price === '' ? 'Price' : num(f.price, 2)} value={f.own[c.id] ?? ''} onChange={(e) => set('own')({ ...f.own, [c.id]: e.target.value })} /></Field>)}</div>}
          {!every && <button type="button" className="textlink" onClick={() => setEvery(true)}>Someone else pays a different price</button>}
        </More>
        <More label="Description, notes"><Field label="Description"><textarea value={f.description} onChange={set('description')} /></Field><Field label="Notes"><textarea value={f.notes} onChange={set('notes')} /></Field></More>
        {p.allergens?.length > 0 && <p className="say"><Icon name="alert" />Contains {p.allergens.join(', ')}. Printed on the delivery note.</p>}
        <Err msg={err} />
        {p.id && kept && <p className="muted">Kept because it is on {[used.orders && plural(used.orders, 'order'), used.standing && plural(used.standing, 'standing order line')].filter(Boolean).join(' and ')}{used.coming ? ` (${used.coming} still to come)` : ''}. Archive it to stop selling it: old orders still show it, and it can be restored.</p>}
        {p.id && p.active && !p.only_for && <Switch on={!p.shelved} onChange={(on) => change({ shelved: !on }, on ? `${p.name} is on the main list` : `${p.name} is off the main list`)}>On the main list</Switch>}
        {p.id && <div className="row wrap">{p.active ? <Btn icon="box" onClick={() => change({ active: false }, `${p.name} is archived`)}>Archive</Btn> : <Btn icon="undo" onClick={() => change({ active: true }, `${p.name} is back on sale`)}>Restore</Btn>}<span className="grow" /><Btn icon="copy" onClick={() => onCopy({ ...p, id: undefined, name: `${p.name} copy`, customer_prices: [], only_for: null, shelved: null, used: null })}>Copy</Btn>{!kept && <Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn>}</div>}
        <button type="submit" hidden />
      </Form>
    </Sheet>
  )
}
