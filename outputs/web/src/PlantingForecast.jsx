import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CropArt, shortName } from './art/art.jsx'
import { invalidate, write } from './data.jsx'
import { Btn, Err, Field, Form, More, Panel, Sheet, Wait, ask, toast, useSave } from './kit.jsx'
import { fmtDay, grams, groupBy, isoToday, plural, sum } from './lib.js'
import { WeekTag } from './WeekTag.jsx'
import { monday, tagger } from './tags.js'
import './PlantingForecast.css'

const keyOf = (p) => [p.customer_id, p.product_id, p.delivery_date].join('|')
const weekTitle = (day) => 'Week of ' + fmtDay(day)
const refreshKeys = ['/api/planting-forecast', '/api/forecast']

function ForecastStatus({ data, busy }) {
  const forecast = data.forecast
  const time = forecast.last_updated && new Date(forecast.last_updated).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
  const status = forecast.state === 'unavailable'
    ? 'The assistant forecast is unavailable. To sow is using orders and standing orders.'
    : busy ? 'Updating predictions…'
    : forecast.state === 'pending' ? 'Waiting for the first forecast.'
    : null
  return <p className="muted" role="status">{status}{time && <>{status && ' '}Last updated {time}.</>}</p>
}

function ExpectedOrders({ data }) {
  const { rows, customers, products, through, state } = data.forecast
  const [editing, setEditing] = useState(null)
  const [run, busy, error] = useSave()
  const setQuantity = (p, qty) => write('/api/planting-forecast/prediction', {
    method: 'PUT', body: { customer_id: p.customer_id, product_id: p.product_id, delivery_date: p.delivery_date, qty },
  }, refreshKeys)
  const reject = (p) => run(async () => {
    if (!await ask('Remove this expectation?', 'The forecast will remember this choice for the delivery.')) return
    await setQuantity(p, 0)
    toast('Expectation removed')
  })
  return <Panel title="Orders we expect" icon="orders" aside={<Btn className="small" icon="plus" onClick={() => setEditing({})}>Add one I expect</Btn>}>
    {rows.length ? [...groupBy(rows, (p) => p.delivery_date)].map(([day, predictions]) => <section className="prediction-day" key={day}>
      <h3>{fmtDay(day)}</h3>
      <ul className="rows tight">{predictions.map((p) => <li key={keyOf(p)} className="prediction-line">
        <span className="grow"><b>{p.customer_name} · {p.qty} × {p.product_name}</b><small>{whyExpected(p)}</small></span>
        <span className="row forecast-actions">
          <Btn className="small" onClick={() => setEditing(p)}>Change amount</Btn>
          <Btn className="small" busy={busy} onClick={() => reject(p)}>Won’t happen</Btn>
        </span>
      </li>)}</ul>
    </section>) : <p className="muted">{state === 'unavailable' ? 'Predictions will return when the assistant is available.' : 'No extra orders are expected in this forecast window.'}</p>}
    <Err msg={error} />
    {editing && <PredictionForm prediction={editing} customers={customers} products={products} through={through}
      onClose={() => setEditing(null)} onSave={setQuantity} />}
  </Panel>
}

