import { addDays, daysApart, isoDow } from '../dates.js'
import { cutFor, cutWindow, cuttingDays, cutsAhead, onTheShelf } from '../harvestplan.js'
import { convertNeeds, cropFacts, traysFor } from '../needs.js'
import { forecast } from '../reports.js'
import { observedOrders, predictionKey } from './evidence.js'

const weekOf = (day) => addDays(day, 1 - isoDow(day))
const sum = (items, value) => items.reduce((n, item) => n + value(item), 0)

export async function growingForecast(db, uid, today, plan) {
  const { sowings } = await onTheShelf(db, uid)
  const groups = new Map()
  function week(crop_id, crop_name, day) {
    const week_start = weekOf(day), key = crop_id + '|' + week_start
    if (!groups.has(key)) groups.set(key, { crop_id, crop_name, week_start, on_shelf: 0, planned: 0, confirmed: 0, expected: 0, spare: 0 })
    return groups.get(key)
  }
  for (const row of plan.items) {
    if (row.planned_trays == null) continue
    const ready = row.deliveries.map((d) => d.harvest_by).sort()[0]
    if (ready < today) continue
    const item = week(row.crop_id, row.crop_name, ready)
    item.confirmed += row.confirmed_trays
    item.expected += row.expected_trays
    item.spare += row.spare_trays
    if (daysApart(row.sow_by, today) <= 3 && !row.closed) item.planned += row.trays_to_sow
  }
  for (const row of sowings) {
    if (row.final_on < today || (row.unattended_from && row.opens_on >= row.unattended_from)) continue
    week(row.crop_id, row.crop_name, row.opens_on < today ? today : row.opens_on).on_shelf += row.left
  }
  return [...groups.values()].sort((a, b) => a.week_start.localeCompare(b.week_start) || a.crop_name.localeCompare(b.crop_name))
}

export async function captureSowing(db, uid, today, settings, status, prepared, { lock = false } = {}) {
  if (!settings.forecast_enabled || status.state !== 'ready') return
  const plan = prepared ?? await forecast(db, uid, today, status.through, { details: true, includeUncovered: false, predictionStatus: status })
  const items = plan.items.filter((row) => row.sow_by === today && row.yield_g_per_tray)
  if (!items.length) return
  const predictions = [...new Map(items.flatMap((row) => row.deliveries.filter((d) => d.prediction)
    .map((d) => [predictionKey(d.prediction), d.prediction]))).values()]
  const planForDay = {
    cut: cuttingDays(settings), ahead: cutsAhead(settings), items,
    customers: status.customers.map(({ id, terms }) => ({ id, terms })),
  }
  const through = items.flatMap((row) => row.deliveries.map((d) => d.date)).sort().at(-1)
  await db.query(`insert into planting_forecast_checks (user_id,sow_on,through,plan,predictions,locked) values ($1,$2,$3,$4,$5,$6)
    on conflict (user_id,sow_on) do update set through=excluded.through, plan=excluded.plan, predictions=excluded.predictions, locked=excluded.locked
    where not planting_forecast_checks.locked and planting_forecast_checks.checked_at is null`, [uid, today, through, planForDay, JSON.stringify(predictions), lock])
}

async function score(db, uid, check) {
  const { plan, sow_on, through, predictions } = check
  const [crops, observations, { rows: losses }, { rows: uncounted }] = await Promise.all([
    cropFacts(db, uid), observedOrders(db, uid, addDays(sow_on, -3), addDays(through, 3)),
    db.query(`select p.crop_id, sum(d.trays)::int as trays from discards d join plantings p
      on p.id=d.planting_id and p.user_id=d.user_id where p.user_id=$1 and p.sown_on=$2 and p.forecast_surplus
      group by p.crop_id`, [uid, sow_on]),
    db.query(`select o.customer_id, o.delivery_date::text, l.product_id from order_lines l
      join orders o on o.id=l.order_id and o.user_id=l.user_id
      where o.user_id=$1 and o.status <> 'cancelled' and o.shop_bill_for is null and o.shop_left
        and l.shop_sold is null and l.product_id is not null
        and o.delivery_date between $2::date and $3::date`, [uid, sow_on, addDays(through, 3)]),
  ])
  const customers = new Set(plan.customers.map((customer) => customer.id))
  const known = new Set(plan.items.flatMap((row) => row.deliveries.map((d) => d.order_id)).filter(Boolean))
  // No whole-farm waste estimate from missing or unresolved labels. These scores describe observed irregular demand.
  const relevant = observations.filter((row) => customers.has(row.customer_id) && !known.has(row.id))
  const { needs, missing } = await convertNeeds(db, uid, crops, relevant.map((row) => ({
    d: row.delivery_date, product_id: row.product_id, qty: row.qty, customer_id: row.customer_id,
  })), { byCustomer: true })
  const scoped = new Set(), allocated = new Set(), waste = new Map(losses.map((row) => [row.crop_id, row.trays]))
  const rows = plan.items.map((row) => {
    const actual = needs.filter((n) => {
      if (n.crop_id !== row.crop_id || allocated.has(n)) return false
      const cut = cutFor(n.date, plan.cut, plan.ahead)
      const { opens_on, final_on } = cutWindow(row.sow_by, addDays(row.sow_by, row.days_to_harvest), plan.cut)
      return (cut >= opens_on && cut <= final_on) || row.deliveries.some((d) => d.date === n.date)
    })
    for (const n of actual) { allocated.add(n); scoped.add(n.date + '|' + n.customer_id) }
    const actual_grams = sum(actual, (n) => n.grams)
    const g = row.yield_g_per_tray
    const confirmed_grams = row.grams_needed - row.expected_grams
    const baseline = Math.min(actual_grams, Math.max(0, Math.max(row.confirmed_trays, row.already_sown) * g - confirmed_grams))
    const proposed = Math.max(row.planned_trays, row.already_sown) * g - confirmed_grams
    const recorded_discarded_trays = waste.get(row.crop_id) ?? 0
    waste.delete(row.crop_id)
    return {
      recorded_discarded_trays, crop_id: row.crop_id, crop_name: row.crop_name, predicted_grams: row.expected_grams, actual_grams,
      confirmed_grams, yield_g_per_tray: g, already_sown: row.already_sown,
      baseline_covered_grams: baseline, forecast_covered_grams: Math.min(actual_grams, Math.max(0, proposed)),
      modelled_leftover_trays: Math.max(0, Math.max(row.planned_trays, row.already_sown) - traysFor(confirmed_grams + actual_grams, g)),
    }
  })
  const customerResults = plan.customers.flatMap(({ id: customer_id, terms }) => {
    const mine = predictions.filter((p) => p.customer_id === customer_id)
    if (!mine.length) return []
    const lines = relevant.filter((row) => row.customer_id === customer_id
      && (scoped.has(row.delivery_date + '|' + customer_id)
        || mine.some((p) => p.product_id === row.product_id && Math.abs(daysApart(p.delivery_date, row.delivery_date)) <= 3)))
    // An absent shop count cannot tell us whether stock sold.
    if (terms === 'sale_and_return' && !lines.length) return []
    return [{ customer_id, expected: sum(mine, (p) => p.qty), actual: sum(lines, (line) => line.qty) }]
  })
  const uncounted_shop_lines = uncounted.filter((row) => predictions.some((p) =>
    p.customer_id === row.customer_id && p.product_id === row.product_id && Math.abs(daysApart(p.delivery_date, row.delivery_date)) <= 3)).length
  return { rows, customers: customerResults, missing_products: missing.product_crops.length, uncounted_shop_lines, scope: 'Observed irregular demand for the crops in this sowing snapshot.' }
}

