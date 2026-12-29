import { cropThrough } from './planting-forecast/evidence.js'
import { forecastSettings, readPredictions } from './planting-forecast/store.js'
import { Router } from 'express'
import { breakOn, loadBreaks, stopsGrowing } from './breaks.js'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { date, int } from './input.js'
import { loadSettings } from './settings.js'
import { upToDate } from './automatic.js'
import { loadMoves } from './days.js'
import { addDays, cutDayOf, cutFor, cutsAhead, cuttingDays, cutWindow, harvestPlan, isCutDay, isoDow, onTheShelf, sowDayFor, todayIso } from './harvestplan.js'
import { cropFacts, cropNeeds, traysFor } from './needs.js'
import { uncovered } from './shortfall.js'
import { spareTrays } from './swaps.js'

// Read-only reports built from the other tables: profit, forecast, reminders, weekly rota, receivables. All per user (req.db).
export const router = Router()
router.use(scoped)

// ---- small date helpers (ISO 'YYYY-MM-DD' strings, UTC, so there are no timezone surprises) ----------------------------
const mondayOf = (iso) => addDays(iso, 1 - isoDow(iso))
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)
// The farm's week ends on its last harvest day (Friday for Wed/Thu/Fri cutting), or on Sunday when no harvest days are set.
const weekEndDay = (settings) => (settings.harvest_days?.length ? Math.max(...settings.harvest_days) : 7)
const endOfWeek = (iso, endDay) => addDays(iso, (endDay - isoDow(iso) + 7) % 7)

// ---- profit --------------------------------------------------------------------------------------------------------
// Profit = sales - costs for a period. Sales are confirmed/delivered orders by delivery date (including delivery charges).
// Costs are counted the way the farm's own tracker counted them:
//   trays      every tray sown is costed in the period it comes ready (sowing day + days to harvest), cut or thrown away,
//              with the recipe and prices of its sowing day (seed at the price of the bag it came from)
//   packaging  what each item delivered in the period is packed in (product_packaging)
//   running    overheads and equipment. For a farm week (`weekEnd` given) monthly, quarterly and yearly amounts are split
//              equally over the week-ending days of the month, so the weeks of a month add back to the monthly bill.

