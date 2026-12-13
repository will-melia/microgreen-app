import { crmCycle, recurringSlots, visitPattern } from './cadence.js'
import { comparison, scheduled } from './outlook.js'
import { breakOn, loadBreaks } from '../breaks.js'
import { addDays, daysApart, isoDow } from '../dates.js'

export const SOW_AHEAD = 10                 // the forecast is for what to sow in the next this many days, today included

/**
 * The last delivery day predicted for one crop (`{ days, sow_day }`): its last sowing day in the next SOW_AHEAD days plus its growing days,
 * rounded out to the end of that harvest week (Monday to Sunday). So a quick crop is predicted less far ahead than a slow one.
 */
export function cropThrough(settings, crop, today) {
  const any = [1, 2, 3, 4, 5, 6, 7]
  const delivers = [settings.delivery_days, settings.harvest_days, any].find((d) => d?.length)
  const sowDays = crop.sow_day ? [crop.sow_day] : settings.planting_days?.length ? settings.planting_days : any
  let sow = addDays(today, SOW_AHEAD - 1)
  while (!sowDays.includes(isoDow(sow))) sow = addDays(sow, -1)
  let day = addDays(sow, Math.round(crop.days))
  while (!delivers.includes(isoDow(day))) day = addDays(day, 1)
  return addDays(day, 7 - isoDow(day))
}
/** A prediction goes where the farm has taken that day's standing deliveries: at Christmas, Friday's round may go out on Wednesday. */
export function onMovedDay(pack, p) {
  const move = pack.moves?.find((m) => m.from_day === p.delivery_date)
  return move ? { ...p, delivery_date: move.to_day } : p
}
/** A standing order already says what they will have, so it is not predicted: all of it for a standing customer, those products for a mixed one. */
export function covered(pack, p) {
  const c = pack.customers.find((x) => x.id === p.customer_id)
  return Boolean(c?.standing?.length) && (c.order_pattern === 'standing' || c.standing.some((line) => line.product_id === p.product_id || line.product_id == null))
}
export const predictionKey = (p) => [p.customer_id, p.product_id, p.delivery_date].join('|')
export const sameDelivery = (a, b) => a.customer_id === b.customer_id && Math.abs(daysApart(a.delivery_date, b.delivery_date)) <= 3
export const blockedDay = (pack, p) => (pack.delivery_days.length && !pack.delivery_days.includes(isoDow(p.delivery_date)))
  || Boolean(breakOn(pack.breaks, 'delivering', p.delivery_date, p.customer_id))

const FIRST_DAY = '2000-01-01'
const queryRows = async (db, sql, params) => (await db.query(sql, params)).rows

export async function forecastMemory(db, userId, from, through) {
  const [available] = await queryRows(db, "select to_regclass('agent_files') is not null as pages, to_regclass('agent_reminders') is not null as reminders", [])
  const pages = available.pages ? await queryRows(db,
    `select path, title, left(coalesce(nullif(prompt_text, ''), content), 1700) as note
       from agent_files where user_id = $1 and status = 'live'
      order by (path like '/forecast/%') desc, (prompt_slot is not null) desc, updated_at desc limit 100`, [userId]) : []
  const reminders = available.reminders ? await queryRows(db,
    `select text, starts_on::text, ends_on::text from agent_reminders where user_id = $1 and not ended_early
       and ends_on >= $2::date and starts_on <= $3::date order by starts_on, id limit 50`, [userId, from, through]) : []
  return { pages, reminders }
}

