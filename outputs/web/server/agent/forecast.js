import { forecastStatus, forecastUpdating, waitForForecast } from '../planting-forecast/progress.js'
import { forecastInstructions, forecastSettings, readPredictions } from '../planting-forecast/store.js'
import { loadSettings } from '../settings.js'

// A run may outlive the chat's original access token. Read the committed result
// with the same farm-scoped database and filters as Orders, including moved days.
export async function settledForecast(db, today, tag, signal) {
  const uid = db.userId
  for (;;) {
    await waitForForecast(uid, tag, signal)
    signal?.throwIfAborted()
    const status = await forecastStatus(db, uid, today)
    if (status.updating) continue
    if (status.state !== 'ready') return status
    const settings = await forecastSettings(db, uid, await loadSettings(db, uid), today)
    const { rows, run_id, through, outlook } = await readPredictions(db, uid, settings, today, today, status.through, { withOutlook: true })
    const instructions = await forecastInstructions(db, uid)
    if (run_id !== status.run_id || forecastUpdating(uid)) continue
    return { ...status, through, instructions,
      baseline: outlook?.baseline, farm_weeks: outlook?.weeks.map(({ likelihood: _likelihood, ...week }) => week),
      delivery_count: new Set(rows.map((p) => p.customer_id + '/' + p.delivery_date)).size,
      units: rows.reduce((sum, p) => sum + p.qty, 0) }
  }
}
