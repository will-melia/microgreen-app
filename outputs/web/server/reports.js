import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { date, int } from './input.js'
import { loadSettings } from './settings.js'
import { harvestDue } from './autoharvest.js'

// Read-only reports built from the other tables: profit, forecast, reminders, weekly rota, receivables. All per user (req.db).
export const router = Router()
router.use(scoped)

// ---- small date helpers (ISO 'YYYY-MM-DD' strings, UTC, so there are no timezone surprises) ----------------------------
const todayIso = () => new Date().toISOString().slice(0, 10)
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const isoDow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1          // 1 = Monday ... 7 = Sunday
const mondayOf = (iso) => addDays(iso, 1 - isoDow(iso))
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000)

// ---- profit --------------------------------------------------------------------------------------------------------
// Profit = sales - costs for a period. Sales are confirmed/delivered orders by delivery date (including delivery charges).
// Costs: the consumables and tray depreciation of every tray harvested or thrown away in the period (so failed trays cost
// you too), priced at what the items cost on that day; plus overheads and equipment for the days in the period.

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
        `select least((select min(delivery_date) from orders where user_id = $1), (select min(harvested_on) from harvests where user_id = $1),
                      (select min(purchased_on) from equipment_assets where user_id = $1))::text as first`, [userId])
      return { from: r.first ?? todayIso(), to: todayIso() }
    }
    default: throw new HttpError(400, 'period must be day, week, month, year or all.')
  }
}

export async function profit(db, userId, from, to) {
  if (to < from) throw new HttpError(400, 'to cannot be before from.')
  if (daysBetween(from, to) > 3660) throw new HttpError(400, 'Choose a period of up to 10 years.')
  const days = daysBetween(from, to) + 1
  const one = async (sql) => (await db.query(sql, [userId, from, to])).rows[0]

  const sales = await one(
    `select coalesce(sum(total), 0)::float8 as revenue, coalesce(sum(delivery_charge), 0)::float8 as delivery_charges, count(*)::int as orders
       from order_totals where user_id = $1 and status in ('confirmed', 'delivered') and delivery_date between $2::date and $3::date`)
  const cash = await one(`select coalesce(sum(amount), 0)::float8 as cash_received from order_payments where user_id = $1 and paid_on between $2::date and $3::date`)

  // every tray that left the shelves in the period: harvested or discarded
  const consumables = await one(
    `with events as (
       select planting_id, harvested_on as on_date, trays, 'harvested' as kind from harvests where user_id = $1 and harvested_on between $2::date and $3::date
       union all
       select planting_id, discarded_on, trays, 'discarded' from discards where user_id = $1 and discarded_on between $2::date and $3::date
     ), lines as (
       select e.kind, e.trays, p.crop_id, r.item_id,
              case when r.from_planting_guide then coalesce(p.seed_g_per_tray, sb.seed_g_per_tray, g.seed_g_per_tray) else r.qty_per_tray end as qty,
              item_unit_cost_asof(r.item_id, e.on_date) as unit_cost
         from events e
         join plantings p on p.id = e.planting_id and p.user_id = $1
         join recipe_lines r on r.crop_id = p.crop_id and r.user_id = $1          -- the recipe that applied on the day, not today's
                            and (r.valid_from is null or r.valid_from <= e.on_date) and (r.valid_to is null or r.valid_to >= e.on_date)
         left join planting_guide g on g.crop_id = p.crop_id and g.user_id = $1
         left join seed_batches sb on sb.id = p.seed_batch_id and sb.user_id = $1
     )
     select coalesce(sum(trays * qty * unit_cost), 0)::float8 as consumables,
            coalesce(sum(trays * qty * unit_cost) filter (where kind = 'discarded'), 0)::float8 as consumables_wasted,
            count(*) filter (where qty is null or unit_cost is null)::int as recipe_lines_missing_cost
       from lines`)
  const trays = await one(
    `select coalesce((select sum(trays) from harvests where user_id = $1 and harvested_on between $2::date and $3::date), 0)::int as trays_harvested,
            coalesce((select sum(trays) from discards where user_id = $1 and discarded_on between $2::date and $3::date), 0)::int as trays_discarded`)
  const perUseRate = (await db.query(
    `select coalesce(sum((price_each - resale_each) / life_uses), 0)::float8 as r from equipment_assets
      where user_id = $1 and method = 'per_use' and purchased_on <= $3::date and (retired_on is null or retired_on >= $2::date)`, [userId, from, to])).rows[0].r
  const trayDepreciation = perUseRate * (trays.trays_harvested + trays.trays_discarded)

  const overheads = await one(
    `with o as (
       select case x.basis
                when 'estimate' then x.watts / 1000.0 * x.hours_per_day * x.price_per_kwh
                else x.amount / case x.frequency when 'daily' then 1 when 'weekly' then 7 when 'monthly' then 365.0 / 12
                                                 when 'quarterly' then 365.0 / 4 when 'yearly' then 365 end
              end as per_day,
              greatest(0, least(coalesce(x.valid_to, $3::date), $3::date) - greatest(x.valid_from, $2::date) + 1) as days
         from overheads x
         join cost_items i on i.id = x.item_id and i.user_id = x.user_id
         left join cost_settings s on s.user_id = x.user_id
        where x.user_id = $1 and (i.category is distinct from 'labour' or coalesce(s.include_labour, false))
     )
     select coalesce(sum(per_day * days), 0)::float8 as overheads from o`)
  const equipment = await one(
    `select coalesce(sum(a.quantity * (a.price_each - a.resale_each) / (a.life_years * 365)
                         * greatest(0, least($3::date, a.purchased_on + (a.life_years * 365)::int - 1, coalesce(a.retired_on, $3::date))
                                       - greatest($2::date, a.purchased_on) + 1))
                     filter (where a.method = 'straight_line'), 0)::float8 as equipment_depreciation,
            coalesce(sum(a.quantity * a.price_each) filter (where a.method = 'expense_now' and a.purchased_on between $2::date and $3::date), 0)::float8 as equipment_expensed
       from equipment_assets a where a.user_id = $1`)

  const costs = consumables.consumables + trayDepreciation + overheads.overheads + equipment.equipment_depreciation + equipment.equipment_expensed
  return {
    from, to, days,
    revenue: sales.revenue, delivery_charges: sales.delivery_charges, orders: sales.orders, cash_received: cash.cash_received,
    costs: {
      consumables: consumables.consumables, consumables_wasted: consumables.consumables_wasted, tray_depreciation: trayDepreciation,
      overheads: overheads.overheads, equipment_depreciation: equipment.equipment_depreciation, equipment_expensed: equipment.equipment_expensed,
      total: costs,
    },
    profit: sales.revenue - costs,
    trays_harvested: trays.trays_harvested, trays_discarded: trays.trays_discarded,
    // Costs that could not be priced (a recipe line with no purchase or no quantity). Profit is overstated by that much.
    recipe_lines_missing_cost: consumables.recipe_lines_missing_cost,
  }
}