export async function currentInputs(db, userId, settings, from, through) {
  const [customers, products, breaks, orders, edits, absences, standing, moves] = await Promise.all([
    queryRows(db, `select id, name, terms, order_pattern, customer_type,
      array(select weekday from run_stops s where s.user_id=$1 and s.customer_id=customers.id order by weekday) as route_days from customers
      where user_id = $1 and active and stage = 'customer' order by id`, [userId]),
    queryRows(db, `select p.id, p.name, p.only_for from products p
      where p.user_id = $1 and p.active and not p.one_off and exists (
        select 1 from product_crops pc join crops c on c.id = pc.crop_id
          where pc.user_id = p.user_id and pc.product_id = p.id
          group by pc.product_id having bool_and(not c.is_mix or exists (
            select 1 from mix_components m where m.user_id = pc.user_id and m.mix_crop_id = pc.crop_id)))
      order by p.id`, [userId]),
    loadBreaks(db, userId),
    queryRows(db, `select o.id, o.customer_id, o.delivery_date::text, o.source, o.status = 'cancelled' as cancelled,
       jsonb_agg(distinct l.product_id order by l.product_id) filter (where l.product_id is not null and l.unit <> 'receipt') as products,
       jsonb_agg(jsonb_build_array(l.product_id, l.qty_ordered) order by l.id) filter (where l.unit <> 'receipt') as items
      from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
      where o.user_id = $1 and (not o.is_estimate or o.status = 'cancelled') and o.shop_bill_for is null
       and (o.status in ('confirmed', 'delivered', 'cancelled') or (o.status = 'draft' and (o.shop_stock or o.delivery_date >= $4::date)))
       and o.delivery_date between $2::date and $3::date
       and coalesce(o.notes, '') not like 'Historic shop stock record%'
      group by o.id having bool_or(l.unit <> 'receipt') order by o.delivery_date, o.id`, [userId, addDays(from, -3), addDays(through, 3), from]),
    queryRows(db, `select customer_id, product_id, delivery_date::text, qty
       from planting_forecast_edits where user_id = $1 and delivery_date between $2::date and $3::date
       order by delivery_date, customer_id, product_id`, [userId, addDays(from, -3), addDays(through, 3)]),
    queryRows(db, `select customer_id, first_day::text, last_day::text, true as delivering
      from planting_forecast_absences where user_id=$1 and last_day >= $2::date and first_day <= $3::date
      order by customer_id, first_day, last_day`, [userId, from, through]),
    queryRows(db, `select r.customer_id, r.product_id, p.name as product_name, r.weekday, r.cycle, r.qty
       from customer_rota r left join products p on p.id = r.product_id and p.user_id = r.user_id
      where r.user_id = $1 and (r.valid_to is null or r.valid_to >= $2::date) order by r.customer_id, r.weekday`, [userId, from]),
    // a day counts as moved only when every standing delivery due on it, two or more, now goes on one other day
    queryRows(db, `select rota_date::text as from_day, min(delivery_date)::text as to_day from orders
      where user_id = $1 and source = 'rota' and status <> 'cancelled' and rota_date between $2::date and $3::date
      group by rota_date having count(*) >= 2 and min(delivery_date) = max(delivery_date) and min(delivery_date) <> rota_date
      order by rota_date`, [userId, from, through]),
  ])
  for (const c of customers) c.standing = standing.filter((line) => line.customer_id === c.id).map(({ customer_id: _customer, ...line }) => line)
  const real = orders.filter((o) => !o.cancelled)
  const cancellations = orders.filter((o) => o.cancelled).map(({ customer_id, delivery_date, products }) => ({ customer_id, delivery_date, products }))
  return { customers, products, cancellations, breaks: [...breaks, ...absences].filter((b) => b.last_day >= from && b.first_day <= through), real, edits, moves, delivery_days: settings.delivery_days }
}

// Orders that show what a customer really took. The later checks count unplanned orders only; the forecast's own history
// (`standing: true`) counts standing orders too, so a regular customer can be predicted from them.
export async function observedOrders(db, userId, from, through, { standing = false } = {}) {
  return queryRows(db, `select o.id, o.customer_id, o.delivery_date::text, l.product_id,
    case when c.terms = 'sale_and_return' then l.shop_sold else l.qty_sold end as qty
   from orders o join customers c on c.id = o.customer_id and c.user_id = o.user_id
   join order_lines l on l.order_id = o.id and l.user_id = o.user_id
   where o.user_id = $1 and o.delivery_date between $2::date and $3::date and not o.is_estimate
     and o.shop_bill_for is null and l.product_id is not null and l.unit <> 'receipt'
     and ((c.terms <> 'sale_and_return' and o.status = 'delivered' and ($4 or o.source = 'ad_hoc'))
       or (c.terms = 'sale_and_return' and o.status <> 'cancelled' and (o.shop_left or o.notes like 'Historic shop stock record%')
           and l.shop_sold between 0 and coalesce(l.qty_delivered, l.qty_ordered)))
   order by o.delivery_date, o.id, l.product_id`, [userId, from, through, standing])
}

