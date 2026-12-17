import { createHash } from 'node:crypto'
import { HttpError } from '../auth/validate.js'
import { addDays, daysApart, todayIso } from '../dates.js'
import { date, id, int, text } from '../input.js'
import { cropFacts } from '../needs.js'
import { loadSettings } from '../settings.js'
import { mondayOf, weeklyOutlook } from './outlook.js'
import { customerSales, blockedDay, cancelledItem, covered, cropThrough, currentInputs, eligibleItem, evidencePack, onMovedDay, predictionKey, replacedByReal, sameDelivery } from './evidence.js'
import { forecastHeld, forecastRunning, markQueued, startForecast } from './progress.js'
import { demandInstructions, modelName, predict } from './model.js'
import { aiLeft } from '../ai.js'

const RETRY_MS = 10 * 60_000
// farms with a model call running -> stops that call if the records it was given have since changed
const outdatedChecks = new Map()

/** How far ahead each product is predicted: as far as its slowest crop. Only crops that go into something sold count, a mix as its parts. */
async function productReach(db, uid, settings, today) {
  const [{ rows }, crops] = await Promise.all([
    db.query(`select pc.product_id, coalesce(m.component_crop_id, pc.crop_id) as crop_id from product_crops pc
       left join mix_components m on m.user_id = pc.user_id and m.mix_crop_id = pc.crop_id where pc.user_id = $1`, [uid]),
    cropFacts(db, uid),
  ])
  const reach = new Map()
  for (const { product_id, crop_id } of rows) {
    const crop = crops.get(crop_id)
    if (crop?.days == null) continue
    const through = cropThrough(settings, crop, today)
    if (!(reach.get(product_id) >= through)) reach.set(product_id, through)
  }
  return reach
}

