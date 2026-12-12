import { HttpError } from '../auth/validate.js'
import { addDays, daysApart } from '../dates.js'
import { date, int } from '../input.js'
import { forecast } from '../reports.js'
import { loadSettings } from '../settings.js'
import { editPrediction, forecastSettings, readPredictions } from './store.js'

async function timeAway(db, uid, args, today) {
  const first = date(args.first_day, 'First day'), last = date(args.last_day, 'Last day')
  if (first > last || last < today || daysApart(first, last) > 365) throw new HttpError(400, 'Choose an upcoming absence of up to a year.')
  if (typeof args.customer !== 'string' || !args.customer.trim()) throw new HttpError(400, 'Which customer is away?')
  const { rows } = await db.query(`select id, name from customers
    where user_id=$1 and stage='customer' and active order by name`, [uid])
  const needle = args.customer.trim().toLowerCase()
  const match = rows.find((c) => c.name.toLowerCase() === needle)
  const candidates = match ? [match] : rows.filter((c) => c.name.toLowerCase().includes(needle))
  if (candidates.length !== 1) return { ok: false, error: candidates.length ? 'More than one active customer matches.' : 'No active customer matches.', matches: candidates.map((c) => c.name) }
  const customer = candidates[0]
  const { rows: [available] } = await db.query("select to_regclass('agent_reminders') is not null as reminders")
  const store = available.reminders ? await import('../agent/memory/store.js').catch((error) => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error
  }) : null
  await db.tx(async (c) => {
    const saved = await c.query(`insert into planting_forecast_absences (user_id,customer_id,first_day,last_day)
      values ($1,$2,$3,$4) on conflict do nothing`, [uid, customer.id, first, last])
    if (saved.rowCount && store) await store.addReminder({ userId: uid, tx: (fn) => fn(c) }, {
      text: customer.name + ' is away from ' + first + ' to ' + last + '.', starts_on: first, ends_on: last, actor: 'agent',
    }, today)
  })
  return { ok: true, customer: customer.name, first_day: first, last_day: last, prediction_reminder: true }
}

export async function runForecastTool(db, uid, today, name, args) {
  if (name === 'get_forecast') {
    const settings = await forecastSettings(db, uid, await loadSettings(db, uid))
    const through = addDays(today, settings.forecast_horizon - 1)
    const plan = await forecast(db, uid, today, through, { includeUncovered: false })
    const status = settings.forecast_enabled ? await readPredictions(db, uid, settings, today, today, through) : null
    return { ok: true, enabled: settings.forecast_enabled, margin: settings.forecast_margin, through,
      predictions: status?.rows.slice(0, 40) ?? [], customers: status?.customers ?? [], products: status?.products ?? [],
      sow: plan.items.slice(0, 35).map(({ crop_name, sow_by, trays_to_sow, confirmed_to_sow, expected_to_sow, spare_to_sow }) =>
        ({ crop_name, sow_by, trays_to_sow, confirmed_to_sow, expected_to_sow, spare_to_sow })) }
  }
  if (name === 'change_prediction') return { ok: true, prediction: await editPrediction(db, uid, args, today) }
  if (name === 'set_forecast_margin') {
    const percentage = int(args.percentage, 'Spare percentage', { min: 0, max: 100 })
    await db.query(`insert into user_settings (user_id,forecast_margin) values ($1,$2)
      on conflict (user_id) do update set forecast_margin=excluded.forecast_margin`, [uid, percentage])
    return { ok: true, percentage }
  }
  if (name === 'set_forecast_absence') return timeAway(db, uid, args, today)
  return { ok: false, error: 'Unknown planting forecast action.' }
}