function PredictionForm({ prediction, customers, products, through, onClose, onSave }) {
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

function whyExpected(p) {
  return p.manual ? p.reason : p.reason + ' · ' + Math.round(p.confidence * 100) + '% confidence'
}

export function ForecastWhy({ row, customers, onClose }) {
  const names = new Map(customers.map((c) => [c.id, c.name]))
  const groups = [...groupBy(row.deliveries, (d) => d.prediction ? keyOf(d.prediction) : [d.date, d.customer_id, d.order_id].join('|'))]
  const confirmed = groups.filter(([, list]) => !list[0].prediction)
  const expected = groups.filter(([, list]) => list[0].prediction)
  const count = (field) => sum(row.parts, (part) => part[field] ?? 0)
  return <Sheet title={'Why sow ' + shortName(row.crop_name) + '?'} sub={fmtDay(row.day)} onClose={onClose}>
    <p>{count('confirmed_to_sow')} confirmed · {count('expected_to_sow')} expected · {count('spare_to_sow')} spare</p>
    {count('already_sown') > 0 && <p className="muted">{plural(count('already_sown'), 'tray')} already sown.</p>}
    {!!confirmed.length && <section><h3>Confirmed deliveries</h3><ul className="rows tight">{confirmed.map(([key, list]) => {
      const d = list[0]
      return <li key={key}><span className="grow"><b>{names.get(d.customer_id) ?? 'Delivery'} · {fmtDay(d.date)}</b><small>{d.order_id ? 'Order ' + d.order_id : 'Standing order'}</small></span>{grams(sum(list, (l) => l.grams))}</li>
    })}</ul></section>}
    {!!expected.length && <section><h3>Expected orders</h3><ul className="rows tight">{expected.map(([key, list]) => {
      const d = list[0], p = d.prediction
      return <li key={key}><span className="grow"><b>{p.customer_name} · {fmtDay(d.date)}</b><small>{p.qty} × {p.product_name} · {whyExpected(p)}</small>
        {!!p.order_ids?.length && <small>Past orders {p.order_ids.join(', ')}</small>}</span>{grams(sum(list, (l) => l.grams))}</li>
    })}</ul></section>}
  </Sheet>
}

function PredictedGrowing({ rows }) {
  const tags = tagger([])
  if (!rows.length) return <p className="muted">There are no growing weeks to show.</p>
  return [...groupBy(rows, (row) => row.week_start)].map(([week, crops]) => <section className="prediction-day" key={week}>
    <h3>{weekTitle(week)}</h3><ul className="rows tight">{crops.map((row) => {
      const demand = row.confirmed + row.expected + row.spare
      const balance = row.on_shelf + row.planned - demand
      return <li key={row.crop_id} className="prediction-line">
        <CropArt id={row.crop_id} size={34} /><span className="grow"><b>{shortName(row.crop_name)}</b><WeekTag tag={tags(row.crop_id, week, week)} />
          <small>{row.on_shelf} on shelves · {row.planned} planned</small>
          <small>{row.confirmed} confirmed · {row.expected} expected · {row.spare} spare</small></span>
        <span className={balance < 0 ? 'forecast-short' : 'muted'}>{balance < 0 ? plural(-balance, 'tray') + ' short' : balance > 0 ? plural(balance, 'tray') + ' extra' : 'Covered'}</span>
      </li>
    })}</ul>
  </section>)
}

function ForecastCheck({ data }) {
  const scored = data.checks.filter((c) => c.actual)
  const weeks = [...groupBy(scored, (c) => monday(c.sow_on))]
  return <>
    <p className="muted">Compares saved sowing plans with recorded irregular orders and counted shop sales. Leftovers are estimated from tray yield.</p>
    {scored.some((c) => c.actual.uncounted_shop_lines) && <p className="muted">Some saved shop drops have no count. Those checks are left out of the spare suggestion.</p>}
    {!!data.margin_suggestion && <p>Spare suggestion: {data.margin_suggestion.percentage}% would have covered {Math.round(data.margin_suggestion.coverage * 100)}% of observed demand over {data.margin_suggestion.weeks} weeks.</p>}
    {!scored.length && <p className="muted">{data.checks.length ? 'Waiting for the first saved deliveries and shop counts.' : 'Open To sow on a sowing day to start recording checks.'}</p>}
    {weeks.map(([week, checks]) => <section className="prediction-day" key={week}><h3>{weekTitle(week)}</h3>
      <ul className="rows tight">{[...groupBy(checks.flatMap((c) => c.actual.rows), (row) => row.crop_id)].map(([id, rows]) => <li key={id}>
        <CropArt id={id} size={34} /><span className="grow"><b>{shortName(rows[0].crop_name)}</b><small>{grams(sum(rows, (r) => r.predicted_grams))} expected · {grams(sum(rows, (r) => r.actual_grams))} observed</small>
          <small>{grams(sum(rows, (r) => r.baseline_covered_grams))} covered without predictions · {grams(sum(rows, (r) => r.forecast_covered_grams))} with them</small></span>
        <span className="muted">{plural(sum(rows, (r) => r.modelled_leftover_trays), 'tray')} estimated left · {plural(sum(rows, (r) => r.recorded_discarded_trays ?? 0), 'tray')} logged as discarded</span>
      </li>)}</ul>
    </section>)}
  </>
}

export default function PlantingForecast({ why, closeWhy, resource }) {
  const data = resource.data
  const enabled = data?.settings.enabled
  const [run, busy, error] = useSave()
  const update = (manual) => run(async () => {
    const result = await write('/api/planting-forecast/refresh', { body: { manual } })
    if (result.state === 'updating') {
      for (let i = 0; i < 12; i++) {
        await new Promise((resolve) => setTimeout(resolve, 3500))
        const next = await write('/api/planting-forecast/refresh', { body: { manual: false } })
        if (next.state !== 'updating') break
      }
    }
    await invalidate(...refreshKeys)
  })
  useEffect(() => {
    if (enabled) update(false)
    // Open this page or enable the setting to check whether new evidence needs a model run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])
  if (!data) return <Wait res={resource} />
  return <div className="forecast-panels mb">
    {why && <ForecastWhy row={why} customers={data.customers} onClose={closeWhy} />}
    {enabled ? <>
      <div className="row forecast-actions"><ForecastStatus data={data} busy={busy} /><Btn className="small" busy={busy} onClick={() => update(true)}>Update forecast</Btn></div>
      <Err msg={error} />
      <ExpectedOrders data={data} />
    </> : <p className="muted">Order predictions are off. <Link to="/setup">Planting forecast settings</Link></p>}
    <More label="Predicted growing"><PredictedGrowing rows={data.growing} /></More>
    <More label="Forecast check"><ForecastCheck data={data} /></More>
  </div>
}