async function periodRange(db, userId, q) {
  if (q.from || q.to) {
    const from = date(q.from, 'from'); const to = date(q.to ?? todayIso(), 'to')
    return { from, to }
  }
  const ref = q.date ? date(q.date, 'date') : todayIso()
  switch (q.period ?? 'month') {
    case 'day': return { from: ref, to: ref }
    case 'week': return { from: mondayOf(ref), to: addDays(mondayOf(ref), 6) }
    case 'month': {
      const y = Number(ref.slice(0, 4)); const m = Number(ref.slice(5, 7))
      return { from: `${ref.slice(0, 7)}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
    }
    case 'year': return { from: `${ref.slice(0, 4)}-01-01`, to: `${ref.slice(0, 4)}-12-31` }
    case 'all': {
      const { rows: [r] } = await db.query(
        `select least((select min(coalesce(booked_on, delivery_date)) from orders where user_id = $1), (select min(harvested_on) from harvests where user_id = $1),
                      (select min(purchased_on) from equipment_assets where user_id = $1))::text as first`, [userId])
      return { from: r.first ?? todayIso(), to: todayIso() }
    }
    default: throw new HttpError(400, 'period must be day, week, month, year or all.')
  }
}

export async function profit(db, userId, from, to, { weekEnd = null, salesTo = to } = {}) {
  if (to < from) throw new HttpError(400, 'to cannot be before from.')
  if (daysBetween(from, to) > 3660) throw new HttpError(400, 'Choose a period of up to 10 years.')
  const days = daysBetween(from, to) + 1
  const one = async (sql, ...more) => (await db.query(sql, [userId, from, to, ...more])).rows[0]
  const sold = async (sql) => (await db.query(sql, [userId, from, salesTo])).rows[0]

  const sales = await sold(
    `select coalesce(sum(total), 0)::float8 as revenue, coalesce(sum(delivery_charge), 0)::float8 as delivery_charges, count(*)::int as orders
       from order_totals where user_id = $1 and status in ('confirmed', 'delivered') and sales_date between $2::date and $3::date`)
  const cash = await sold(`select coalesce(sum(amount), 0)::float8 as cash_received from order_payments where user_id = $1 and paid_on between $2::date and $3::date`)

  // every tray that comes ready in the period; with no days to harvest known, the day it was first cut or thrown away
  const consumables = await one(
    `with sown as (
       select p.id, p.crop_id, p.trays, p.sown_on, p.seed_g_per_tray, p.seed_batch_id,
              coalesce(p.sown_on + round(coalesce(g.days_to_harvest, s.avg_days_to_harvest))::int,
                       (select min(harvested_on) from harvests where user_id = $1 and planting_id = p.id),
                       (select min(discarded_on) from discards where user_id = $1 and planting_id = p.id)) as ready_on,
              least(p.trays, coalesce((select sum(trays) from discards where user_id = $1 and planting_id = p.id), 0)) as thrown
         from plantings p
         left join planting_guide g on g.crop_id = p.crop_id and g.user_id = $1
         left join user_crop_stats s on s.crop_id = p.crop_id and s.user_id = $1
        where p.user_id = $1
     ), ready as (
       select * from sown where ready_on between $2::date and $3::date
     ), lines as (
       select p.trays, p.thrown, i.category,
              case when r.from_planting_guide then coalesce(p.seed_g_per_tray, sb.seed_g_per_tray, g.seed_g_per_tray) else r.qty_per_tray end as qty,
              -- seed is priced from the bag it was sown from, when that bag's price is known
              coalesce(case when r.from_planting_guide then sb.cost / nullif(sb.bought_g, 0) end, item_unit_cost_asof(r.item_id, p.sown_on)) as unit_cost
         from ready p
         join recipe_lines r on r.crop_id = p.crop_id and r.user_id = $1          -- the recipe that applied on the day, not today's
                            and (r.valid_from is null or r.valid_from <= p.sown_on) and (r.valid_to is null or r.valid_to >= p.sown_on)
         join cost_items i on i.id = r.item_id and i.user_id = $1
         left join planting_guide g on g.crop_id = p.crop_id and g.user_id = $1
         left join seed_batches sb on sb.id = p.seed_batch_id and sb.user_id = $1
     )
     select coalesce(sum(trays * qty * unit_cost), 0)::float8 as consumables,
            coalesce(sum(trays * qty * unit_cost) filter (where category = 'seed'), 0)::float8 as seed,
            coalesce(sum(thrown * qty * unit_cost), 0)::float8 as consumables_wasted,
            count(*) filter (where qty is null or unit_cost is null)::int as recipe_lines_missing_cost,
            (select coalesce(sum(trays), 0)::int from ready) as trays_ready,
            (select count(*)::int from ready p where not exists (select 1 from recipe_lines r where r.user_id = $1 and r.crop_id = p.crop_id
                      and (r.valid_from is null or r.valid_from <= p.sown_on) and (r.valid_to is null or r.valid_to >= p.sown_on))) as sowings_without_recipe
       from lines`)

  // what left the farm in packaging (everything delivered, whether or not a sale-and-return shop sold it)
  const packaging = (await db.query(
    `with l as (
       select l.product_id, coalesce(l.qty_delivered, l.qty_ordered) as qty, o.delivery_date
         from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
        where o.user_id = $1 and o.status in ('confirmed', 'delivered') and coalesce(o.booked_on, o.delivery_date) between $2::date and $3::date
          and l.unit <> 'receipt'
     ), used as (
       select l.qty * k.qty as qty, item_unit_cost_asof(k.item_id, l.delivery_date) as unit_cost
         from l join product_packaging k on k.product_id = l.product_id and k.user_id = $1
     )
     select coalesce(sum(qty * unit_cost), 0)::float8 as packaging,
            (count(*) filter (where unit_cost is null))::int as missing_price,
            (select coalesce(sum(qty), 0)::int from l where exists (select 1 from product_packaging k where k.user_id = $1 and k.product_id = l.product_id)) as packed,
            (select coalesce(sum(qty), 0)::int from l where not exists (select 1 from product_packaging k where k.user_id = $1 and k.product_id = l.product_id)) as unpacked,
            (select count(*)::int from orders o join order_lines r on r.order_id = o.id and r.user_id = o.user_id
              where o.user_id = $1 and o.status in ('confirmed', 'delivered') and r.unit = 'receipt'
                and coalesce(o.booked_on, o.delivery_date) between $2::date and $3::date) as total_only
       from used`, [userId, from, salesTo])).rows[0]
  const trays = await one(
    `select coalesce((select sum(trays) from harvests where user_id = $1 and harvested_on between $2::date and $3::date), 0)::int as trays_harvested,
            coalesce((select sum(trays) from discards where user_id = $1 and discarded_on between $2::date and $3::date), 0)::int as trays_discarded`)
  const perUseRate = (await db.query(
    `select coalesce(sum((price_each - resale_each) / life_uses), 0)::float8 as r from equipment_assets
      where user_id = $1 and method = 'per_use' and purchased_on <= $3::date and (retired_on is null or retired_on >= $2::date)`, [userId, from, to])).rows[0].r
  const trayDepreciation = perUseRate * consumables.trays_ready

  // the week-ending days inside the period, and how many fall in each one's month ($4 = ISO weekday, null = not a farm week)
  const ENDS = `ends as (
       select d::date as e, date_trunc('month', d)::date as month_start, (date_trunc('month', d) + interval '1 month - 1 day')::date as month_end,
              (select count(*) from generate_series(date_trunc('month', d), date_trunc('month', d) + interval '1 month - 1 day', interval '1 day') x
                where extract(isodow from x) = $4::int) as n
         from generate_series($2::date, $3::date, interval '1 day') d
        where extract(isodow from d) = $4::int
     )`
  const { rows: running } = await db.query(
    `with ${ENDS}, x as (
       select i.name, x.*, ($4::int is not null and x.basis = 'amount' and x.frequency in ('monthly', 'quarterly', 'yearly')) as split
         from overheads x
         join cost_items i on i.id = x.item_id and i.user_id = x.user_id
         left join cost_settings s on s.user_id = x.user_id
        where x.user_id = $1 and (i.category is distinct from 'labour' or coalesce(s.include_labour, false))
     )
     select name, sum(amount)::float8 as amount from (
       select name, case basis
                when 'estimate' then watts / 1000.0 * hours_per_day * price_per_kwh
                else amount / case frequency when 'daily' then 1 when 'weekly' then 7 when 'monthly' then 365.0 / 12
                                             when 'quarterly' then 365.0 / 4 when 'yearly' then 365 end
              end * greatest(0, least(coalesce(valid_to, $3::date), $3::date) - greatest(valid_from, $2::date) + 1) as amount
         from x where not split
       union all
       select name, amount / case frequency when 'monthly' then 1 when 'quarterly' then 3 else 12 end / n
         from x join ends on x.valid_from <= ends.e and (x.valid_to is null or x.valid_to >= ends.e) where split
     ) o group by name order by name`, [userId, from, to, weekEnd])
  const overheads = running.reduce((a, r) => a + r.amount, 0)
  const equipment = await one(
    `with ${ENDS}
     select case when $4::int is null then
              coalesce(sum(a.quantity * (a.price_each - a.resale_each) / (a.life_years * 365)
                           * greatest(0, least($3::date, a.purchased_on + (a.life_years * 365)::int - 1, coalesce(a.retired_on, $3::date))
                                         - greatest($2::date, a.purchased_on) + 1))
                       filter (where a.method = 'straight_line'), 0)
            else
              coalesce((select sum(s.quantity * (s.price_each - s.resale_each) / (s.life_years * 12) / ends.n)
                          from equipment_assets s join ends on s.purchased_on <= ends.month_end
                           and s.purchased_on + (s.life_years * 365)::int > ends.month_start and (s.retired_on is null or s.retired_on >= ends.e)
                         where s.user_id = $1 and s.method = 'straight_line'), 0)
            end::float8 as equipment_depreciation,
            coalesce(sum(a.quantity * a.price_each) filter (where a.method = 'expense_now' and a.purchased_on between $2::date and $3::date), 0)::float8 as equipment_expensed
       from equipment_assets a where a.user_id = $1`, weekEnd)

  const costs = consumables.consumables + packaging.packaging + trayDepreciation + overheads + equipment.equipment_depreciation + equipment.equipment_expensed
  return {
    from, to, days,
    revenue: sales.revenue, delivery_charges: sales.delivery_charges, orders: sales.orders, cash_received: cash.cash_received,
    costs: {
      consumables: consumables.consumables, seed: consumables.seed, consumables_wasted: consumables.consumables_wasted, tray_depreciation: trayDepreciation,
      packaging: packaging.packaging, running, overheads, equipment_depreciation: equipment.equipment_depreciation, equipment_expensed: equipment.equipment_expensed,
      total: costs,
    },
    profit: sales.revenue - costs,
    trays_ready: consumables.trays_ready, trays_harvested: trays.trays_harvested, trays_discarded: trays.trays_discarded,
    items_packed: packaging.packed,
    // Costs that could not be counted. Profit is overstated by that much.
    recipe_lines_missing_cost: consumables.recipe_lines_missing_cost, sowings_without_recipe: consumables.sowings_without_recipe,
    packaging_missing_price: packaging.missing_price, items_without_packaging: packaging.unpacked, sales_without_items: packaging.total_only,
  }
}

router.get('/profit', upToDate, async (req, res) => {
  let { from, to } = await periodRange(req.db, req.auth.userId, req.query)
  let weekEnd = null
  if (!req.query.from && !req.query.to && req.query.period === 'week') {      // the farm's own week, worked out as on the Money page
    weekEnd = weekEndDay(await loadSettings(req.db, req.auth.userId))
    to = endOfWeek(req.query.date ? date(req.query.date, 'date') : todayIso(), weekEnd)
    from = addDays(to, -6)
  }
  res.json({ ok: true, ...(await profit(req.db, req.auth.userId, from, to, { weekEnd })) })
})

/** Weeks added up. Cost and profit only when every one of them is counted, so a part-known month never looks like a profit. */
function total(month, weeks) {
  const known = weeks.length > 0 && weeks.every((w) => w.costs)
  const add = (of) => weeks.reduce((a, w) => a + of(w), 0)
  return {
    month, from: `${month}-01`, weeks: weeks.length, revenue: add((w) => w.revenue), orders: add((w) => w.orders),
    costs: known ? { total: add((w) => w.costs.total), consumables_wasted: add((w) => w.costs.consumables_wasted) } : null,
    profit: known ? add((w) => w.profit) : null,
  }
}

function firstCutOfWeek(start, settings, moves) {
  const cut = cuttingDays(settings)
  return Array.from({ length: 7 }, (_, i) => addDays(start, i))
    .find((d) => isCutDay(d, cut, moves)) ?? null
}

// Money uses calendar weeks. Hold back this week's sales until the first scheduled
// cut, including one-off moves and closures. Leave orders and payment dates alone.
async function moneyWindow(db, userId) {
  const today = todayIso(), monday = mondayOf(today)
  const settings = await loadSettings(db, userId)
  const moves = await loadMoves(db, userId, 'harvest')
  const firstHarvest = firstCutOfWeek(monday, settings, moves)
  const to = firstHarvest && firstHarvest <= today ? today : addDays(monday, -1)
  const { rows: [row] } = await db.query(
    `select least(min(coalesce(booked_on, delivery_date)), $2::date)::text as first
       from orders where user_id = $1 and status in ('confirmed', 'delivered')`, [userId, to])
  return { from: mondayOf(row.first), to, firstHarvest, settings }
}

// The last N farm weeks, oldest first, and the months they add up to. This week has the sales so far and the cost of all the
// trays that come ready in it. A month is the finished weeks that end in it. Weeks before costs are counted show sales only.
router.get('/profit/weeks', upToDate, async (req, res) => {
  const n = req.query.weeks ? int(req.query.weeks, 'weeks', { min: 1, max: 53 }) : 13
  const userId = req.auth.userId
  const today = todayIso()
  const money = req.query.money === '1' ? await moneyWindow(req.db, userId) : null
  const settings = money?.settings ?? await loadSettings(req.db, userId)
  const weekEnd = weekEndDay(settings)
  const { rows: [{ counted_from }] } = await req.db.query(
    `select coalesce((select counted_from from cost_settings where user_id = $1),
                     (select min(sown_on) from plantings where user_id = $1))::text as counted_from`, [userId])
  let last = endOfWeek(today, money ? 7 : weekEnd)
  // Home keeps the previous farm week in view until the first scheduled cut.
  if (!money && req.query.home === '1') {
    const moves = await loadMoves(req.db, userId, 'harvest')
    const firstCut = firstCutOfWeek(addDays(last, -6), settings, moves)
    if (!firstCut || firstCut > today) last = addDays(last, -7)
  }
  const weeks = []
  let first = addDays(last, -7 * n + 1)
  const salesOnly = new Map()
  if (money) {
    first = counted_from && counted_from < money.from ? mondayOf(counted_from) : money.from
    // Keep the comparison cards even for a brand new farm.
    if (first > addDays(last, -13)) first = addDays(last, -13)
    // Imported history can span years before costing began. Fetch it in one pass.
    const { rows } = await req.db.query(
      `select date_trunc('week', sales_date)::date::text as start, sum(total)::float8 as revenue, count(*)::int as orders
         from order_totals where user_id = $1 and status in ('confirmed','delivered')
          and sales_date <= $2::date and ($3::date is null or sales_date < $3::date)
        group by 1`, [userId, money.to, counted_from && mondayOf(counted_from)])
    for (const r of rows) salesOnly.set(r.start, r)
  }
  for (let start = first; start <= last; start = addDays(start, 7)) {
    const ends = addDays(start, 6)
    const to = ends < today ? ends : today
    const counted = counted_from != null && ends >= counted_from
    const p = money && !counted
      ? { from: start, revenue: 0, orders: 0, ...salesOnly.get(start) }
      : await profit(req.db, userId, start, ends, { weekEnd, salesTo: money && money.to < to ? money.to : to })
    weeks.push({ ...p, week_start: start, ends, to, complete: ends < today, ...(counted ? {} : { costs: null, profit: null }) })
  }
  // only months whose every week is in the list, plus this one
  const thisMonth = today.slice(0, 7)
  const months = [...new Set(weeks.map((w) => w.ends.slice(0, 7)))]
    .filter((m) => m <= thisMonth && (money || m === thisMonth || addDays(weeks[0].ends, -7).slice(0, 7) < m))
    .map((m) => total(m, weeks.filter((w) => w.complete && w.ends.startsWith(m))))
  res.json({ ok: true, counted_from, ...(money && { first_harvest: money.firstHarvest, sales_through: money.to }), weeks, months, month: months.find((m) => m.month === thisMonth) ?? total(thisMonth, []) })
})

// ---- weekly rota ---------------------------------------------------------------------------------------------------
// What is due each day of a week from the standing orders, and whether an order already exists for it.
router.get('/rota/week', async (req, res) => {
  const start = mondayOf(req.query.start ? date(req.query.start, 'start') : todayIso())
  const settings = await loadSettings(req.db, req.auth.userId)
  const out = []
  for (let i = 0; i < 7; i++) {
    const d = addDays(start, i)
    const { rows } = await req.db.query(
      `select r.customer_id, cu.name as customer_name, r.crop_id, c.name as crop_name, r.product_id, pr.name as product_name,
              coalesce(pr.name, c.name) as name, r.qty, r.unit,
              exists (select 1 from orders o where o.user_id = $1 and o.customer_id = r.customer_id and o.rota_date = $2::date and o.source = 'rota') as has_order
         from rota_due($2::date) r
         join customers cu on cu.id = r.customer_id and cu.user_id = $1
         left join crops c on c.id = r.crop_id
         left join products pr on pr.id = r.product_id and pr.user_id = $1
        order by cu.name, coalesce(pr.name, c.name)`, [req.auth.userId, d])
    out.push({ date: d, weekday: isoDow(d), lines: rows })
  }
  const weekNo = settings.rota_week1_start
    ? ((Math.floor(daysBetween(mondayOf(settings.rota_week1_start), start) / 7) % 2) + 2) % 2 === 0 ? 1 : 2
    : null
  res.json({ ok: true, start, rota_week: weekNo, needs_anchor: weekNo === null, days: out })
})

// What people owe you now: delivered (or due out today), or already invoiced. A standing order due next week is not a debt yet.
// ---- receivables ---------------------------------------------------------------------------------------------------
async function receivables(db, userId) {
  const { rows } = await db.query(
    `select t.order_id as id, t.customer_id, c.name as customer_name, t.delivery_date::text as delivery_date,
            (t.sales_date + coalesce(c.payment_days, 0))::text as due_on, o.invoice_ref, o.invoiced_on::text as invoiced_on,
            t.total::float8 as total, t.amount_paid::float8 as amount_paid, t.balance_owed::float8 as balance_owed
       from order_totals t
       join orders o on o.id = t.order_id and o.user_id = t.user_id
       join customers c on c.id = t.customer_id and c.user_id = t.user_id
      where t.user_id = $1 and t.balance_owed > 0.004 and (t.sales_date <= current_date or o.invoice_ref is not null)
      order by t.delivery_date`, [userId])
  const today = todayIso()
  return rows.map((r) => ({ ...r, days_overdue: Math.max(0, daysBetween(r.due_on, today)) }))
}
router.get('/receivables', upToDate, async (req, res) => {
  const items = await receivables(req.db, req.auth.userId)
  res.json({ ok: true, count: items.length, total_owed: items.reduce((a, r) => a + r.balance_owed, 0), items })
})

// ---- weekly sales --------------------------------------------------------------------------------------------------
// Newest week first. Defaults to the last 12 weeks. Each week has totals plus who bought and what sold. `from` is taken back to its Monday;
// nothing delivered after `to` is counted, so orders still to come this week are not sales yet.
// A 'receipt' line is a total with no item detail (imported history): it is money, but not a thing sold.
router.get('/sales/weekly', upToDate, async (req, res) => {
  const money = req.query.money === '1' ? await moneyWindow(req.db, req.auth.userId) : null
  const to = money?.to ?? (req.query.to ? date(req.query.to, 'to') : todayIso())
  const from = money?.from ?? (req.query.from ? date(req.query.from, 'from') : addDays(to, -83))
  if (from > to) throw new HttpError(400, 'from must not be after to.')
  if (!money && daysBetween(from, to) > 1100) throw new HttpError(400, 'Choose a range of three years or less.')
  const params = [req.auth.userId, mondayOf(from), to]
  const sold = `o.user_id = $1 and o.status in ('confirmed', 'delivered') and coalesce(o.booked_on, o.delivery_date) between $2::date and $3::date`
  const byThing = (key, join) => req.db.query(
    `select date_trunc('week', coalesce(o.booked_on, o.delivery_date))::date::text as week_start, ${key}, sum(l.qty_sold)::int as items_sold,
            sum(l.line_total)::float8 as revenue, count(distinct o.customer_id)::int as customers
       from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id ${join}
      where ${sold} and l.unit <> 'receipt'
      group by 1, 2, 3 order by 1 desc, revenue desc`, params)
  const [cust, crops, products] = await Promise.all([
    req.db.query(`select date_trunc('week', o.sales_date)::date::text as week_start, o.customer_id, c.name as customer_name, count(*)::int as orders,
                         coalesce(sum(u.items), 0)::int as items_sold, sum(o.lines_total)::float8 as lines_revenue,
                         sum(o.delivery_charge)::float8 as delivery_charges, sum(o.total)::float8 as revenue,
                         sum(o.amount_paid)::float8 as paid, sum(o.balance_owed)::float8 as balance_owed,
                         coalesce(sum(u.unitemised), 0)::float8 as unitemised_revenue
                    from order_totals o
                    join customers c on c.id = o.customer_id and c.user_id = o.user_id
                    left join lateral (select sum(qty_sold) filter (where unit <> 'receipt') as items, sum(line_total) filter (where unit = 'receipt') as unitemised
                                         from order_lines where order_id = o.order_id and user_id = o.user_id) u on true
                   where ${sold.replace('coalesce(o.booked_on, o.delivery_date)', 'o.sales_date')}
                   group by 1, 2, 3 order by 1 desc, revenue desc`, params),
    byThing('l.crop_id, cr.name as crop_name', 'join crops cr on cr.id = l.crop_id'),
    byThing('l.product_id, p.name as product_name', 'join products p on p.id = l.product_id and p.user_id = l.user_id'),
  ])
  const weeks = new Map()
  const week = (w) => weeks.get(w) ?? weeks.set(w, { week_start: w, orders: 0, items_sold: 0, revenue: 0, delivery_charges: 0, paid: 0, balance_owed: 0, unitemised_revenue: 0, customers: [], crops: [], products: [] }).get(w)
  for (const r of cust.rows) {
    const w = week(r.week_start)
    w.orders += r.orders; w.items_sold += r.items_sold; w.revenue += r.revenue; w.delivery_charges += r.delivery_charges; w.paid += r.paid; w.balance_owed += r.balance_owed
    w.unitemised_revenue += r.unitemised_revenue
    w.customers.push(r)
  }
  for (const r of crops.rows) week(r.week_start).crops.push(r)
  for (const r of products.rows) week(r.week_start).products.push(r)
  const list = [...weeks.values()]
  res.json({ ok: true, from, to, weeks: list, total_revenue: list.reduce((a, w) => a + w.revenue, 0) })
})

// ---- sales and profit by customer ----------------------------------------------------------------------------------
// One row per week and customer: revenue (sold lines + delivery charges), cost AS LOGGED on the order lines when they were added
// (order_lines.unit_cost; later price changes never touch it) and profit. Lines whose cost could not be worked out are counted
// in unpriced_lines: their cost is missing, so profit for that customer is overstated by that much. The page groups weeks into
// months / ranges itself, so changing the range there needs no new request.
router.get('/sales/customers', upToDate, async (req, res) => {
  const money = req.query.money === '1' ? await moneyWindow(req.db, req.auth.userId) : null
  const to = money?.to ?? (req.query.to ? date(req.query.to, 'to') : todayIso())
  const from = money?.from ?? (req.query.from ? date(req.query.from, 'from') : addDays(to, -(365 * 2)))
  if (from > to) throw new HttpError(400, 'from must not be after to.')
  if (!money && daysBetween(from, to) > 1100) throw new HttpError(400, 'Choose a range of three years or less.')
  const userId = req.auth.userId
  const firstDay = money ? 1 : (weekEndDay(await loadSettings(req.db, userId)) % 7) + 1        // weeks as on the profit chart
  const { rows } = await req.db.query(
    `with o as (
       select o.id, o.customer_id, o.delivery_charge,
              coalesce(o.booked_on, o.delivery_date) - ((extract(isodow from coalesce(o.booked_on, o.delivery_date))::int - $4::int + 7) % 7) as wk
         from orders o where o.user_id = $1 and o.status in ('confirmed', 'delivered') and coalesce(o.booked_on, o.delivery_date) between $2::date and $3::date
     ), l as (
       select o.customer_id, o.wk, sum(l.line_total) as lines_revenue, sum(l.line_cost) as cost,
              (count(*) filter (where l.unit_cost is null and l.qty_sold > 0))::int as unpriced
         from o join order_lines l on l.order_id = o.id and l.user_id = $1 group by 1, 2
     ), d as (
       select customer_id, wk, count(*)::int as orders, sum(delivery_charge) as delivery from o group by 1, 2
     )
     select d.wk::text as week_start, d.customer_id, c.name as customer_name, d.orders,
            (coalesce(l.lines_revenue, 0) + d.delivery)::float8 as revenue, coalesce(l.cost, 0)::float8 as cost,
            (coalesce(l.lines_revenue, 0) + d.delivery - coalesce(l.cost, 0))::float8 as profit, coalesce(l.unpriced, 0) as unpriced_lines
       from d join customers c on c.id = d.customer_id and c.user_id = $1
       left join l on l.customer_id = d.customer_id and l.wk = d.wk
      order by d.wk, c.name`, [userId, from, to, firstDay])
  res.json({ ok: true, from, to, count: rows.length, rows })
})

// ---- forecast ------------------------------------------------------------------------------------------------------
// How many trays to sow, and by when, to meet what you have promised (orders) and expect (standing orders not yet turned into orders).
//   grams of each crop per delivery day (needs.js) -> trays (your logged average yield, or your own estimate until a harvest has been weighed)
//   -> sow date = cutting day minus days to harvest (planting guide, else your logged average).
// Anything it cannot work out is listed under `missing` instead of being guessed. Trays already sown for it are subtracted.
export async function forecast(db, userId, from, to, { forBreak = null, includeUncovered = true, details = false, includePredictions = true, predictionStatus = null } = {}) {
  const now = todayIso()
  const settings = await loadSettings(db, userId)
  const expected = settings.forecast_enabled && includePredictions
    ? predictionStatus ?? await readPredictions(db, userId, await forecastSettings(db, userId, settings), now, from, to)
    : null
  const crops = await cropFacts(db, userId)
  const [{ needs, missing: gaps }, { rows: sown }, breaks] = await Promise.all([
    cropNeeds(db, userId, from, to, crops, { byCustomer: forBreak != null || details, details, swaps: true, predictions: expected?.rows }),
    db.query(
      `select p.crop_id, p.sown_on::text as sown_on, sum(p.trays - coalesce(h.t, 0) - coalesce(x.t, 0))::int as trays
         from plantings p
         left join (select planting_id, sum(trays) as t from harvests where user_id = $1 group by 1) h on h.planting_id = p.id
         left join (select planting_id, sum(trays) as t from discards where user_id = $1 group by 1) x on x.planting_id = p.id
        where p.user_id = $1 group by 1, 2`, [userId]),
    loadBreaks(db, userId),
  ])
  const unattended = breaks.filter((b) => b.unattended)
  const alreadySown = new Map(sown.map((s) => [`${s.crop_id}|${s.sown_on}`, s.trays]))
  const missing = { ...gaps, yield: [], days_to_harvest: [], rota_anchor: false }
  const note = (list, crop_id) => { if (!list.some((x) => x.crop_id === crop_id)) list.push({ crop_id, crop_name: crops.get(crop_id)?.name ?? `crop ${crop_id}` }) }

  // cut on the cutting day that serves the delivery; sow on the latest sowing day that has the trays ready for it (sowDayFor in harvestplan.js)
  const cut = cuttingDays(settings), ahead = cutsAhead(settings)
  const [sowMoves, cutMoves, { rows: changed }] = await Promise.all([
    loadMoves(db, userId, 'sow'), loadMoves(db, userId, 'harvest'),
    db.query('select crop_id, day::text as day, trays from sow_changes where user_id = $1', [userId]),
  ])
  const yours = new Map(changed.map((x) => [`${x.crop_id}|${x.day}`, x.trays]))
  // Check the cut the delivery would have needed before the empty farm moved it to an earlier day.
  const plannedCuts = unattended.length ? await loadMoves(db, userId, 'harvest', { ignoreUnattended: true }) : cutMoves
  const groups = new Map()
  const wanted = new Map()                       // crop -> everything it is needed for, by harvest day
  // Harvest days in a row (Wednesday, Thursday, Friday) are one run: a tray ready on the first of them is still good on the last, so
  // one batch covers every delivery cut in that run, sown for the first of those days that has an order.
  const runOf = (day) => { if (cut.length && cut.length < 7) while (cut.includes(isoDow(addDays(day, -1)))) day = addDays(day, -1); return day }
  const firstCut = new Map()
  for (const n of needs) {
    if (n.prediction) continue
    const c = cutFor(n.date, cut, ahead), k = `${n.crop_id}|${runOf(c)}`
    if (!firstCut.has(k) || c < firstCut.get(k)) firstCut.set(k, c)
  }
  const expectedCut = new Map(firstCut)
  for (const n of needs) {
    if (!n.prediction) continue
    const c = cutFor(n.date, cut, ahead), k = `${n.crop_id}|${runOf(c)}`
    if (!expectedCut.has(k) || c < expectedCut.get(k)) expectedCut.set(k, c)
  }
  const batchDay = (cid, delivery, predicted) => {
    const c = cutFor(delivery, cut, ahead)
    return (predicted ? expectedCut : firstCut).get(`${cid}|${runOf(c)}`) ?? c
  }
  for (const n of needs) {
    const { crop_id: cid, date: d, was, grams, customer_id, prediction, order_id } = n
    const days = crops.get(cid)?.days
    if (days == null) { note(missing.days_to_harvest, cid); continue }
    // in a mix, the quicker greens stop being predicted before the slow ones do; what you added yourself always counts
    if (prediction && !prediction.manual && d > cropThrough(settings, crops.get(cid), now)) continue
    const harvestBy = cutFor(d, cut, ahead, cutMoves)
    // the sowing day comes from your usual harvest days: moving a harvest for once does not move the sowing
    const sowDay = crops.get(cid)?.sow_day, planting = settings.planting_days ?? []
    const sowFor = (delivery) => sowDayFor(batchDay(cid, delivery, prediction), Math.round(days), { cut, sowDays: sowDay ? [sowDay] : planting, planting })
    let usual = sowFor(d)
    // an order moved a few days is still the same sowing, if that has been done (or it is too late for another)
    if (was && Math.abs(daysBetween(was, d)) <= 3 && (sowFor(was) <= now || usual <= now)) usual = sowFor(was)
    const sowBy = sowMoves.get(usual) ?? usual
    const gk = `${cid}|${sowBy}`
    const firstCutOn = cutDayOf(n, cut, ahead, plannedCuts, now)
    if (!groups.has(gk)) groups.set(gk, { firstCutOn, jobs: [], wants: [], item: { crop_id: cid, crop_name: crops.get(cid).name, sow_by: sowBy, plan_days: [], days_to_harvest: Math.round(days), grams_needed: 0, expected_grams: 0, deliveries: [] } })
    const batch = groups.get(gk), g = batch.item
    if (firstCutOn < batch.firstCutOn) batch.firstCutOn = firstCutOn
    if (forBreak && !prediction && d > forBreak.last_day) batch.jobs.push({ customer_id, date: d, crop_name: g.crop_name })
    if (!g.plan_days.includes(usual)) g.plan_days.push(usual)
    g.grams_needed += grams
    if (prediction) g.expected_grams += grams
    const withSpare = prediction ? grams * (1 + settings.forecast_margin / 100) : grams
    wanted.set(cid, [...(wanted.get(cid) ?? []), { harvest_by: harvestBy, grams: withSpare }])
    batch.wants.push({ harvest_by: harvestBy, grams: withSpare, mixed: n.mixed, shared: n.shared })
    g.deliveries.push({ date: d, harvest_by: harvestBy, grams,
      ...(prediction ? { prediction } : {}),
      ...(details && !prediction ? { customer_id, order_id: order_id ?? null } : {}) })
  }
  const cannot_grow = [], affectedDeliveries = []
  for (const [k, { firstCutOn, jobs, item: g }] of groups) {
    if (!unattended.some((b) => stopsGrowing(b, g.sow_by, firstCutOn))) continue
    cannot_grow.push({ crop_id: g.crop_id, crop_name: g.crop_name, sow_by: g.sow_by, deliveries: [...new Set(g.deliveries.map((d) => d.date))].sort() })
    if (forBreak && stopsGrowing(forBreak, g.sow_by, firstCutOn)) affectedDeliveries.push(...jobs)
    groups.delete(k)
  }
  // Trays already sown count towards the sowing they were meant for: first the same day, then what is left over (or sown on another day)
  // towards the nearest sowing of that crop that is still short and whose deliveries are cut while those trays are ready (harvestplan.js), so
  // one week's trays are never counted for the next. With no harvest week to go by: a sowing up to 3 days away, a day early or late is the same job.
  const weekly = cut.length > 0 && cut.length < 7
  const serves = (on, g) => {
    if (!weekly) return Math.abs(daysBetween(on, g.sow_by)) <= 3
    const w = cutWindow(on, addDays(on, g.days_to_harvest), cut, cutMoves)
    return g.deliveries.some((d) => d.harvest_by >= w.opens_on && d.harvest_by <= w.final_on)
  }
  const cover = new Map()
  const short = new Map()
  for (const [k, { item: g }] of groups) {
    const y = crops.get(g.crop_id).g_per_tray
    g.confirmed_trays = y ? traysFor(g.grams_needed - g.expected_grams, y) : null
    g.expected_trays = y ? traysFor(g.grams_needed, y) - g.confirmed_trays : null
    g.spare_trays = y ? traysFor(g.grams_needed + g.expected_grams * settings.forecast_margin / 100, y)
      - g.confirmed_trays - g.expected_trays : null
    g.planned_trays = y ? g.confirmed_trays + g.expected_trays + g.spare_trays : null
    // your own number for this sowing, if you changed it
    const set = g.plan_days.filter((d) => yours.has(`${g.crop_id}|${d}`))
    g.changed = y != null && set.length > 0
    g.trays_needed = g.changed ? set.reduce((a, d) => a + yours.get(`${g.crop_id}|${d}`), 0) : g.planned_trays
    const exact = Math.max(0, alreadySown.get(k) ?? 0)
    cover.set(k, exact)
    short.set(k, y ? Math.max(0, g.trays_needed - exact) : 0)
    if (y) alreadySown.set(k, Math.max(0, exact - g.trays_needed))
  }
  for (const [k, spare] of [...alreadySown].sort((a, b) => a[0].localeCompare(b[0]))) {
    const [cid, on] = k.split('|')
    let left = Math.max(0, spare)
    const near = [...groups.entries()].filter(([gk, { item: g, firstCutOn }]) => gk !== k && g.crop_id === Number(cid) && serves(on, g)
      && !unattended.some((b) => stopsGrowing(b, on, firstCutOn)))
      .sort((a, b) => Math.abs(daysBetween(on, a[1].item.sow_by)) - Math.abs(daysBetween(on, b[1].item.sow_by)) || a[1].item.sow_by.localeCompare(b[1].item.sow_by))
    for (const [gk] of near) {
      const take = Math.min(left, short.get(gk))
      if (take > 0) { cover.set(gk, cover.get(gk) + take); short.set(gk, short.get(gk) - take); left -= take }
    }
  }
  const inTime = (g) => !weekly || g.sow_by >= now || g.changed
    || g.deliveries.some((d) => d.harvest_by >= cutWindow(now, addDays(now, g.days_to_harvest), cut, cutMoves).opens_on)
  // Once its sowing day has passed, a crop that is still short is not simply sown again: spare trays of a crop in the same mixes make it up first
  // (swaps.js), and a sowing that could not be ready for any of its deliveries is not asked for. Your own number for a sowing always stands.
  const late = [...groups.values()].filter(({ item: g }) => g.sow_by < now && !g.changed && g.trays_needed > cover.get(`${g.crop_id}|${g.sow_by}`))
    .map((x) => ({ ...x, open: inTime(x.item) && daysBetween(x.item.sow_by, now) <= 3 }))           // open = it would still be asked for: those come first
    .sort((a, b) => b.open - a.open || a.item.sow_by.localeCompare(b.item.sow_by) || a.item.crop_id - b.item.crop_id)
  const swapped = new Map()
  if (late.some(({ wants }) => wants.some((w) => w.mixed > 0))) {
    const spareFor = spareTrays({ sowings: (await onTheShelf(db, userId)).sowings, wanted, crops, weekdays: cut.length > 0 })
    for (const { item: g, wants, open } of late) {
      const y = crops.get(g.crop_id).g_per_tray, have = cover.get(`${g.crop_id}|${g.sow_by}`)
      const short = wants.reduce((a, w) => a + w.grams, 0) - have * y
      if (!(short > 0)) continue
      const found = spareFor(wants, have * y, short), still = traysFor(Math.max(0, found.short), y), saved = g.trays_needed - have - still
      if (!(saved > 0) || (!open && still > 0)) continue               // just as many trays to sow, or a sowing long missed that this would not put right
      found.keep()
      swapped.set(g, { trays: saved, with: found.swaps.map((s) => ({ ...s, grams: Math.round(s.grams) })), or: found.or })
    }
  }
  const items = []
  for (const { item: g } of groups.values()) {
    const y = crops.get(g.crop_id).g_per_tray
    if (!y) { note(missing.yield, g.crop_id); items.push({ ...g, yield_g_per_tray: null, yield_estimated: false, already_sown: 0, trays_to_sow: null }); continue }
    const have = cover.get(`${g.crop_id}|${g.sow_by}`)
    const swap = swapped.get(g), short = Math.max(0, g.trays_needed - have - (swap?.trays ?? 0))
    const remaining = inTime(g) ? short : 0
    const confirmed = Math.min(remaining, Math.max(0, g.confirmed_trays - have))
    const expectedToSow = Math.min(remaining - confirmed, Math.max(0, g.confirmed_trays + g.expected_trays - have - confirmed))
    const spare = g.expected_grams > 0 ? remaining - confirmed - expectedToSow : 0
    items.push({ ...g, yield_g_per_tray: y, yield_estimated: crops.get(g.crop_id).estimated, already_sown: have, trays_to_sow: remaining,
      ...(swap ? { swap } : {}), ...(short > remaining ? { too_late_trays: short } : {}),
      confirmed_to_sow: remaining - expectedToSow - spare, expected_to_sow: expectedToSow, spare_to_sow: spare })
  }
  items.sort((a, b) => a.sow_by.localeCompare(b.sow_by) || a.crop_name.localeCompare(b.crop_name))
  cannot_grow.sort((a, b) => a.sow_by.localeCompare(b.sow_by) || a.crop_name.localeCompare(b.crop_name))
  for (const i of items) if (breakOn(breaks, 'sowing', i.sow_by)) i.closed = true          // you said no sowing that day: move it, or sow anyway
  if (!settings.rota_week1_start) {
    const { rows: [{ n }] } = await db.query(`select count(*)::int as n from customer_rota where user_id = $1 and cycle <> 'every'`, [userId])
    missing.rota_anchor = n > 0
  }
  // an order the spare trays make up is not one that nothing sown can cover
  const madeUp = (u) => items.some((i) => i.swap && !i.trays_to_sow && !i.too_late_trays && i.crop_id === u.crop_id && i.deliveries.some((d) => d.harvest_by === u.cut_on))
  return {
    from, to, items, cannot_grow, missing, complete: Object.values(missing).every((v) => (Array.isArray(v) ? v.length === 0 : !v)),
    ...(forBreak ? { affectedDeliveries } : {}),
    ...(details && expected ? { prediction_status: { state: expected.state, last_updated: expected.last_updated } } : {}),
    uncovered: includeUncovered && from <= now && now <= to ? (await uncovered(db, userId, now, breaks)).filter((u) => !madeUp(u)) : [],
  }
}

router.get('/forecast', upToDate, async (req, res) => {
  const from = req.query.from ? date(req.query.from, 'from') : todayIso()
  const to = req.query.to ? date(req.query.to, 'to') : addDays(from, 13)
  if (to < from) throw new HttpError(400, 'to cannot be before from.')
  if (daysBetween(from, to) > 62) throw new HttpError(400, 'Forecast at most 62 days at a time.')
  res.json({ ok: true, ...(await forecast(req.db, req.auth.userId, from, to, { details: req.query.details === '1' })) })
})

// ---- harvest plan --------------------------------------------------------------------------------------------------
// What to cut on each cutting day, and from which sowings (harvestplan.js). It starts today: a `from` before that is taken as today.
router.get('/harvest-plan', upToDate, async (req, res) => {
  const today = todayIso()
  const asked = req.query.from ? date(req.query.from, 'from') : today
  const from = asked < today ? today : asked
  const to = req.query.to ? date(req.query.to, 'to') : addDays(from, 13)
  if (to < from) throw new HttpError(400, 'to cannot be before from, or before today.')
  if (daysBetween(from, to) > 30 || daysBetween(today, to) > 366) throw new HttpError(400, 'The harvest plan covers at most 31 days at a time.')
  res.json({ ok: true, ...(await harvestPlan(req.db, req.auth.userId, from, to)) })
})

// ---- reminders -----------------------------------------------------------------------------------------------------
// Everything due in the next N days (default 7): sowing, harvesting, deliveries, and unpaid invoices.
router.get('/reminders', upToDate, async (req, res) => {
  const n = req.query.days ? int(req.query.days, 'days', { min: 1, max: 60 }) : 7
  const today = todayIso()
  const to = addDays(today, n)
  const userId = req.auth.userId

  const fc = await forecast(req.db, userId, today, addDays(to, 60))   // sowing dates fall before delivery dates, so look further ahead
  const sow = fc.items.filter((i) => i.trays_to_sow > 0 && i.sow_by <= to)
    .map((i) => ({ crop_id: i.crop_id, crop_name: i.crop_name, sow_by: i.sow_by, trays_to_sow: i.trays_to_sow, overdue: i.sow_by < today }))

  const harvest = (await onTheShelf(req.db, userId)).sowings.filter((p) => p.opens_on <= to)
    .map((p) => ({ planting_id: p.planting_id, crop_id: p.crop_id, crop_name: p.crop_name, sown_on: p.sown_on, expected_harvest_on: p.expected_harvest_on,
      opens_on: p.opens_on, final_on: p.final_on, trays_remaining: p.left, overdue: p.final_on < today }))
    .sort((a, b) => a.opens_on.localeCompare(b.opens_on) || a.crop_name.localeCompare(b.crop_name) || a.sown_on.localeCompare(b.sown_on) || a.planting_id - b.planting_id)

  const { rows: deliveries } = await req.db.query(
    `select o.id, o.customer_id, c.name as customer_name, o.delivery_date::text as delivery_date, o.status, o.source
       from orders o join customers c on c.id = o.customer_id and c.user_id = o.user_id
      where o.user_id = $1 and o.status in ('draft', 'confirmed') and not o.shop_left and o.delivery_date <= $2::date
      order by o.delivery_date, c.name`, [userId, to])

  const unpaid = (await receivables(req.db, userId)).filter((r) => r.due_on <= to)
  res.json({ ok: true, from: today, to, sow, harvest, deliveries, unpaid })
})