// Six complete accounting weeks, plus the current week separately. Match Money's
// sales date and include delivery charges. Only count completed sales. Shop bills
// already contain the sold units, so only use a drop's count if it has no bill.
export async function customerSales(db, userId, today, currency, customers) {
  const monday = addDays(today, 1 - isoDow(today))
  const weeks = Array.from({ length: 6 }, (_, i) => addDays(monday, (i - 6) * 7))
  const rows = await queryRows(db, `with sold as (
    select date_trunc('week', t.sales_date)::date as week_of, t.customer_id, t.sales_date, t.order_id,
      case when t.status = 'delivered' and not o.shop_stock then
        case when o.is_estimate then items.receipt else t.total end end as revenue,
      case when o.is_estimate then null
           when o.shop_stock or t.status = 'draft' then items.counted
           else items.units end as units
    from order_totals t join orders o on o.user_id = t.user_id and o.id = t.order_id
    join lateral (
      select sum(l.qty_sold) filter (where l.unit <> 'receipt') as units,
        sum(l.line_total) filter (where l.unit = 'receipt') as receipt,
        sum(l.shop_sold) filter (where l.unit <> 'receipt'
          and l.shop_sold between 0 and coalesce(l.qty_delivered, l.qty_ordered)) as counted
      from order_lines l where l.user_id = t.user_id and l.order_id = t.order_id
    ) items on true
    where t.user_id = $1 and t.sales_date between $2::date and $3::date and t.delivery_date <= $3::date
      and ((t.status = 'delivered' and not o.shop_stock)
        or (t.status in ('draft','delivered') and (o.shop_left or o.notes like 'Historic shop stock record%')
          and not exists (select 1 from orders bill where bill.user_id = o.user_id
            and bill.shop_bill_for = o.id and bill.status = 'delivered' and bill.delivery_date <= $3::date)))
  )
  select s.week_of::text, s.customer_id, c.name, round(sum(s.revenue), 2)::float8 as revenue,
    sum(s.units)::int as known_units,
    case when grouping(s.customer_id)=0 then jsonb_agg(jsonb_build_array(s.sales_date, s.revenue, s.units)
      order by s.sales_date, s.order_id) end as sales
  from sold s join customers c on c.user_id = $1 and c.id = s.customer_id
  where s.revenue is not null or s.units is not null
  group by grouping sets ((s.week_of, s.customer_id, c.name), (s.week_of))
  order by s.week_of, s.customer_id`, [userId, weeks[0], today])

  // A null cell is a missing record. Within a recorded week either measurement
  // can be unknown independently, and a verified zero stays zero.
  const empty = () => ({ weekly: weeks.map(() => null), week_to_date: [null, null] })
  const farm = empty()
  const byId = new Map(customers.map(({ id, name, customer_type }) => [id, { customer_id: id, name, customer_type, ...empty() }]))
  for (const { customer_id, name, week_of, revenue, known_units, sales } of rows) {
    // Keep sales from customers who have since been paused in farm comparisons.
    if (customer_id != null && !byId.has(customer_id)) byId.set(customer_id, { customer_id, name, ...empty() })
    const entry = customer_id == null ? farm : byId.get(customer_id)
    if (sales) (entry.sales ??= []).push(...sales)
    const pair = [revenue, known_units]
    if (week_of === monday) entry.week_to_date = pair
    else entry.weekly[weeks.indexOf(week_of)] = pair
  }
  return { currency, week_starts: weeks, current_week: { from: monday, through: today },
    columns: ['revenue', 'known_units'], sale_columns: ['sales_date', 'revenue', 'known_units'], farm, customers: [...byId.values()] }
}

/** The sales graph, all of it, by week, and how each coming week went in earlier years against the weeks just before it. */
export async function salesTrend(db, userId, from, through) {
  const weekly = await queryRows(db, `select week_start::text as week_of, round(sum(revenue))::int as gbp from weekly_sales
     where user_id = $1 and week_start < date_trunc('week', $2::date) group by 1 order by 1`, [userId, from])
  const sold = new Map(weekly.map((w) => [w.week_of, w.gbp]))
  const monday = (day) => addDays(day, 1 - isoDow(day))
  const season = []
  for (let week = monday(from); week <= through; week = addDays(week, 7)) {
    const earlier = [1, 2, 3].map((years) => {
      const then = addDays(week, -364 * years)
      const before = weekly.filter((w) => w.week_of < then && w.week_of >= addDays(then, -70)).slice(-6)
      const typical = before.length ? Math.round(before.reduce((n, w) => n + w.gbp, 0) / before.length) : null
      const gbp = sold.get(then) ?? null
      return { week_of: then, gbp, typical_weeks_before: typical, times_typical: gbp != null && typical ? Math.round(100 * gbp / typical) / 100 : null }
    }).filter((e) => weekly.length && e.week_of >= weekly[0].week_of)
    season.push({ coming_week_of: week, earlier_years: earlier })
  }
  return { weekly_gbp: weekly.map((w) => [w.week_of, w.gbp]), season }
}

