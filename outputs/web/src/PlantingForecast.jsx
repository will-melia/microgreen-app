import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { shortName } from './art/art.jsx'
import { Btn, Err, Sheet, Wait, useSave } from './kit.jsx'
import { fmtDay, grams, groupBy, plural, sum } from './lib.js'
import { forecastActivity } from './data.jsx'
import ComingOrders from './ComingOrders.jsx'
import { updateForecast } from './Predicted.jsx'
import './PlantingForecast.css'

const keyOf = (p) => [p.customer_id, p.product_id, p.delivery_date].join('|')

function ForecastStatus({ data, busy }) {
  const forecast = data.forecast
  const time = forecast.last_updated && new Date(forecast.last_updated).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  })
  const status = busy || forecast.updating ? forecastActivity(forecast)
    : forecast.state === 'unavailable'
    ? 'The assistant forecast is unavailable. To sow is using orders and standing orders.'
    : forecast.state === 'pending' ? 'Waiting for the first forecast.'
    : null
  return <p className="muted" role="status">{status}{time && <>{status && ' '}Last updated {time}.</>}</p>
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

export default function PlantingForecast({ why, closeWhy, resource }) {
  const data = resource.data
  const enabled = data?.settings.enabled
  const [run, busy, error] = useSave()
  const update = (manual) => run(() => updateForecast(manual))
  useEffect(() => {
    if (enabled) update(false)
    // Open this page or enable the setting to check whether new evidence needs a model run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])
  if (!data) return <Wait res={resource} />
  return <div className="forecast-panels mb">
    {why && <ForecastWhy row={why} customers={data.customers} onClose={closeWhy} />}
    {enabled ? <>
      <div className="row forecast-actions"><ForecastStatus data={data} busy={busy} /><Btn className="small" busy={busy || data.forecast.updating} onClick={() => update(true)}>Update forecast</Btn></div>
      <Err msg={error} />
    </> : <p className="muted">Order predictions are off. <Link to="/setup">Planting forecast settings</Link></p>}
    <ComingOrders forecast={data.forecast} predicting={enabled} />
  </div>
}
