import { daysApart } from '../dates.js'
import { convertNeeds, cropFacts, traysFor } from '../needs.js'
import { observedOrders } from './evidence.js'
import { predict } from './model.js'

const sum = (list, value) => list.reduce((n, item) => n + value(item), 0)

// Forecast headlines use product units. A different product cannot cover a miss, even if it uses the same crop.
export function compareOrders(predictions, observations) {
  const remaining = observations.map((o) => ({ ...o, remaining: o.qty }))
  let covered = 0
  const surplus = []
  for (const p of predictions) {
    let unfilled = p.qty
    const found = remaining.filter((o) => o.customer_id === p.customer_id && o.product_id === p.product_id
      && Math.abs(daysApart(o.delivery_date, p.delivery_date)) <= 3 && o.remaining)
      .sort((a, b) => Math.abs(daysApart(a.delivery_date, p.delivery_date)) - Math.abs(daysApart(b.delivery_date, p.delivery_date)))
    for (const o of found) {
      const units = Math.min(unfilled, o.remaining)
      covered += units
      unfilled -= units
      o.remaining -= units
    }
    if (unfilled) surplus.push({ ...p, qty: unfilled })
  }
  return { actual_units: sum(observations, (o) => o.qty), predicted_units: sum(predictions, (p) => p.qty), covered_units: covered, surplus }
}

export async function replay(db, uid, { from, to, models = [], predictor = predict }) {
  // One recorded evidence pack per calendar week. Packs were frozen before delivery. Current records are used only for labels.
  const { rows: runs } = await db.query(`select distinct on (date_trunc('week', as_of))
      as_of::text, through::text, model, evidence, predictions
    from planting_forecast_runs where user_id=$1 and not failed and evidence is not null
      and as_of between $2::date and $3::date and through < $3::date - 7
    order by date_trunc('week', as_of), as_of, id`, [uid, from, to])
  if (!runs.length) return { windows: [], note: 'There are no settled forecast evidence snapshots in that date range.' }
  const crops = await cropFacts(db, uid)
  const windows = []
  for (const run of runs) {
    const { run_stats: _stats, ...pack } = run.evidence
    const customers = new Set(pack.customers.map((c) => c.id))
    const observed = await observedOrders(db, uid, run.as_of, run.through)
    const known = new Set(pack.real.map((r) => r.id))
    const labels = observed.filter((o) => customers.has(o.customer_id) && !known.has(o.id))
    const baseline_units = sum(observed.filter((o) => customers.has(o.customer_id) && known.has(o.id)), (o) => o.qty)
    const options = [{ model: run.model, predictions: run.predictions }]
    for (const model of models) options.push({ model, predictions: await predictor(pack, { model }) })
    const results = []
    for (const { model, predictions } of options) {
      const { surplus, ...counts } = compareOrders(predictions, labels)
      const { needs, missing } = await convertNeeds(db, uid, crops, surplus.map((item) =>
        ({ d: item.delivery_date, product_id: item.product_id, qty: item.qty })))
      const trays = sum(needs, (row) => {
        const grams = crops.get(row.crop_id)?.g_per_tray
        return grams ? traysFor(row.grams, grams) : 0
      })
      const total = baseline_units + counts.actual_units, covered = baseline_units + counts.covered_units
      results.push({ model, ...counts, baseline_units, coverage_units: covered, coverage_share: total ? covered / total : null,
        modelled_surplus_trays: trays, unconverted_surplus: missing.product_crops.length + needs.filter((r) => !crops.get(r.crop_id)?.g_per_tray).length })
    }
    windows.push({ as_of: run.as_of, through: run.through, results })
  }
  return { windows, note: 'Observed product quantities only. Windows can overlap. Estimated surplus uses current crop recipes and yields. Shop sell-through is limited by stock left.' }
}
