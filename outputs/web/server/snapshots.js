// Cost snapshots: work out what a tray / a unit sold cost on a given day, so it can be stored WITH the planting or order line
// and never change when prices, recipes or products change later (db/11_cost_snapshots.sql locks the stored number).
//
//   tray cost  = ingredients in the recipe that applied that day, priced as at that day (item_unit_cost_asof)
//              + per-use tray wear + a share of that day's overheads (spread over trays sown per day in the 28 days before)
//   unit cost  = tray cost / grams per tray (your logged yield) x grams in one unit (pack weight); mixes are weighted by their parts
//
// Nothing is guessed: anything that cannot be priced is listed under `missing` and the number stays null.

import { todayIso } from './dates.js'
const round4 = (n) => (n == null ? null : Math.round(n * 10000) / 10000)

/** Cost of one tray of a crop on `asOf` (a YYYY-MM-DD string). `seed` overrides the guide's seed g/tray (a planting's own rate). */
export async function trayCostAsOf(c, userId, cropId, asOf, { seed = null } = {}) {
  const { rows: lines } = await c.query(
    `select i.name as item, i.category,
            case when r.from_planting_guide then coalesce($4::numeric, g.seed_g_per_tray) else r.qty_per_tray end::float8 as qty,
            item_unit_cost_asof(r.item_id, $3::date)::float8 as unit_cost
       from recipe_lines r
       join cost_items i on i.id = r.item_id and i.user_id = r.user_id
       left join planting_guide g on g.crop_id = r.crop_id and g.user_id = r.user_id
      where r.user_id = $1 and r.crop_id = $2
        and (r.valid_from is null or r.valid_from <= $3::date) and (r.valid_to is null or r.valid_to >= $3::date)
      order by i.name`, [userId, cropId, asOf, seed])
  const missing = []
  const detail = lines.map((l) => {
    const cost = l.qty != null && l.unit_cost != null ? l.qty * l.unit_cost : null
    if (cost == null) missing.push(`${l.item}: ${l.qty == null ? 'no quantity' : 'no purchase price'}`)
    return { item: l.item, category: l.category, qty: l.qty, unit_cost: l.unit_cost, cost }
  })
  if (!lines.length) missing.push('no recipe for this crop on that day')
  const consumables = detail.reduce((a, l) => a + (l.cost ?? 0), 0)

  const { rows: [d] } = await c.query(
    `select coalesce((select sum((price_each - resale_each) / life_uses) from equipment_assets
                       where user_id = $1 and method = 'per_use' and purchased_on <= $2::date and (retired_on is null or retired_on >= $2::date)), 0)::float8 as depreciation,
            coalesce((select sum(per_day) from (
                select case x.basis when 'estimate' then x.watts / 1000.0 * x.hours_per_day * x.price_per_kwh
                         else x.amount / case x.frequency when 'daily' then 1 when 'weekly' then 7 when 'monthly' then 365.0 / 12
                                                          when 'quarterly' then 365.0 / 4 when 'yearly' then 365 end end as per_day
                  from overheads x
                  join cost_items i on i.id = x.item_id and i.user_id = x.user_id
                  left join cost_settings s on s.user_id = x.user_id
                 where x.user_id = $1 and x.valid_from <= $2::date and (x.valid_to is null or x.valid_to >= $2::date)
                   and (i.category is distinct from 'labour' or coalesce(s.include_labour, false))
                union all
                select a.quantity * (a.price_each - a.resale_each) / (a.life_years * 365)
                  from equipment_assets a
                 where a.user_id = $1 and a.method = 'straight_line' and a.purchased_on <= $2::date
                   and (a.retired_on is null or a.retired_on >= $2::date) and a.purchased_on + (a.life_years * 365)::int >= $2::date
              ) o), 0)::float8 as overhead_per_day,
            coalesce((select sum(trays) from plantings where user_id = $1 and sown_on > $2::date - 28 and sown_on <= $2::date), 0)::float8 / 28 as trays_per_day`,
    [userId, asOf])
  const overhead = d.trays_per_day > 0 ? d.overhead_per_day / d.trays_per_day : null
  return {
    as_of: asOf, consumables, depreciation: d.depreciation, overhead: overhead ?? 0, overhead_known: overhead != null || d.overhead_per_day === 0,
    total: missing.length ? null : consumables + d.depreciation + (overhead ?? 0), lines: detail, missing,
  }
}

