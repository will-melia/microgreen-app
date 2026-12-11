import { useState } from 'react'
import { ProductArt, shortName } from './art/art.jsx'
import Icon from './art/icons.jsx'
import { CHANGES, invalidate, keys, useResource } from './data.jsx'
import { Btn, Err, Field, More, Seg, Sheet, Stepper, Switch, Tag, Tiles, Wait, toast, useSave } from './kit.jsx'
import { NONE, addDays, fmtDay, isoToday, money, plural, priceText, sum } from './lib.js'
import { saveOnce } from './once.js'

const leftOn = (d) => `${fmtDay(d.date)} · ${sum(d.lines, (l) => l.left)} ${d.planned ? 'planned' : 'left'}${d.open === 0 ? ' · counted' : d.open < d.lines.length ? ' · part counted' : ''}${d.imported ? ' · imported record' : ''}`

/**
 * One visit to a sale-or-return shop: count what was left last time, and say what you are leaving now. Type either what sold or what you
 * collected; the other follows. A blank stays "not counted" and is not billed. Open an earlier drop to correct it.
 */
export default function ShopVisit({ c, dropId, onClose }) {
  const res = useResource(`/api/shops/${c.id}`)
  if (!res.data) return <Sheet tone="deliver" title="Shop visit" sub={c.name} onClose={onClose}><Wait res={res} /></Sheet>
  return <Visit c={c} drops={res.data.drops} first={dropId} onClose={onClose} />
}