export async function forecastChecks(db, uid, today) {
  const { rows: due } = await db.query(`select sow_on::text, through::text, plan, predictions
    from planting_forecast_checks where user_id=$1 and through < $2::date - 7 and checked_at is null order by sow_on desc limit 50`, [uid, today])
  let settled = false
  for (const check of due) {
    const actual = await score(db, uid, check)
    const result = await db.query(`update planting_forecast_checks set actual=$3, checked_at=now() where user_id=$1 and sow_on=$2 and checked_at is null`,
      [uid, check.sow_on, actual])
    settled ||= result.rowCount > 0
  }
  const { rows: checks } = await db.query(`select sow_on::text, through::text, actual, checked_at
    from planting_forecast_checks where user_id=$1 order by sow_on desc limit 56`, [uid])
  if (settled) await saveLessons(db, uid, checks).catch((error) => console.error('forecast lessons:', error.message))
  return { checks, margin_suggestion: marginSuggestion(checks) }
}

export function marginSuggestion(checks) {
  const usable = checks.filter((c) => c.actual?.rows.some((row) => row.actual_grams > 0) && !c.actual.missing_products && !c.actual.uncounted_shop_lines)
  const weeks = new Set(usable.map((c) => weekOf(c.sow_on))).size
  if (weeks < 8) return null
  const rows = usable.flatMap((c) => c.actual.rows), demand = sum(rows, (r) => r.actual_grams)
  for (let percentage = 0; percentage <= 100; percentage++) {
    const covered = sum(rows, (r) => {
      const trays = Math.max(r.already_sown, traysFor(r.confirmed_grams + r.predicted_grams * (1 + percentage / 100), r.yield_g_per_tray))
      return Math.min(r.actual_grams, Math.max(0, trays * r.yield_g_per_tray - r.confirmed_grams))
    })
    if (covered / demand >= 0.95) return { percentage, coverage: covered / demand, weeks }
  }
  return null
}

async function saveLessons(db, uid, checks) {
  const { rows: [available] } = await db.query("select to_regclass('agent_files') is not null as pages")
  if (!available.pages) return
  const store = await import('../agent/memory/store.js').catch((e) => { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e })
  if (!store) return
  const { rows: customers } = await db.query(`select id, name from customers where user_id=$1 and active order by id`, [uid])
  for (const customer of customers) {
    const weekly = new Map()
    for (const check of checks) {
      const result = check.actual?.customers?.find((row) => row.customer_id === customer.id)
      if (!result) continue
      const week = weekOf(check.sow_on)
      weekly.set(week, (weekly.get(week) ?? 0) + result.expected - result.actual)
    }
    const last = [...weekly].slice(0, 3)
    const over = last.length === 3 && last.every(([, difference]) => difference > 0)
    await db.tx(async (c) => {
      const path = '/customers/forecast-' + customer.id
      const { rows: [page] } = await c.query(`select path, content from agent_files where user_id=$1 and status='live'
        and path like '/customers/%' and (lower(title)=lower($2) or path=$3)
        order by (path=$3) limit 1 for update`, [uid, customer.name, path])
      if (!page && !over) return
      const base = (page?.content ?? '').replace(/\s*<!-- forecast-lesson -->[\s\S]*?<!-- \/forecast-lesson -->/g, '').trimEnd()
      const lesson = over ? '<!-- forecast-lesson -->\nExpected orders exceeded observed quantities in three recent forecast weeks, ending the week of ' + last[0][0] + '.\n<!-- /forecast-lesson -->' : ''
      const content = [base, lesson].filter(Boolean).join('\n\n')
      if (content.length > 20000 || content === page?.content) return
      await store.writePage({ userId: uid, tx: (fn) => fn(c) }, {
        path: page?.path ?? path, ...(page ? {} : { title: customer.name }), content, actor: 'agent', force: true,
      })
    })
  }
}