export async function forecastSettings(db, uid, settings, today = todayIso()) {
  const reach = [...(await productReach(db, uid, settings, today)).values()]
  const furthest = reach.sort().at(-1) ?? cropThrough(settings, { days: 14 }, today)
  // the number saved in Setup can only shorten it
  const planted = Math.max(7, Math.min(42, daysApart(today, furthest) + 1))
  return { ...settings, forecast_horizon: Math.min(planted, settings.forecast_days ?? planted) }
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

/** What the farm last told the forecasting model; '' when there is nothing. */
export async function forecastInstructions(db, uid) {
  const { rows: [row] } = await db.query('select forecast_instructions from user_settings where user_id = $1', [uid])
  return row?.forecast_instructions ?? ''
}

export async function refreshForecast(db, uid, options) {
  const job = startForecast(uid)
  let state = 'error'
  try {
    const result = await runForecast(db, uid, job, options)
    state = result.state
    return result
  } catch (error) {
    if (error instanceof HttpError) state = 'rejected'
    throw error
  } finally { job.finish(state) }
}

async function runForecast(db, uid, job, { manual = false, instructions, today = todayIso(), predictor = predict } = {}) {
  const started = Date.now()
  let counts = {}
  const onProgress = ({ phase, ...stats }) => {
    counts = stats
    job.update({ phase, ...stats })
  }
  // saved ahead of the run, so they are not lost if a run is already going or this one fails. Left out = keep, '' = clear
  if (instructions !== undefined) await db.query(`insert into user_settings (user_id, forecast_instructions) values ($1,$2)
    on conflict (user_id) do update set forecast_instructions=excluded.forecast_instructions`, [uid, text(instructions, 'Instructions', 400)])
  return db.tx(async (c) => {
    const { rows: [lock] } = await c.query("select pg_try_advisory_xact_lock(hashtextextended('planting-forecast:' || $1, 0)) as acquired", [uid])
    if (!lock.acquired) {
      if (instructions !== undefined && process.env.NODE_ENV !== 'test') queueForecast(db, uid)
      return { state: 'updating' }
    }
    const model = modelName()
    async function snapshot(c) {
      const settings = await loadSettings(c, uid)
      if (!settings.forecast_enabled) return null
      const { forecast_horizon: days } = await forecastSettings(c, uid, settings, today)
      const pack = await evidencePack(c, uid, settings, today, addDays(today, days - 1))
      const told = await forecastInstructions(c, uid)
      const demand = demandInstructions(told)
      if (demand) pack.instructions_from_farm = demand
      return { pack, hash: createHash('sha256').update(JSON.stringify({ model, pack })).digest('hex') }
    }
    const start = await snapshot(c)
    if (!start) return { state: 'off' }
    const { pack, hash } = start
    const { run } = await latestRuns(c, uid, today)
    if (run?.evidence_hash === hash && (!run.failed || (!manual && Date.now() - new Date(run.created_at).getTime() < RETRY_MS))) {
      return { state: run.failed ? 'unavailable' : 'ready' }
    }
    let lines = [], failed = false
    const hasEvidence = pack.customers.some((c) => c.history.some((row) => row[3] > 0))
    // Undo can restore the exact earlier inputs. Reuse that answer immediately.
    const cached = !manual && run && (await c.query(`select predictions from planting_forecast_runs
      where user_id=$1 and as_of=$2 and evidence_hash=$3 and not failed order by id desc limit 1`, [uid, today, hash])).rows[0]
    if (cached) lines = cached.predictions
    else if (hasEvidence) {
      // out of AI allowance: keep the last forecast rather than record a failed one
      if (!(await aiLeft(uid))) return { state: 'unavailable' }
      const stop = new AbortController()
      // read on its own connection: it is asked from outside this run
      outdatedChecks.set(uid, async () => { if ((await db.tx(snapshot))?.hash !== hash) stop.abort() })
      try { lines = await predictor(pack, { model, onProgress, userId: uid, signal: stop.signal }) }
      catch { failed = !stop.signal.aborted }
      finally { outdatedChecks.delete(uid) }
      job.update({ phase: 'checking' })
      // A holiday or undo can happen while the model is working. Do not publish
      // a superseded answer even briefly. Recheck with the latest committed inputs.
      if (stop.signal.aborted || (await snapshot(c))?.hash !== hash) {
        if (process.env.NODE_ENV !== 'test') queueForecast(db, uid)
        return { state: 'updating' }
      }
    }
    job.update({ phase: 'saving' })
    const run_stats = { completed: 0, total: 0, failed: 0, ...counts, started_at: new Date(started).toISOString(), duration_ms: Date.now() - started, reused: !!cached }
    await c.query(`insert into planting_forecast_runs (user_id, as_of, through, evidence_hash, model, predictions, evidence, failed)
      values ($1,$2,$3,$4,$5,$6,$7,$8)`, [uid, today, pack.through, hash, model, JSON.stringify(lines), { ...pack, run_stats }, failed])
    return { state: failed ? 'unavailable' : 'ready' }
  })
}

export async function readPredictions(db, uid, settings, today, from, to, { withOutlook = false } = {}) {
  const through = addDays(today, settings.forecast_horizon - 1)
  const { run, lastUpdated } = await latestRuns(db, uid, today)
  const inputs = await currentInputs(db, uid, settings, today, through)
  const reach = await productReach(db, uid, settings, today)
  const active = new Map()
  if (!run?.failed) {
    for (const usual of run?.predictions ?? []) {
      const p = onMovedDay(inputs, usual)
      if (cancelledItem(inputs, usual) || covered(inputs, p) || inputs.edits.some((e) => e.product_id === p.product_id && sameDelivery(e, p))) continue
      // two that now land on one day are one delivery: keep the bigger
      if (!(active.get(predictionKey(p))?.qty >= p.qty)) active.set(predictionKey(p), p)
    }
    for (const p of inputs.edits) if (p.qty > 0) active.set(predictionKey(p), { ...p, manual: true, confidence: null, reason: 'Added or changed by you.' })
  }
  const rows = [...active.values()].filter((p) => p.delivery_date >= today && p.delivery_date <= through
    && p.delivery_date >= from && p.delivery_date <= to && (p.manual || !(p.delivery_date > reach.get(p.product_id))) && eligibleItem(inputs, p) && !blockedDay(inputs, p) && !cancelledItem(inputs, p) && !replacedByReal(inputs, p))
    .map((p) => ({ ...p, customer_name: inputs.customers.find((c) => c.id === p.customer_id).name, product_name: inputs.products.find((item) => item.id === p.product_id).name }))
    .sort((a, b) => a.delivery_date.localeCompare(b.delivery_date) || a.customer_name.localeCompare(b.customer_name) || a.product_name.localeCompare(b.product_name))
  let outlook
  if (withOutlook && run && !run.failed) {
    const partialWeeks = new Set([...active.values()].filter((p) => !p.manual && p.delivery_date > reach.get(p.product_id))
      .map((p) => mondayOf(p.delivery_date)))
    const [sales, { rows: patterns }] = await Promise.all([
      customerSales(db, uid, today, settings.currency, inputs.customers),
      db.query(`select (c->>'id')::bigint as id, c->'visit_pattern' as pattern
        from planting_forecast_runs r cross join lateral jsonb_array_elements(r.evidence->'customers') c
        where r.user_id=$1 and r.id=$2`, [uid, run.id]),
    ])
    const byId = new Map(patterns.map((row) => [row.id, row.pattern]))
    for (const c of inputs.customers) c.visit_pattern = byId.get(c.id)
    outlook = await weeklyOutlook(db, uid, sales, inputs, today, through, rows, partialWeeks)
  }
  return {
    outlook, through, run_id: run?.id, last_updated: lastUpdated, attempted_at: run?.created_at ?? null,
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
  if (p.qty > 0 && cancelledItem(inputs, p)) throw new HttpError(409, 'That product was cancelled for this delivery. Restore the order first.')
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
  let checked = false
  const timer = setTimeout(async () => {
    // Keep the original queued revision while another pass owns the lock.
    if (forecastRunning(uid)) {
      timer.refresh()
      // That pass is no use if the records have changed under it: stop it now rather than wait for it.
      const check = outdatedChecks.get(uid)
      if (check && !checked) {
        checked = true
        await check().catch((error) => console.error('planting forecast check:', error.message))
      }
      return
    }
    if (forecastHeld(uid)) { timer.refresh(); return }
    pending.delete(uid)
    const run = refreshForecast(db, uid)
    markQueued(uid, false)
    try {
      const result = await run
      if (result.state === 'updating' && !pending.has(uid)) queueForecast(db, uid)
    } catch (error) {
      console.error('planting forecast refresh:', error.message)
    }
  }, 1800)
  timer.unref()
  pending.set(uid, timer)
  markQueued(uid, true)
}

// Schedule once after successful writes. Orders and memory keep their existing write paths and transactions.
export function afterForecastInput(req, res, next) {
  if (req.method !== 'GET' && /^\/api\/(orders|order-lines|shops|sow|guide|crops|pack-weights|deliveries|undo|settings|breaks|onboarding\/farm|agent\/memory|customers|products|rota|week-days)(\/|\?|$)/.test(req.originalUrl)) {
    res.on('finish', () => {
      if (res.statusCode < 300 && req.auth && req.db && process.env.NODE_ENV !== 'test') queueForecast(req.db, req.auth.userId)
    })
  }
  next()
}