router.get('/profit', harvestDue, async (req, res) => {
  const { from, to } = await periodRange(req.db, req.auth.userId, req.query)
  res.json({ ok: true, ...(await profit(req.db, req.auth.userId, from, to)) })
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

// ---- receivables ---------------------------------------------------------------------------------------------------
async function receivables(db, userId) {
  const { rows } = await db.query(
    `select t.order_id as id, t.customer_id, c.name as customer_name, t.delivery_date::text as delivery_date,
            (t.delivery_date + coalesce(c.payment_days, 0))::text as due_on, o.invoice_ref, o.invoiced_on::text as invoiced_on,
            t.total::float8 as total, t.amount_paid::float8 as amount_paid, t.balance_owed::float8 as balance_owed
       from order_totals t
       join orders o on o.id = t.order_id and o.user_id = t.user_id
       join customers c on c.id = t.customer_id and c.user_id = t.user_id
      where t.user_id = $1 and t.balance_owed > 0.004
      order by t.delivery_date`, [userId])
  const today = todayIso()
  return rows.map((r) => ({ ...r, days_overdue: Math.max(0, daysBetween(r.due_on, today)) }))
}
router.get('/receivables', async (req, res) => {
  const items = await receivables(req.db, req.auth.userId)
  res.json({ ok: true, count: items.length, total_owed: items.reduce((a, r) => a + r.balance_owed, 0), items })
})

// ---- weekly sales --------------------------------------------------------------------------------------------------
// Newest week first. Defaults to the last 12 weeks. Each week has totals plus who bought and what sold.
router.get('/sales/weekly', async (req, res) => {
  const to = req.query.to ? date(req.query.to, 'to') : todayIso()
  const from = req.query.from ? date(req.query.from, 'from') : addDays(to, -83)
  if (from > to) throw new HttpError(400, 'from must not be after to.')
  if (daysBetween(from, to) > 1100) throw new HttpError(400, 'Choose a range of three years or less.')
  const [cust, crops, products] = await Promise.all([
    req.db.query(`select week_start::text, customer_id, customer_name, orders, items_sold, lines_revenue::float8, delivery_charges::float8,
                         revenue::float8, paid::float8, balance_owed::float8
                    from weekly_sales where week_start >= date_trunc('week', $1::date)::date and week_start <= $2::date
                   order by week_start desc, revenue desc`, [from, to]),
    req.db.query(`select week_start::text, crop_id, crop_name, items_sold, revenue::float8, customers
                    from weekly_sales_by_crop where week_start >= date_trunc('week', $1::date)::date and week_start <= $2::date
                   order by week_start desc, revenue desc`, [from, to]),
    req.db.query(`select week_start::text, product_id, product_name, items_sold, revenue::float8, customers
                    from weekly_sales_by_product where week_start >= date_trunc('week', $1::date)::date and week_start <= $2::date
                   order by week_start desc, revenue desc`, [from, to]),
  ])
  const weeks = new Map()
  const week = (w) => weeks.get(w) ?? weeks.set(w, { week_start: w, orders: 0, items_sold: 0, revenue: 0, delivery_charges: 0, paid: 0, balance_owed: 0, customers: [], crops: [], products: [] }).get(w)
  for (const r of cust.rows) {
    const w = week(r.week_start)
    w.orders += r.orders; w.items_sold += r.items_sold; w.revenue += r.revenue; w.delivery_charges += r.delivery_charges; w.paid += r.paid; w.balance_owed += r.balance_owed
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
router.get('/sales/customers', async (req, res) => {
  const to = req.query.to ? date(req.query.to, 'to') : todayIso()
  const from = req.query.from ? date(req.query.from, 'from') : addDays(to, -(365 * 2))
  if (from > to) throw new HttpError(400, 'from must not be after to.')
  if (daysBetween(from, to) > 1100) throw new HttpError(400, 'Choose a range of three years or less.')
  const userId = req.auth.userId
  const { rows } = await req.db.query(
    `with o as (
       select o.id, o.customer_id, date_trunc('week', o.delivery_date)::date as wk, o.delivery_charge
         from orders o where o.user_id = $1 and o.status in ('confirmed', 'delivered') and o.delivery_date between $2::date and $3::date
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
      order by d.wk, c.name`, [userId, from, to])
  res.json({ ok: true, from, to, count: rows.length, rows })
})

// ---- forecast ------------------------------------------------------------------------------------------------------
// How many trays to sow, and by when, to meet what you have promised (orders) and expect (standing orders not yet turned into orders).
//   units ordered -> grams (a product's own crop grams, else pack_weights for older crop lines) -> split mixes into their crops (mix_components) -> trays (your logged average yield)
//   -> sow date = harvest date minus days to harvest (planting guide, else your logged average).
// Anything it cannot work out is listed under `missing` instead of being guessed. Trays already sown on that sow date are subtracted.
export async function forecast(db, userId, from, to) {
  const settings = await loadSettings(db, userId)
  const { rows: orderDemand } = await db.query(
    `select o.delivery_date::text as d, l.crop_id, l.product_id, l.unit, sum(l.qty_ordered)::int as qty
       from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
      where o.user_id = $1 and o.status in ('draft', 'confirmed', 'delivered') and o.delivery_date between $2::date and $3::date
      group by 1, 2, 3, 4`, [userId, from, to])
  const { rows: rotaDemand } = await db.query(
    `select g.d::date::text as d, r.crop_id, r.product_id, r.unit, sum(r.qty)::int as qty
       from generate_series($2::date, $3::date, interval '1 day') as g(d)
       cross join lateral rota_due(g.d::date) r
      where not exists (select 1 from orders o where o.user_id = $1 and o.customer_id = r.customer_id
                           and o.rota_date = g.d::date and o.source = 'rota')
      group by 1, 2, 3, 4`, [userId, from, to])
  const demand = [...orderDemand, ...rotaDemand]

  const [crops, packs, stats, guide, mixes, sown, prodCrops, prods] = (await Promise.all([
    db.query('select id, name, is_mix from crops'),
    db.query('select crop_id, unit, grams::float8 as grams from pack_weights where user_id = $1', [userId]),
    db.query('select crop_id, avg_yield_g_per_tray::float8 as y, avg_days_to_harvest::float8 as days from user_crop_stats where user_id = $1', [userId]),
    db.query('select crop_id, days_to_harvest::float8 as days from planting_guide where user_id = $1 and days_to_harvest is not null', [userId]),
    db.query('select mix_crop_id, component_crop_id, share_pct::float8 as pct from mix_components where user_id = $1', [userId]),
    db.query(
      `select p.crop_id, p.sown_on::text as sown_on, sum(p.trays - coalesce(h.t, 0) - coalesce(x.t, 0))::int as trays
         from plantings p
         left join (select planting_id, sum(trays) as t from harvests where user_id = $1 group by 1) h on h.planting_id = p.id
         left join (select planting_id, sum(trays) as t from discards where user_id = $1 group by 1) x on x.planting_id = p.id
        where p.user_id = $1 group by 1, 2`, [userId]),
    db.query('select product_id, crop_id, grams::float8 as grams from product_crops where user_id = $1', [userId]),
    db.query('select id, name from products where user_id = $1', [userId]),
  ])).map((r) => r.rows)
  const prodCropsOf = new Map()
  for (const pc of prodCrops) { if (!prodCropsOf.has(pc.product_id)) prodCropsOf.set(pc.product_id, []); prodCropsOf.get(pc.product_id).push(pc) }
  const prodName = new Map(prods.map((p) => [p.id, p.name]))
  const cropById = new Map(crops.map((c) => [c.id, c]))
  const packOf = new Map(packs.map((p) => [`${p.crop_id}|${p.unit}`, p.grams]))
  const yieldOf = new Map(stats.map((s) => [s.crop_id, s]))
  const daysOf = new Map(guide.map((g) => [g.crop_id, g.days]))
  const mixOf = new Map()
  for (const m of mixes) { if (!mixOf.has(m.mix_crop_id)) mixOf.set(m.mix_crop_id, []); mixOf.get(m.mix_crop_id).push(m) }
  const alreadySown = new Map(sown.map((s) => [`${s.crop_id}|${s.sown_on}`, s.trays]))

  const missing = { pack_weights: [], product_crops: [], mix_components: [], yield: [], days_to_harvest: [], rota_anchor: false }
  const note = (list, key, v) => { if (!list.some((x) => x.key === key)) list.push({ key, ...v }) }
  const name = (cid) => cropById.get(cid)?.name ?? `crop ${cid}`

  // grams needed per (crop, delivery date)
  const need = new Map()
  const addNeed = (cid, d, g) => { const k = `${cid}|${d}`; need.set(k, (need.get(k) ?? 0) + g) }
  const addCropGrams = (cid, d, grams) => {                    // a mix crop is split into its component crops
    if (cropById.get(cid)?.is_mix) {
      const parts = mixOf.get(cid)
      if (!parts?.length) { note(missing.mix_components, String(cid), { crop_id: cid, crop_name: name(cid) }); return }
      for (const p of parts) addNeed(p.component_crop_id, d, grams * p.pct / 100)
    } else addNeed(cid, d, grams)
  }
  for (const r of demand) {
    if (r.product_id != null) {                                // a product: its own recipe says how many grams of each crop
      const parts = prodCropsOf.get(r.product_id)
      if (!parts?.length) { note(missing.product_crops, String(r.product_id), { product_id: r.product_id, product_name: prodName.get(r.product_id) ?? `product ${r.product_id}` }); continue }
      for (const pc of parts) addCropGrams(pc.crop_id, r.d, pc.grams * r.qty)
      continue
    }
    const g = packOf.get(`${r.crop_id}|${r.unit}`)
    if (g == null) { note(missing.pack_weights, `${r.crop_id}|${r.unit}`, { crop_id: r.crop_id, crop_name: name(r.crop_id), unit: r.unit }); continue }
    addCropGrams(r.crop_id, r.d, g * r.qty)
  }

  // harvest on the latest harvest day on/before delivery; sow on the latest planting day on/before harvest - days
  const latestOnOrBefore = (iso, weekdays) => {
    if (!weekdays?.length) return iso
    for (let i = 0; i < 7; i++) { const d = addDays(iso, -i); if (weekdays.includes(isoDow(d))) return d }
    return iso
  }
  const groups = new Map()
  for (const [k, grams] of need) {
    const [cidS, d] = k.split('|'); const cid = Number(cidS)
    const days = daysOf.get(cid) ?? (yieldOf.get(cid)?.days != null ? Math.ceil(yieldOf.get(cid).days) : null)
    if (days == null) { note(missing.days_to_harvest, String(cid), { crop_id: cid, crop_name: name(cid) }); continue }
    const harvestBy = latestOnOrBefore(d, settings.harvest_days)
    const sowBy = latestOnOrBefore(addDays(harvestBy, -Math.round(days)), settings.planting_days)
    const gk = `${cid}|${sowBy}`
    if (!groups.has(gk)) groups.set(gk, { crop_id: cid, crop_name: name(cid), sow_by: sowBy, days_to_harvest: Math.round(days), grams_needed: 0, deliveries: [] })
    const g = groups.get(gk)
    g.grams_needed += grams
    g.deliveries.push({ date: d, harvest_by: harvestBy, grams })
  }
  const items = []
  for (const g of groups.values()) {
    const y = yieldOf.get(g.crop_id)?.y
    if (!y) { note(missing.yield, String(g.crop_id), { crop_id: g.crop_id, crop_name: g.crop_name }); items.push({ ...g, yield_g_per_tray: null, trays_needed: null, already_sown: 0, trays_to_sow: null }); continue }
    const needed = Math.ceil(g.grams_needed / y - 1e-9)
    const have = Math.max(0, alreadySown.get(`${g.crop_id}|${g.sow_by}`) ?? 0)
    items.push({ ...g, yield_g_per_tray: y, trays_needed: needed, already_sown: have, trays_to_sow: Math.max(0, needed - have) })
  }
  items.sort((a, b) => a.sow_by.localeCompare(b.sow_by) || a.crop_name.localeCompare(b.crop_name))
  if (!settings.rota_week1_start) {
    const { rows: [{ n }] } = await db.query(`select count(*)::int as n from customer_rota where user_id = $1 and cycle <> 'every'`, [userId])
    missing.rota_anchor = n > 0
  }
  for (const k of ['pack_weights', 'product_crops', 'mix_components', 'yield', 'days_to_harvest']) missing[k] = missing[k].map((x) => { const r = { ...x }; delete r.key; return r })
  return { from, to, items, missing, complete: Object.values(missing).every((v) => (Array.isArray(v) ? v.length === 0 : !v)) }
}

router.get('/forecast', harvestDue, async (req, res) => {
  const from = req.query.from ? date(req.query.from, 'from') : todayIso()
  const to = req.query.to ? date(req.query.to, 'to') : addDays(from, 13)
  if (to < from) throw new HttpError(400, 'to cannot be before from.')
  if (daysBetween(from, to) > 62) throw new HttpError(400, 'Forecast at most 62 days at a time.')
  res.json({ ok: true, ...(await forecast(req.db, req.auth.userId, from, to)) })
})

// ---- reminders -----------------------------------------------------------------------------------------------------
// Everything due in the next N days (default 7): sowing, harvesting, deliveries, and unpaid invoices.
router.get('/reminders', harvestDue, async (req, res) => {
  const n = req.query.days ? int(req.query.days, 'days', { min: 1, max: 60 }) : 7
  const today = todayIso()
  const to = addDays(today, n)
  const userId = req.auth.userId

  const fc = await forecast(req.db, userId, today, addDays(to, 60))   // sowing dates fall before delivery dates, so look further ahead
  const sow = fc.items.filter((i) => i.trays_to_sow > 0 && i.sow_by <= to)
    .map((i) => ({ crop_id: i.crop_id, crop_name: i.crop_name, sow_by: i.sow_by, trays_to_sow: i.trays_to_sow, overdue: i.sow_by < today }))

  const { rows: harvest } = await req.db.query(
    `select p.id as planting_id, p.crop_id, c.name as crop_name, p.sown_on::text as sown_on,
            (p.sown_on + g.days_to_harvest::int)::text as expected_harvest_on,
            (p.trays - coalesce(h.t, 0) - coalesce(x.t, 0))::int as trays_remaining,
            (p.sown_on + g.days_to_harvest::int) < $2::date as overdue
       from plantings p
       join crops c on c.id = p.crop_id
       join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id and g.days_to_harvest is not null
       left join (select planting_id, sum(trays) as t from harvests where user_id = $1 group by 1) h on h.planting_id = p.id
       left join (select planting_id, sum(trays) as t from discards where user_id = $1 group by 1) x on x.planting_id = p.id
      where p.user_id = $1 and p.trays - coalesce(h.t, 0) - coalesce(x.t, 0) > 0 and (p.sown_on + g.days_to_harvest::int) <= $3::date
      order by 5, c.name`, [userId, today, to])

  const { rows: deliveries } = await req.db.query(
    `select o.id, o.customer_id, c.name as customer_name, o.delivery_date::text as delivery_date, o.status, o.source
       from orders o join customers c on c.id = o.customer_id and c.user_id = o.user_id
      where o.user_id = $1 and o.status in ('draft', 'confirmed') and o.delivery_date <= $2::date
      order by o.delivery_date, c.name`, [userId, to])

  const unpaid = (await receivables(req.db, userId)).filter((r) => r.due_on <= to)
  res.json({ ok: true, from: today, to, sow, harvest, deliveries, unpaid })
})