// Compare recorded weeks within each calendar month. Missing weeks are unknown,
// and revenue can indicate direction only, never a product quantity.
export function seasonalSales(rows, from, through) {
  const months = new Map()
  for (const { month, weeks, average } of rows) months.set(month, { weeks, average })
  const result = []
  for (let start = from.slice(0, 7) + '-01'; start <= through; start = addDays(start, 32).slice(0, 7) + '-01') {
    const lastYear = (Number(start.slice(0, 4)) - 1) + start.slice(4)
    const then = months.get(lastYear.slice(0, 7)), before = months.get(addDays(lastYear, -1).slice(0, 7))
    if (then?.weeks >= 3 && before?.weeks >= 3 && before.average > 0) {
      result.push({ month: start.slice(0, 7), last_year_gbp_per_week: then.average, previous_month_gbp_per_week: before.average,
        weeks: then.weeks, previous_weeks: before.weeks, change_percent: Math.round(100 * (then.average / before.average - 1)) })
    }
  }
  return result
}

export async function evidencePack(db, userId, settings, from, through) {
  const [pack, history, memo, profile, checks, monthly, cadence, crm] = await Promise.all([
    currentInputs(db, userId, settings, from, through),
    observedOrders(db, userId, FIRST_DAY, addDays(from, -1), { standing: true }),       // every order on record, not just recent ones
    forecastMemory(db, userId, from, through),
    queryRows(db, 'select left(ai_notes, 3000) as notes from farm_profile where user_id = $1', [userId]),
    queryRows(db, `select sow_on::text, actual->'customers' as customers from planting_forecast_checks
      where user_id = $1 and checked_at is not null order by sow_on desc limit 56`, [userId]),
    queryRows(db, `select customer_id, to_char(week_start, 'YYYY-MM') as month, count(*)::int as weeks,
       round(avg(revenue), 2)::float8 as average from weekly_sales
       where user_id=$1 and week_start >= date_trunc('month', $2::date) - interval '13 months'
         and week_start < date_trunc('week', $2::date)
       group by 1, 2 order by 1, 2`, [userId, from]),
    queryRows(db, `select o.customer_id, o.delivery_date::text as day,
           bool_or(o.date_verified or o.import_ref is null) as verified
      from orders o join customers c on c.id=o.customer_id and c.user_id=o.user_id
      where o.user_id=$1 and c.active and c.stage='customer' and c.terms <> 'sale_and_return'
        and o.status='delivered' and not o.is_estimate
        and o.shop_bill_for is null and o.delivery_date between $2::date and $3::date
      group by o.customer_id, o.delivery_date order by o.delivery_date`, [userId, FIRST_DAY, addDays(from, -1)]),
    queryRows(db, `select id, notes, delivery_notes from customers
      where user_id=$1 and active and stage='customer'`, [userId]),
  ])
  const signals = new Map(crm.map((c) => [c.id, crmCycle([c.notes, c.delivery_notes].join('|'))]))
  for (const customer of pack.customers) {
    const records = history.filter((row) => row.customer_id === customer.id)
    const observedDates = [...new Set(records.map((row) => row.delivery_date))]
    const chronology = cadence.filter((row) => row.customer_id === customer.id)
    const dates = customer.terms === 'sale_and_return' ? observedDates : chronology.filter((row) => row.verified).map((row) => row.day)
    customer.crm_interval_days = signals.get(customer.id)
    customer.seasonal_sales = seasonalSales(monthly.filter((r) => r.customer_id === customer.id), from, through)
    customer.history = records.map((row) => [row.id, row.delivery_date, row.product_id, row.qty])
    customer.last_order = dates.at(-1) ?? null
    if (chronology.length) {
      customer.unverified_sale_days = chronology.filter((row) => !row.verified).map((row) => row.day)
    }
    customer.gaps_days = dates.slice(1).map((day, i) => daysApart(dates[i], day))
    customer.weekdays = dates.reduce((counts, day) => { counts[isoDow(day) - 1]++; return counts }, [0, 0, 0, 0, 0, 0, 0])
  }
  // whole weeks with nothing recorded for anyone: a hole in the records, not every customer stopping at once
  const unrecorded = await queryRows(db, `select w::date::text as week_of
      from generate_series(date_trunc('week', $2::date - 365), date_trunc('week', $2::date) - interval '1 week', interval '1 week') as w
     where w >= (select date_trunc('week', min(delivery_date)) from orders where user_id = $1)
       and not exists (select 1 from orders o where o.user_id = $1 and o.delivery_date >= w::date and o.delivery_date < w::date + 7)
     order by 1`, [userId, from])
  // the simple sums, done here so the model does not have to: what each customer took over the last eight weeks that have records
  const gap = new Set(unrecorded.map((r) => r.week_of))
  const weeks = []
  for (let w = addDays(from, 1 - isoDow(from) - 7); weeks.length < 8 && w > addDays(from, -200); w = addDays(w, -7)) if (!gap.has(w)) weeks.push(w)
  const weekOf = (day) => addDays(day, 1 - isoDow(day))
  for (const customer of pack.customers) {
    // Include this partial week once this customer has actually taken a delivery.
    const recentWeeks = customer.history.some((row) => row[3] > 0 && weekOf(row[1]) === weekOf(from))
      ? [weekOf(from), ...weeks.slice(0, 7)] : weeks
    const rows = customer.history.filter((row) => row[3] > 0 && recentWeeks.includes(weekOf(row[1])))
    customer.recent = {
      weeks_looked_at: weeks.length,
      weeks_they_ordered: new Set(rows.map((row) => weekOf(row[1]))).size,
      products: [...new Set(rows.map((row) => row[2]))].map((product_id) => {
        const of = rows.filter((row) => row[2] === product_id), qty = of.map((row) => row[3]).sort((a, b) => a - b)
        const middle = Math.floor(qty.length / 2)
        const latest_units = of.slice(-4).map((row) => row[3])
        return { product_id, orders: of.length, latest_units,
          latest_average: Math.round(10 * latest_units.reduce((a, b) => a + b, 0) / latest_units.length) / 10,
          usual_qty: (qty[middle] + qty[Math.floor((qty.length - 1) / 2)]) / 2, units_per_week: Math.round(10 * qty.reduce((a, b) => a + b, 0) / weeks.length) / 10 }
      }),
    }
  }
  const lessons = pack.customers.flatMap((customer) => {
    const results = checks.flatMap((check) => (check.customers ?? []).filter((row) => row.customer_id === customer.id))
    const over = results.filter((row) => row.expected > row.actual).length
    return over >= 3 ? [{ customer_id: customer.id, note: 'Expected quantities exceeded observed quantities in ' + over + ' of ' + results.length + ' recent sowing checks.' }] : []
  })
  const unrecorded_weeks = unrecorded.map((r) => r.week_of)
  const schedule = { ...pack, from, through, unrecorded_weeks }
  for (const c of pack.customers) {
    const visits = cadence.filter((row) => row.customer_id === c.id).map((row) => row.day)
    c.visit_pattern = visitPattern(visits.length ? { ...c, visit_days: visits } : c, schedule)
    c.recurring = recurringSlots(c, schedule)
  }
  const calendar = await scheduled(db, userId, from, through)
  memo.pages = memo.pages.filter((p) => /^\/(forecast|customers)\//.test(p.path))
  const sales = await salesTrend(db, userId, from, through)
  sales.by_customer = await customerSales(db, userId, from, settings.currency, pack.customers)
  sales.baseline = comparison(sales.by_customer)
  return { ...pack, calendar, sales, from, through, unrecorded_weeks, ...memo, notes: profile[0]?.notes ?? null, lessons }
}

// Match the same delivery window as real orders and edits. A cancellation only vetoes its own lines.
export const cancelledItem = (pack, p) => pack.cancellations?.some((o) => sameDelivery(o, p) && o.products?.includes(p.product_id))

export const replacedByReal = (pack, p) => pack.real.some((order) => sameDelivery(order, p)
  && (order.source !== 'rota' || order.products?.includes(p.product_id)))

export const eligibleItem = (pack, p) => pack.customers.some((c) => c.id === p.customer_id) &&
  pack.products.some((product) => product.id === p.product_id && (product.only_for == null || product.only_for === p.customer_id))