/** Grams per tray you got up to `asOf` (all your harvests of that crop on or before the day; else all-time). */
async function yieldAsOf(c, userId, cropId, asOf) {
  const q = (cond) => c.query(
    `select (sum(h.yield_g) / nullif(sum(coalesce(h.weighed_trays, h.trays)), 0))::float8 as y from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
      where h.user_id = $1 and p.crop_id = $2 and h.yield_g is not null ${cond}`, cond ? [userId, cropId, asOf] : [userId, cropId])
  const upTo = (await q('and h.harvested_on <= $3::date')).rows[0].y
  if (upTo) return { g: upTo, source: 'harvests to that day' }
  const all = (await q('')).rows[0].y
  return all ? { g: all, source: 'later harvests (none before that day)' } : { g: null, source: null }
}

/** Cost per gram of one (non-mix) crop on `asOf`, with its working. */
async function costPerGram(c, userId, cropId, asOf, memo) {
  const k = `${cropId}|${asOf}`
  if (memo.has(k)) return memo.get(k)
  const [tray, y, { rows: [crop] }] = await Promise.all([
    trayCostAsOf(c, userId, cropId, asOf), yieldAsOf(c, userId, cropId, asOf), c.query('select name from crops where id = $1', [cropId])])
  const missing = [...tray.missing]
  if (!y.g) missing.push('no harvest logged yet, so grams per tray is unknown')
  const out = {
    crop_id: cropId, crop_name: crop?.name ?? `crop ${cropId}`, tray, yield_g_per_tray: y.g, yield_source: y.source,
    per_g: tray.total != null && y.g ? tray.total / y.g : null, missing,
  }
  memo.set(k, out)
  return out
}

/**
 * Cost of ONE unit sold (a punnet...) of a crop on `asOf`, with the full working. unit_cost is null when anything is missing.
 * `memo` lets one request reuse the per-crop work across many lines.
 */
export async function unitCostAsOf(c, userId, cropId, unit, asOf, memo = new Map()) {
  const { rows: [crop] } = await c.query('select name, is_mix from crops where id = $1', [cropId])
  const { rows: [pack] } = await c.query('select grams::float8 as g from pack_weights where user_id = $1 and crop_id = $2 and unit = $3', [userId, cropId, unit])
  const snap = { as_of: asOf, crop_name: crop?.name ?? `crop ${cropId}`, unit, pack_g: pack?.g ?? null, parts: [], missing: [] }
  if (!pack) snap.missing.push(`no pack weight for ${unit}`)

  let perGram = null
  if (crop?.is_mix) {
    const { rows: comps } = await c.query('select component_crop_id, share_pct::float8 as pct from mix_components where user_id = $1 and mix_crop_id = $2', [userId, cropId])
    if (!comps.length) snap.missing.push('mix has no components')
    else if (Math.abs(comps.reduce((a, p) => a + p.pct, 0) - 100) > 0.01) snap.missing.push('mix parts do not add up to 100%')
    let sum = 0
    for (const p of comps) {
      const g = await costPerGram(c, userId, p.component_crop_id, asOf, memo)
      snap.parts.push({ ...g, share_pct: p.pct })
      snap.missing.push(...g.missing.map((m) => `${g.crop_name}: ${m}`))
      if (g.per_g != null) sum += (p.pct / 100) * g.per_g
    }
    perGram = snap.missing.length ? null : sum
  } else {
    const g = await costPerGram(c, userId, cropId, asOf, memo)
    snap.parts.push({ ...g, share_pct: 100 })
    snap.missing.push(...g.missing)
    perGram = g.per_g
  }
  const unitCost = perGram != null && pack && !snap.missing.length ? perGram * pack.g : null
  snap.cost_per_g = perGram
  return { unit_cost: round4(unitCost), snapshot: snap }
}

/**
 * Cost of ONE unit of a product on `asOf`: for each crop in it, grams x that crop's cost per gram (a mix crop is weighted by its
 * parts), plus each packaging item's qty x its unit cost on that day. unit_cost is null when anything is missing.
 */
