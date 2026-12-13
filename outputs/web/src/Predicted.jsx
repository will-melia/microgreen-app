// Orders the forecast expects but nobody has placed. Always violet, dashed and labelled, so they are never taken for real ones:
// they are not packed, invoiced or counted in any money.
import { useEffect, useState } from 'react'
import { ProductArt, shortName } from './art/art.jsx'
import { CHANGES, forecastKeys, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Err, Field, Form, Sheet, Tag, ask, toast, useSave } from './kit.jsx'
import { useSoldProducts } from './actions.jsx'
import Icon from './art/icons.jsx'
import { NONE, fmtDay, fmtShort, groupBy, isoToday, money, num, plural, sum } from './lib.js'
import './Orders.css'

const keyOf = (c) => `${c.customer_id}|${c.delivery_date}`

export const setPrediction = (p, qty) => write('/api/planting-forecast/prediction', {
  method: 'PUT', body: { customer_id: p.customer_id, product_id: p.product_id, delivery_date: p.delivery_date, qty },
}, forecastKeys)

/** Start once. The signed-in app follows progress across page changes. */
export async function updateForecast(manual) {
  await write('/api/planting-forecast/refresh', { body: { manual, background: true } })
  await invalidate(...forecastKeys)
}

/** One entry per customer and delivery day. */
export const cardsOf = (rows) => [...groupBy(rows, keyOf).entries()].map(([key, lines]) => ({
  key, lines, customer_id: lines[0].customer_id, name: lines[0].customer_name, delivery_date: lines[0].delivery_date,
}))

/** Yes, they are having it: save it as a real order, which takes the prediction's place. */
function useConfirm() {
  const customers = useResource(keys.customers).data?.customers ?? NONE
  const [run, busy, error] = useSave()
  const confirm = (card, then) => run(async () => {
    const charge = Number(customers.find((c) => c.id === card.customer_id)?.delivery_charge ?? 0)
    const r = await write('/api/orders', { body: { from_prediction: true, customer_id: card.customer_id, delivery_date: card.delivery_date, delivery_charge: charge,
      lines: card.lines.map((l) => ({ product_id: l.product_id, qty_ordered: l.qty })) } }, CHANGES.orders)
    toast(`${card.name}: order for ${fmtShort(card.delivery_date)} saved`, { undo: async () => { await write(`/api/orders/${r.id}`, { method: 'DELETE' }); invalidate(...CHANGES.orders) } })
    then?.()
  })
  return [confirm, busy, error]
}


/** The expected orders, one per customer and day. Opening a page that shows them brings the forecast up to date, as To sow does. */
export function usePredicted() {
  const data = useResource(keys.plantingForecast).data
  const enabled = data?.settings.enabled
  useEffect(() => {
    if (enabled) updateForecast(false).catch(() => {})       // the last forecast stays on screen if a new one cannot be made
  }, [enabled])
  const rows = enabled ? data.forecast.rows : NONE
  return { cards: cardsOf(rows), forecast: data?.forecast }
}

export function WeekOutlook({ forecast, monday }) {
  const outlook = forecast?.outlook
  const week = outlook?.weeks.find((w) => w.week === monday)
  if (!week || forecast.updating) return null
  const { baseline } = outlook
  const review = ['below range', 'above range'].includes(week.check)
  const parts = [money(week.projected) + ' projected']
  if (week.from !== monday || week.to !== week.through) parts.push(fmtShort(week.from) + ' to ' + fmtShort(week.to))
  if (week.predicted) parts.push(money(week.predicted) + ' from predictions')
  if (week.draft) parts.push(money(week.draft) + ' from drafts')
  if (week.unpriced) parts.push('Missing prices excluded')
  if (week.stock_drops) parts.push('Unbilled stock excluded')
  if (week.check === 'partial') parts.push('Partial forecast')
  else if (baseline.recorded_weeks) {
    parts.push(money(baseline.average) + ' weekly average (' + baseline.recorded_weeks + ' of 6 weeks recorded)')
    if (review) parts.push('Outside ' + money(baseline.low) + '–' + money(baseline.high))
  } else parts.push('No recent sales to compare')
  if (week.regulars_to_review?.length) parts.push('No delivery listed for ' + week.regulars_to_review.join(', '))
  return <p className="predicted-key">{(review || week.regulars_to_review?.length > 0) && <Tag tone="warn">Check week</Tag>}<span>{parts.join(' · ')}</span></p>
}

/** How sure the forecast is of the whole delivery: the least sure of its lines. Ones you typed have no figure. */
const sureness = (card) => {
  const all = card.lines.filter((l) => l.confidence != null).map((l) => l.confidence)
  return all.length ? `${Math.round(Math.min(...all) * 100)}% sure` : 'Added by you'
}
const units = (card) => sum(card.lines, (l) => l.qty)

