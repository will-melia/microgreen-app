import { Router } from 'express'
import { noStore, scoped } from '../auth/middleware.js'
import { upToDate } from '../automatic.js'
import { addDays, todayIso } from '../dates.js'
import { body } from '../input.js'
import { forecast } from '../reports.js'
import { loadSettings } from '../settings.js'
import { captureSowing, forecastChecks, growingForecast } from './checks.js'
import { editPrediction, forecastSettings, queueForecast, readPredictions, refreshForecast } from './store.js'

export const router = Router()
router.use('/planting-forecast', noStore, scoped)

router.get('/planting-forecast', upToDate, async (req, res) => {
  const uid = req.auth.userId, today = todayIso()
  const settings = await forecastSettings(req.db, uid, await loadSettings(req.db, uid))
  const to = addDays(today, Math.max(41, settings.forecast_horizon - 1))
  const status = settings.forecast_enabled
    ? await readPredictions(req.db, uid, settings, today, today, to)
    : { state: 'off', rows: [], customers: [], products: [], through: addDays(today, settings.forecast_horizon - 1) }
  const plan = await forecast(req.db, uid, today, to, {
    details: true, includeUncovered: false, predictionStatus: status,
  })
  await captureSowing(req.db, uid, today, settings, status, plan)
  const [growing, evaluation, { rows: customers }] = await Promise.all([
    growingForecast(req.db, uid, today, plan),
    forecastChecks(req.db, uid, today),
    req.db.query('select id, name from customers where user_id=$1 order by name', [uid]),
  ])
  const spare = new Map()
  for (const row of growing) if (row.expected || row.spare) spare.set(row.week_start, (spare.get(row.week_start) ?? 0) + row.spare)
  const sparePerWeek = spare.size ? Math.round([...spare.values()].reduce((a, b) => a + b, 0) / spare.size) : null
  res.json({ ok: true, forecast: status, growing, customers, ...evaluation,
    settings: { enabled: settings.forecast_enabled, days: settings.forecast_horizon, margin: settings.forecast_margin, spare_per_week: sparePerWeek } })
})

router.post('/planting-forecast/refresh', upToDate, async (req, res) => {
  const result = await refreshForecast(req.db, req.auth.userId, { manual: body(req).manual === true })
  res.status(result.state === 'updating' ? 202 : 200).json({ ok: true, ...result })
})

router.put('/planting-forecast/prediction', async (req, res) => {
  const uid = req.auth.userId
  const prediction = await editPrediction(req.db, uid, body(req))
  if (process.env.NODE_ENV !== 'test') queueForecast(req.db, uid)
  res.json({ ok: true, prediction })
})
