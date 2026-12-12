import { breakOn, loadBreaks } from '../breaks.js'
import { addDays, daysApart, isoDow } from '../dates.js'

export const horizon = (settings, days) => settings.forecast_days ?? Math.min(42, Math.max(21, (days ?? 14) + 7))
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
        and (prompt_slot is not null or path like '/customers/%' or path like '/plans/%')
      order by path limit 100`, [userId]) : []
  const reminders = available.reminders ? await queryRows(db,
    `select text, starts_on::text, ends_on::text from agent_reminders where user_id = $1 and not ended_early
       and ends_on >= $2::date and starts_on <= $3::date order by starts_on, id limit 50`, [userId, from, through]) : []
  return { pages, reminders }
}

export async function currentInputs(db, userId, settings, from, through) {
  const [customers, products, breaks, real, edits, absences] = await Promise.all([
    queryRows(db, `select id, name, terms, order_pattern, customer_type from customers
      where user_id = $1 and active and stage = 'customer' order by id`, [userId]),
    queryRows(db, `select p.id, p.name, p.only_for from products p
      where p.user_id = $1 and p.active and not p.one_off and exists (
        select 1 from product_crops pc join crops c on c.id = pc.crop_id
          where pc.user_id = p.user_id and pc.product_id = p.id
          group by pc.product_id having bool_and(not c.is_mix or exists (
            select 1 from mix_components m where m.user_id = pc.user_id and m.mix_crop_id = pc.crop_id)))
      order by p.id`, [userId]),
    loadBreaks(db, userId),
    queryRows(db, `select o.id, o.customer_id, o.delivery_date::text, o.source,
       array_agg(distinct l.product_id) filter (where l.product_id is not null and l.unit <> 'receipt') as products,
       jsonb_agg(jsonb_build_array(l.product_id, l.qty_ordered) order by l.id) filter (where l.unit <> 'receipt') as items
      from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
      where o.user_id = $1 and not o.is_estimate and o.shop_bill_for is null
       and (o.status in ('confirmed', 'delivered') or (o.status = 'draft' and (o.shop_stock or o.delivery_date >= $4::date)))
       and o.delivery_date between $2::date and $3::date
       and coalesce(o.notes, '') not like 'Historic shop stock record%'
      group by o.id having bool_or(l.unit <> 'receipt') order by o.delivery_date, o.id`, [userId, addDays(from, -3), addDays(through, 3), from]),
    queryRows(db, `select customer_id, product_id, delivery_date::text, qty
       from planting_forecast_edits where user_id = $1 and delivery_date between $2::date and $3::date
       order by delivery_date, customer_id, product_id`, [userId, addDays(from, -3), addDays(through, 3)]),
    queryRows(db, `select customer_id, first_day::text, last_day::text, true as delivering
      from planting_forecast_absences where user_id=$1 and last_day >= $2::date and first_day <= $3::date
      order by customer_id, first_day, last_day`, [userId, from, through]),
  ])
  return { customers, products, breaks: [...breaks, ...absences].filter((b) => b.last_day >= from && b.first_day <= through), real, edits, delivery_days: settings.delivery_days }
}

// Orders that show what a customer really took. The later checks count unplanned orders only; the forecast's own history
// (`standing: true`) counts standing orders too, so a regular customer can be predicted from them.
export async function observedOrders(db, userId, from, through, { standing = false } = {}) {
  return queryRows(db, `select o.id, o.customer_id, o.delivery_date::text, l.product_id,
    case when c.terms = 'sale_and_return' then l.shop_sold else coalesce(l.qty_delivered, l.qty_ordered) end as qty
   from orders o join customers c on c.id = o.customer_id and c.user_id = o.user_id
   join order_lines l on l.order_id = o.id and l.user_id = o.user_id
   where o.user_id = $1 and o.delivery_date between $2::date and $3::date and not o.is_estimate
     and o.shop_bill_for is null and l.product_id is not null and l.unit <> 'receipt'
     and ((c.terms <> 'sale_and_return' and o.status = 'delivered' and ($4 or o.source = 'ad_hoc'))
       or (c.terms = 'sale_and_return' and o.status <> 'cancelled' and (o.shop_left or o.notes like 'Historic shop stock record%')
           and l.shop_sold between 0 and coalesce(l.qty_delivered, l.qty_ordered)))
   order by o.delivery_date, o.id, l.product_id`, [userId, from, through, standing])
}

export async function evidencePack(db, userId, settings, from, through) {
  const [pack, history, memo, profile, checks, cadence] = await Promise.all([
    currentInputs(db, userId, settings, from, through),
    observedOrders(db, userId, FIRST_DAY, addDays(from, -1), { standing: true }),       // every order on record, not just recent ones
    forecastMemory(db, userId, from, through),
    queryRows(db, 'select left(ai_notes, 3000) as notes from farm_profile where user_id = $1', [userId]),
    queryRows(db, `select sow_on::text, actual->'customers' as customers from planting_forecast_checks
      where user_id = $1 and checked_at is not null order by sow_on desc limit 56`, [userId]),
    queryRows(db, `select o.customer_id, o.delivery_date::text as day,
           bool_or(o.date_verified or o.import_ref is null) as verified
      from orders o join customers c on c.id=o.customer_id and c.user_id=o.user_id
      where o.user_id=$1 and c.active and c.stage='customer' and c.terms <> 'sale_and_return'
        and o.status='delivered' and not o.is_estimate
        and o.shop_bill_for is null and o.delivery_date between $2::date and $3::date
      group by o.customer_id, o.delivery_date order by o.delivery_date`, [userId, FIRST_DAY, addDays(from, -1)]),
  ])
  for (const customer of pack.customers) {
    const records = history.filter((row) => row.customer_id === customer.id)
    const observedDates = [...new Set(records.map((row) => row.delivery_date))]
    const chronology = cadence.filter((row) => row.customer_id === customer.id)
    const dates = customer.terms === 'sale_and_return' ? observedDates : chronology.filter((row) => row.verified).map((row) => row.day)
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
    const rows = customer.history.filter((row) => row[3] > 0 && weeks.includes(weekOf(row[1])))
    customer.recent = {
      weeks_looked_at: weeks.length,
      weeks_they_ordered: new Set(rows.map((row) => weekOf(row[1]))).size,
      products: [...new Set(rows.map((row) => row[2]))].map((product_id) => {
        const of = rows.filter((row) => row[2] === product_id), qty = of.map((row) => row[3]).sort((a, b) => a - b)
        return { product_id, orders: of.length, usual_qty: qty[Math.floor(qty.length / 2)], units_per_week: Math.round(10 * qty.reduce((a, b) => a + b, 0) / weeks.length) / 10 }
      }),
    }
  }
  const lessons = pack.customers.flatMap((customer) => {
    const results = checks.flatMap((check) => (check.customers ?? []).filter((row) => row.customer_id === customer.id))
    const over = results.filter((row) => row.expected > row.actual).length
    return over >= 3 ? [{ customer_id: customer.id, note: 'Expected quantities exceeded observed quantities in ' + over + ' of ' + results.length + ' recent sowing checks.' }] : []
  })
  return { ...pack, from, through, unrecorded_weeks: unrecorded.map((r) => r.week_of), ...memo, notes: profile[0]?.notes ?? null, lessons }
}

export const replacedByReal = (pack, p) => pack.real.some((order) => sameDelivery(order, p)
  && (order.source !== 'rota' || order.products?.includes(p.product_id)))

export const eligibleItem = (pack, p) => pack.customers.some((c) => c.id === p.customer_id) &&
  pack.products.some((product) => product.id === p.product_id && (product.only_for == null || product.only_for === p.customer_id))