export function PredictedCard({ card, onOpen }) {
  const product = useSoldProducts()
  const [confirm, busy, error] = useConfirm()
  return (
    <div className="ocard predicted">
      <button type="button" className="predicted-open" onClick={onOpen}>
        <b>{card.name}</b>
        <span className="olines">{card.lines.map((l) => <span key={l.product_id} title={l.product_name}><ProductArt crops={product(l.product_id)?.crops ?? []} size={30} /><i>{num(l.qty)}</i></span>)}</span>
        <span className="ofoot"><Tag tone="predict">Predicted</Tag><span className="predicted-sure">{sureness(card)}</span></span>
      </button>
      <Btn className="small" icon="check" busy={busy} onClick={() => confirm(card)}>Confirm</Btn>
      <Err msg={error} />
    </div>
  )
}

export function PredictedRow({ card, onOpen }) {
  const [confirm, busy, error] = useConfirm()
  return (
    <li className="predicted-row"><button type="button" className="rowhit" onClick={onOpen}>
      <span className="odate"><b>{Number(card.delivery_date.slice(8))}</b>{fmtDay(card.delivery_date).split(' ').at(-1)}</span>
      <span className="grow"><b>{card.name}</b><small>{card.lines.map((l) => `${l.qty} × ${shortName(l.product_name)}`).join(', ')}</small></span>
      <Tag tone="predict">Predicted</Tag>
    </button>
      <Btn className="small" icon="check" busy={busy} onClick={() => confirm(card)}>Confirm</Btn>
      <Err msg={error} />
    </li>
  )
}

export const PredictedKey = ({ cards }) => (
  <p className="predicted-key"><Tag tone="predict">Predicted</Tag>{plural(cards.length, 'delivery', 'deliveries')} expected ({predictedUnits(cards)} units), not ordered yet.</p>
)

export function PredictedSheet({ card, forecast, onClose }) {
  const product = useSoldProducts()
  const [editing, setEditing] = useState(null)
  const [run, busy, error] = useSave()
  const [confirm, confirming, confirmError] = useConfirm()
  const drop = (line) => run(async () => {
    if (!await ask('Remove this expectation?', 'The forecast will remember this choice for the delivery.')) return
    await setPrediction(line, 0)
    toast('Expectation removed')
    if (card.lines.length === 1) onClose()
  })
  return (
    <Sheet tone="predict" title={card.name} sub={<span className="row wrap" style={{ gap: 6 }}>{fmtDay(card.delivery_date)}<Tag tone="predict">Predicted</Tag></span>} onClose={onClose}>
      <p className="say predicted-say"><Icon name="note" /><span><b>Not a real order.</b> The forecast expects it from their past orders. It is not packed, invoiced or counted as money.</span></p>
      <Btn icon="check" kind="primary" busy={confirming} onClick={() => confirm(card, onClose)}>Confirm: make it a real order</Btn>
      <Err msg={confirmError} />
      <ul className="rows oline-list">{card.lines.map((l) => (
        <li key={l.product_id} style={{ flexWrap: 'wrap' }}>
          <ProductArt crops={product(l.product_id)?.crops ?? []} size={48} />
          <span className="grow"><b>{shortName(l.product_name)}</b><small>{l.reason}{l.confidence != null && ` · ${Math.round(l.confidence * 100)}% sure`}</small></span>
          <span className="mono">{l.qty}</span>
          <span className="row predicted-do"><Btn className="small" onClick={() => setEditing(l)}>Change amount</Btn><Btn className="small" busy={busy} onClick={() => drop(l)}>Won’t happen</Btn></span>
        </li>
      ))}</ul>
      <Err msg={error} />
      {editing && <PredictionForm prediction={editing} customers={forecast.customers} products={forecast.products} through={forecast.through} onClose={() => setEditing(null)} onSave={setPrediction} />}
    </Sheet>
  )
}

export const predictedUnits = (cards) => sum(cards, units)

export function PredictionForm({ prediction, customers, products, through, onClose, onSave }) {
  const [record, set] = useState({ customer_id: '', product_id: '', delivery_date: isoToday(), qty: 1, ...prediction })
  const [run, busy, error] = useSave()
  const matching = products.filter((p) => p.only_for == null || p.only_for === Number(record.customer_id))
  const edit = Boolean(prediction.customer_id)
  const update = (key) => (e) => set((old) => ({ ...old, [key]: e.target.value, ...(key === 'customer_id' ? { product_id: '' } : {}) }))
  const save = () => run(async () => {
    await onSave(record, record.qty)
    toast('Expectation saved')
    onClose()
  })
  return <Sheet title={edit ? 'Change expected amount' : 'Add one I expect'} onClose={onClose}>
    <Form onSave={save}>
      {edit ? <p>{prediction.customer_name} · {prediction.product_name} · {fmtDay(prediction.delivery_date)}</p> : <>
        <Field label="Customer"><select required value={record.customer_id} onChange={update('customer_id')}><option value="">Choose</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Product"><select required value={record.product_id} onChange={update('product_id')}><option value="">Choose</option>{matching.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Delivery day"><input required type="date" min={isoToday()} max={through} value={record.delivery_date} onChange={update('delivery_date')} /></Field>
      </>}
      <Field label="Quantity"><input required type="number" min="1" max="100000" step="1" value={record.qty} onChange={update('qty')} /></Field>
      <Err msg={error} /><Btn type="submit" icon="check" kind="primary" busy={busy}>Save expectation</Btn>
    </Form>
  </Sheet>
}