function Visit({ c, drops, first, onClose }) {
  const today = isoToday()
  const [on, setOn] = useState(today)
  // the last drop still waiting to be counted; an imported record is only counted when you pick it
  const usual = drops.find((d) => !d.imported && !d.planned && d.open > 0) ?? drops.find((d) => !d.imported && !d.planned)
  const [pick, setPick] = useState(first ?? usual?.id ?? '')
  const drop = drops.find((d) => d.id === Number(pick))
  const [counts, setCounts] = useState({})                       // line id -> { which: 'sold' | 'collected', value }
  const [lefts, setLefts] = useState({})
  const [prices, setPrices] = useState({})
  const [billImported, setBillImported] = useState(false)
  const [changeInvoiced, setChangeInvoiced] = useState(false)
  const [fresh, setFresh] = useState({})
  const [later, setLater] = useState(null)                       // null = left today; a date = to take then
  const products = useResource(keys.products).data?.items ?? NONE
  const [run, busy, err] = useSave()

  const choose = (v) => { setPick(v); setCounts({}); setLefts({}); setPrices({}); setBillImported(false); setChangeInvoiced(false) }
  const lines = (drop?.lines ?? []).map((l) => {
    const left = lefts[l.id] === undefined || lefts[l.id] === '' ? l.left : Number(lefts[l.id])
    const t = counts[l.id] ?? { which: 'sold', value: l.sold ?? '' }
    const typed = t.value === '' ? null : Number(t.value)
    const sold = typed == null ? null : t.which === 'sold' ? typed : left - typed
    const price = prices[l.id] ?? priceText(l.price ?? '')
    return { ...l, left, t, sold, collected: sold == null ? null : left - sold, price, bad: sold != null && (sold < 0 || sold > left) }
  })
  const billing = !!drop && (!!drop.bill || !drop.imported || billImported)
  const total = billing ? sum(lines, (l) => (l.sold > 0 ? l.sold * (Number(l.price) || 0) : 0)) : 0
  const open = lines.filter((l) => l.sold == null)
  const noPrice = billing && lines.find((l) => l.sold > 0 && l.price === '')
  const bad = lines.find((l) => l.bad)
  const invoiced = drop?.bill?.invoice_ref && Math.abs(total - drop.bill.total) > 0.004
  const dropping = Object.entries(fresh).filter(([, q]) => Number(q) > 0)
  const nFresh = sum(dropping, ([, q]) => Number(q))
  const again = () => setFresh(Object.fromEntries((drop?.lines ?? []).filter((l) => l.product_id && products.some((p) => p.id === l.product_id && p.active)).map((l) => [l.product_id, l.left])))

  const save = () => run(async () => {
    if (bad) throw new Error(`${shortName(bad.name)}: only ${bad.left} were left there.`)
    if (noPrice) throw new Error(`${shortName(noPrice.name)}: type the price the shop pays.`)
    const body = {
      date: on,
      ...(drop ? { drop_id: drop.id, bill: billing, change_invoiced: changeInvoiced,
        counts: lines.map((l) => ({ line_id: l.id, ...(l.left !== drop.lines.find((x) => x.id === l.id).left ? { left: l.left } : {}),
          [l.t.which]: l.t.value === '' ? null : Number(l.t.value), ...(prices[l.id] !== undefined && prices[l.id] !== '' ? { price: Number(prices[l.id]) } : {}) })) } : {}),
      ...(dropping.length ? { fresh: { date: later ?? on, left: !later, lines: dropping.map(([pid, q]) => ({ product_id: Number(pid), qty: Number(q) })) } } : {}),
    }
    try {
      const r = await saveOnce(`/api/shops/${c.id}/visit`, body)
      toast([r.repeated && 'Already saved', r.bill ? `billed ${money(r.bill.total)}` : drop && 'nothing billed', nFresh > 0 && (later ? `${nFresh} to take ${fmtDay(later)}` : `${nFresh} left`), r.open > 0 && `${plural(r.open, 'size')} not counted yet`]
        .filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase()))
      onClose()
    } finally { invalidate(...CHANGES.orders) }
  })

  return (
    <Sheet tone="deliver" title="Shop visit" sub={c.name} onClose={onClose}
      foot={<><span className="total"><small>To bill</small><b>{money(total)}</b></span>
        <Btn kind="tone" icon="check" busy={busy} disabled={(!drop && !dropping.length) || (invoiced && !changeInvoiced)} onClick={save}>Save visit</Btn></>}>
      <div className="group">
        <h3><Icon name="history" />Left last time</h3>
        {drops.length ? <Field label="Drop to count">
          <select value={pick} onChange={(e) => choose(e.target.value)}>
            <option value="">None, only leaving stock</option>
            {drops.map((d) => <option key={d.id} value={d.id}>{leftOn(d)}</option>)}
          </select></Field> : <p className="muted">Nothing written down as left here yet. Add what you are leaving below, and count it next time.</p>}
        {drop && <ul className="rows panel visit">
          {lines.map((l) => (
            <li key={l.id}>
              <span className="visit-name"><b>{shortName(l.name)}</b><small>{l.left} left</small>{l.sold == null && <Tag tone="warn">Not counted</Tag>}{l.bad && <Tag tone="bad">Too many</Tag>}</span>
              {['sold', 'collected'].map((k) => (
                <label key={k} className="visit-n"><small>{k === 'sold' ? 'Sold' : 'Collected'}</small>
                  <input type="number" inputMode="numeric" min="0" max={l.left} placeholder="?" aria-label={`${l.name} ${k}`} className={l.t.which === k ? '' : 'worked'}
                    value={l.t.which === k ? l.t.value : l[k] ?? ''} onFocus={(e) => e.target.select()}
                    onChange={(e) => setCounts({ ...counts, [l.id]: { which: k, value: e.target.value === '' ? '' : String(Math.max(0, Math.round(Number(e.target.value)))) } })} /></label>
              ))}
              {billing && <label className="visit-n"><small>Each</small><input type="number" inputMode="decimal" step="any" min="0" placeholder="Price" aria-label={`Price the shop pays for ${l.name}`} value={l.price} onChange={(e) => setPrices({ ...prices, [l.id]: e.target.value })} /></label>}
            </li>
          ))}
        </ul>}
        {drop?.imported && !drop.bill && <>
          <p className="say warn"><Icon name="note" /><span>An imported stock record. What it says is not changed, and it may already be on one of your invoices.</span></p>
          <Switch on={billImported} onChange={setBillImported}>Bill what sold from it (only if it has not been billed)</Switch>
        </>}
        {drop && <p className="visit-sum">
          {billing ? <><b>Billable: {money(total)}</b>{lines.some((l) => l.sold > 0) ? ` for ${lines.filter((l) => l.sold > 0).map((l) => `${l.sold} ${shortName(l.name)}`).join(', ')}` : open.length === lines.length ? ', nothing counted yet' : ', nothing sold'}</> : <b>Not billed from here</b>}
          {open.length > 0 && open.length < lines.length && <span> · {open.map((l) => shortName(l.name)).join(', ')} still open</span>}
        </p>}
        {billing && lines.some((l) => !l.own_price && l.price !== '') && <p className="muted">No price is saved for this shop, so your normal price is shown. Check it.</p>}
        {drop?.bill && <p className="say"><Icon name="invoice" />Already billed {money(drop.bill.total)}{drop.bill.invoice_ref ? ` on ${drop.bill.invoice_ref}` : ''}{drop.bill.paid > 0 ? `, ${money(drop.bill.paid)} paid` : ''}. Saving corrects that bill, it does not add another.</p>}
        {invoiced && <Switch on={changeInvoiced} onChange={setChangeInvoiced}>{`Change the invoiced bill to ${money(total)} (send them the new invoice)`}</Switch>}
        {drop && <More label="The number left was wrong">
          {drop.imported ? <p className="muted">Imported figures are kept as they are.</p> : <ul className="rows">{drop.lines.map((l) => <li key={l.id}><span className="grow">{shortName(l.name)}</span><Stepper small min={1} value={lefts[l.id] ?? l.left} label={`${l.name} left last time`} suffix="left" onChange={(v) => setLefts({ ...lefts, [l.id]: v })} /></li>)}</ul>}
        </More>}
      </div>

      <div className="group">
        <h3><Icon name="box" />Fresh drop{nFresh > 0 && <span className="muted">{nFresh}</span>}{drop && <button type="button" className="textlink" onClick={again}>Same as last time</button>}</h3>
        <Tiles value={fresh} onChange={setFresh} items={products.filter((p) => p.active).map((p) => ({ id: p.id, name: shortName(p.name), full: p.name, art: <ProductArt crops={p.crops} size={54} />, sub: '' }))} />
        {nFresh > 0 && <>
          <Seg label="When" value={later ? 'later' : 'now'} onChange={(v) => setLater(v === 'now' ? null : addDays(today, 7))} options={[['now', 'Left on this visit'], ['later', 'Take later']]} />
          {later && <Field label="Take it on"><input type="date" value={later} min={today} onChange={(e) => e.target.value && setLater(e.target.value)} /></Field>}
        </>}
      </div>

      <More label="Visited on another day"><Field label="Visit date"><input type="date" value={on} max={today} onChange={(e) => e.target.value && setOn(e.target.value)} /></Field></More>
      <p className="muted">Saved in this app only. Your shop spreadsheet is not changed.</p>
      <Err msg={err} />
    </Sheet>
  )
}
