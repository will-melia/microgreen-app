import { createHash } from 'node:crypto'
import { HttpError } from '../auth/validate.js'
import { addDays, todayIso } from '../dates.js'
import { date, id, int } from '../input.js'
import { loadSettings } from '../settings.js'
import { blockedDay, currentInputs, eligibleItem, evidencePack, horizon, predictionKey, replacedByReal, sameDelivery } from './evidence.js'
import { modelName, predict } from './model.js'

const RETRY_MS = 10 * 60_000

export async function forecastSettings(db, uid, settings) {
  const { rows: [guide] } = await db.query('select ceil(max(days_to_harvest))::int as days from planting_guide where user_id = $1', [uid])
  return { ...settings, forecast_horizon: horizon(settings, guide.days) }
}

async function latestRuns(db, uid, day) {
  const [last, good] = await Promise.all([
    db.query(`select id, as_of::text, through::text, evidence_hash, model, predictions, failed, created_at
      from planting_forecast_runs where user_id = $1 and as_of <= $2::date order by as_of desc, id desc limit 1`, [uid, day]),
    db.query(`select created_at from planting_forecast_runs where user_id = $1 and as_of <= $2::date and not failed
      order by as_of desc, id desc limit 1`, [uid, day]),
  ])
  return { run: last.rows[0], lastUpdated: good.rows[0]?.created_at ?? null }
}

export async function refreshForecast(db, uid, { manual = false, today = todayIso(), predictor = predict } = {}) {
  return db.tx(async (c) => {
    const { rows: [lock] } = await c.query("select pg_try_advisory_xact_lock(hashtextextended('planting-forecast:' || $1, 0)) as acquired", [uid])
    if (!lock.acquired) return { state: 'updating' }
    const settings = await loadSettings(c, uid)
    if (!settings.forecast_enabled) return { state: 'off' }
    const { forecast_horizon: days } = await forecastSettings(c, uid, settings)
    const pack = await evidencePack(c, uid, settings, today, addDays(today, days - 1))
    const model = modelName()
    const hash = createHash('sha256').update(JSON.stringify({ model, pack })).digest('hex')
    const { run } = await latestRuns(c, uid, today)
    if (run?.evidence_hash === hash && (!run.failed || (!manual && Date.now() - new Date(run.created_at).getTime() < RETRY_MS))) {
      return { state: run.failed ? 'unavailable' : 'ready' }
    }
    let lines = [], failed = false
    const hasEvidence = pack.customers.some((c) => c.history.some((row) => row[3] > 0))
    try { if (hasEvidence) lines = await predictor(pack, { model }) } catch { failed = true }
    await c.query(`insert into planting_forecast_runs (user_id, as_of, through, evidence_hash, model, predictions, evidence, failed)
      values ($1,$2,$3,$4,$5,$6,$7,$8)`, [uid, today, pack.through, hash, model, JSON.stringify(lines), pack, failed])
    return { state: failed ? 'unavailable' : 'ready' }
  })
}

export async function readPredictions(db, uid, settings, today, from, to) {
  const through = addDays(today, settings.forecast_horizon - 1)
  const { run, lastUpdated } = await latestRuns(db, uid, today)
  const inputs = await currentInputs(db, uid, settings, today, through)
  const active = new Map()
  if (!run?.failed) {
    for (const p of run?.predictions ?? []) {
      if (inputs.edits.some((e) => e.product_id === p.product_id && sameDelivery(e, p))) continue
      active.set(predictionKey(p), p)
    }
    for (const p of inputs.edits) if (p.qty > 0) active.set(predictionKey(p), { ...p, manual: true, confidence: null, reason: 'Added or changed by you.' })
  }
  const rows = [...active.values()].filter((p) => p.delivery_date >= today && p.delivery_date <= through
    && p.delivery_date >= from && p.delivery_date <= to && eligibleItem(inputs, p) && !blockedDay(inputs, p) && !replacedByReal(inputs, p))
    .map((p) => ({ ...p, customer_name: inputs.customers.find((c) => c.id === p.customer_id).name, product_name: inputs.products.find((item) => item.id === p.product_id).name }))
    .sort((a, b) => a.delivery_date.localeCompare(b.delivery_date) || a.customer_name.localeCompare(b.customer_name) || a.product_name.localeCompare(b.product_name))
  return {
    through, last_updated: lastUpdated, attempted_at: run?.created_at ?? null,
    state: run?.failed ? 'unavailable' : run ? 'ready' : 'pending',
    rows, customers: inputs.customers, products: inputs.products,
  }
}

export async function editPrediction(db, uid, data, today = todayIso()) {
  const p = {
    customer_id: id(data.customer_id, 'Customer'),
    product_id: id(data.product_id, 'Product'),
    delivery_date: date(data.delivery_date, 'Delivery day'),
    qty: data.qty === null ? null : int(data.qty, 'Quantity', { min: 0, max: 100000 }),
  }
  const settings = await forecastSettings(db, uid, await loadSettings(db, uid))
  if (!settings.forecast_enabled) throw new HttpError(400, 'Turn on Predict orders in Setup first.')
  const through = addDays(today, settings.forecast_horizon - 1)
  if (p.delivery_date < today || p.delivery_date > through) throw new HttpError(400, 'Choose a day inside the forecast window.')
  const inputs = await currentInputs(db, uid, settings, today, through)
  if (!eligibleItem(inputs, p)) throw new HttpError(400, 'Choose an active customer and a product with a crop recipe.')
  if (p.qty > 0 && blockedDay(inputs, p)) throw new HttpError(400, 'Choose a delivery day when the customer and farm are open.')
  if (p.qty > 0 && replacedByReal(inputs, p)) throw new HttpError(409, 'A real order already covers this delivery.')
  if (p.qty === null) await db.query('delete from planting_forecast_edits where user_id=$1 and customer_id=$2 and product_id=$3 and delivery_date=$4',
    [uid, p.customer_id, p.product_id, p.delivery_date])
  else await db.query(`insert into planting_forecast_edits (user_id, customer_id, product_id, delivery_date, qty)
    values ($1,$2,$3,$4,$5) on conflict (user_id, customer_id, product_id, delivery_date)
    do update set qty=excluded.qty, updated_at=now()`, [uid, p.customer_id, p.product_id, p.delivery_date, p.qty])
  return p
}

const pending = new Map()
export function queueForecast(db, uid) {
  clearTimeout(pending.get(uid))
  const timer = setTimeout(async () => {
    pending.delete(uid)
    try {
      const result = await refreshForecast(db, uid)
      if (result.state === 'updating' && !pending.has(uid)) queueForecast(db, uid)
    } catch (error) {
      console.error('planting forecast refresh:', error.message)
    }
  }, 1800)
  timer.unref()
  pending.set(uid, timer)
}

// Schedule once after successful writes. Orders and memory keep their existing write paths and transactions.
export function afterForecastInput(req, res, next) {
  if (req.method !== 'GET' && /^\/api\/(orders|order-lines|shops|sow|deliveries|undo|settings|breaks|onboarding\/farm|agent\/chat|agent\/memory|customers|products|rota|week-days)(\/|\?|$)/.test(req.originalUrl)) {
    res.on('finish', () => {
      if (res.statusCode < 300 && req.auth && req.db && process.env.NODE_ENV !== 'test') queueForecast(req.db, req.auth.userId)
    })
  }
  next()
}