export async function productUnitCostAsOf(c, userId, productId, asOf, memo = new Map()) {
  const { rows: [prod] } = await c.query('select name from products where id = $1 and user_id = $2', [productId, userId])
  const snap = { as_of: asOf, product_name: prod?.name ?? `product ${productId}`, unit: 'each', crops: [], packaging: [], missing: [] }
  const { rows: crops } = await c.query(
    'select pc.crop_id, pc.grams::float8 as grams, cr.name, cr.is_mix from product_crops pc join crops cr on cr.id = pc.crop_id where pc.user_id = $1 and pc.product_id = $2', [userId, productId])
  const { rows: pack } = await c.query(
    `select i.name, pk.qty::float8 as qty, item_unit_cost_asof(pk.item_id, $3::date)::float8 as unit_cost
       from product_packaging pk join cost_items i on i.id = pk.item_id and i.user_id = pk.user_id
      where pk.user_id = $1 and pk.product_id = $2 order by i.name`, [userId, productId, asOf])
  if (!crops.length) snap.missing.push('the product has no microgreens listed')
  let total = 0
  for (const pc of crops) {
    let perG = null, why = []
    if (pc.is_mix) {
      const { rows: comps } = await c.query('select component_crop_id, share_pct::float8 as pct from mix_components where user_id = $1 and mix_crop_id = $2', [userId, pc.crop_id])
      if (!comps.length) why.push('mix has no components')
      else if (Math.abs(comps.reduce((a, p) => a + p.pct, 0) - 100) > 0.01) why.push('mix parts do not add up to 100%')
      let sum = 0
      for (const p of comps) {
        const g = await costPerGram(c, userId, p.component_crop_id, asOf, memo)
        why.push(...g.missing.map((m) => `${g.crop_name}: ${m}`))
        if (g.per_g != null) sum += (p.pct / 100) * g.per_g
      }
      perG = why.length ? null : sum
    } else {
      const g = await costPerGram(c, userId, pc.crop_id, asOf, memo)
      why = [...g.missing]; perG = g.per_g
    }
    const cost = perG != null && !why.length ? perG * pc.grams : null
    if (cost == null) snap.missing.push(...(why.length ? why : ['no cost per gram']).map((m) => `${pc.name}: ${m}`))
    else total += cost
    snap.crops.push({ crop_name: pc.name, grams: pc.grams, cost_per_g: perG, cost })
  }
  for (const l of pack) {
    const cost = l.unit_cost != null ? l.qty * l.unit_cost : null
    if (cost == null) snap.missing.push(`${l.name}: no purchase price`)
    else total += cost
    snap.packaging.push({ item: l.name, qty: l.qty, unit_cost: l.unit_cost, cost })
  }
  return { unit_cost: snap.missing.length ? null : round4(total), snapshot: snap }
}

/** The day to price an order line at: the delivery day, but never a day that hasn't happened (a future order uses today's costs). */
export const costDay = (deliveryDate) => (deliveryDate < todayIso() ? deliveryDate : todayIso())

/** Write the cost onto an order line. Locked once it holds a number; `recost` deliberately replaces it. */
export async function logLineCost(c, userId, lineId, { recost = false, basis = 'logged', memo } = {}) {
  const { rows: [l] } = await c.query(
    `select l.id, l.crop_id, l.product_id, l.unit, l.unit_cost, o.delivery_date::text as d
       from order_lines l join orders o on o.id = l.order_id and o.user_id = l.user_id where l.id = $1 and l.user_id = $2`, [lineId, userId])
  if (!l) return null
  if (l.unit_cost != null && !recost) return { skipped: true }
  const { unit_cost, snapshot } = l.product_id != null
    ? await productUnitCostAsOf(c, userId, l.product_id, costDay(l.d), memo)
    : await unitCostAsOf(c, userId, l.crop_id, l.unit, costDay(l.d), memo)
  snapshot.basis = basis
  if (recost) await c.query("select set_config('app.recost', 'on', true)")
  await c.query('update order_lines set unit_cost = $3, cost_snapshot = $4, cost_logged_at = now() where id = $1 and user_id = $2 and (unit_cost is null or $5)',
    [lineId, userId, unit_cost, JSON.stringify(snapshot), recost])
  if (recost) await c.query("select set_config('app.recost', 'off', true)")
  return { unit_cost, missing: snapshot.missing }
}

/** Write the cost onto a planting (cost of one tray on its sowing day). */
export async function logPlantingCost(c, userId, plantingId, { recost = false, basis = 'logged' } = {}) {
  const { rows: [p] } = await c.query(`select p.crop_id, coalesce(p.seed_g_per_tray, b.seed_g_per_tray)::float8 as seed, p.sown_on::text as d, p.tray_cost
       from plantings p left join seed_batches b on b.id = p.seed_batch_id and b.user_id = p.user_id where p.id = $1 and p.user_id = $2`, [plantingId, userId])
  if (!p) return null
  if (p.tray_cost != null && !recost) return { skipped: true }
  const tray = await trayCostAsOf(c, userId, p.crop_id, p.d, { seed: p.seed })
  const snap = { ...tray, basis }
  if (recost) await c.query("select set_config('app.recost', 'on', true)")
  await c.query('update plantings set tray_cost = $3, cost_snapshot = $4, cost_logged_at = now() where id = $1 and user_id = $2 and (tray_cost is null or $5)',
    [plantingId, userId, tray.total == null ? null : round4(tray.total), JSON.stringify(snap), recost])
  if (recost) await c.query("select set_config('app.recost', 'off', true)")
  return { tray_cost: tray.total, missing: tray.missing }
}
