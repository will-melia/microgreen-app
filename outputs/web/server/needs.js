// What your orders need: grams of each crop for each delivery day. Used by the forecast (what to sow) and the harvest plan (what to cut).
//   units ordered -> grams (a product's own crop grams, else pack_weights for older crop lines) -> mixes split into their crops (mix_components)
// Anything that cannot be worked out is listed under `missing` instead of being guessed.
import { addDays, todayIso } from './dates.js'

/** The plan goes by what trays have weighed lately: the last six weeks. */
export const YIELD_DAYS = 42
/** Grams a tray over the harvests weighed since $2, one row per crop. $1 = user, $2 = the first day that counts. */
export const RECENT_YIELD = `
  select p.crop_id, (sum(h.yield_g) / sum(coalesce(h.weighed_trays, h.trays)))::float8 as g, count(*)::int as n
    from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
   where h.user_id = $1 and h.yield_g is not null and h.harvested_on > $2::date
   group by 1`
export const yieldSince = () => addDays(todayIso(), -YIELD_DAYS)

/**
 * Every crop with what is known about a tray of it: grams (your average over the last six weeks, else all you have weighed, else your own estimate, planting_guide.est_yield_g_per_tray;
 * weighed beats estimated, always) and days to harvest (planting guide, else logged). `estimated` = the grams are your estimate.
 */
export async function cropFacts(db, userId) {
  const { rows } = await db.query(
    `select c.id, c.name, c.is_mix, coalesce(nullif(r.g, 0), nullif(s.avg_yield_g_per_tray, 0), g.est_yield_g_per_tray)::float8 as g_per_tray,
            coalesce(s.avg_yield_g_per_tray, 0) = 0 as estimated,
            coalesce(g.days_to_harvest, ceil(s.avg_days_to_harvest))::float8 as days, g.sow_day
       from crops c
       left join user_crop_stats s on s.crop_id = c.id and s.user_id = $1
       left join (${RECENT_YIELD}) r on r.crop_id = c.id
       left join planting_guide g on g.crop_id = c.id and g.user_id = $1`, [userId, yieldSince()])
  return new Map(rows.map((c) => [c.id, c]))
}

/** Whole trays that give this many grams. */
export const traysFor = (grams, gPerTray) => Math.ceil(grams / gPerTray - 1e-9)

/**
 * Orders delivered between two days, plus standing orders not turned into orders yet.
 * { needs: [{ crop_id, date, was, grams }] (was = the day a moved order was first for, else null), dates: [every day with a delivery], missing: { pack_weights, product_crops, mix_components } }
 * With `swaps`, a need also says how many of its grams go in products or mixes with other crops: `mixed` in all, `shared` = Map other crop -> grams.
 * Crops of an order that are cut already (orders.cut_crops) need nothing more. With `order`, only what that one order takes, whatever its state.
 */
export async function cropNeeds(db, userId, from, to, crops, { order = null, byCustomer = false, details = false, swaps = false, predictions = [] } = {}) {
  const rows = async (sql, params = [userId]) => (await db.query(sql, params)).rows
  const ordered = await rows(
    `select o.delivery_date::text as d, o.moved_from::text as was, ${order == null ? 'o.cut_crops' : 'null'} as cut, l.crop_id, l.product_id, l.unit,
            ${byCustomer ? 'o.customer_id' : 'null'} as customer_id, ${details ? 'o.id' : 'null'} as order_id, sum(l.qty_ordered)::int as qty
       from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
      where o.user_id = $1 and ${order == null ? "o.status in ('draft', 'confirmed', 'delivered')" : 'o.id = $4'} and o.shop_bill_for is null and o.delivery_date between $2::date and $3::date and l.unit <> 'receipt'
      group by 1, 2, 3, 4, 5, 6, 7, 8`, order == null ? [userId, from, to] : [userId, from, to, order])
  const standing = order != null ? [] : await rows(
    `select g.d::date::text as d, r.crop_id, r.product_id, r.unit, ${byCustomer ? 'r.customer_id' : 'null'} as customer_id, sum(r.qty)::int as qty
       from generate_series($2::date, $3::date, interval '1 day') as g(d)
       cross join lateral rota_due(g.d::date) r
      where not exists (select 1 from orders o where o.user_id = $1 and o.customer_id = r.customer_id
                           and o.rota_date = g.d::date and o.source = 'rota')
      group by 1, 2, 3, 4, 5`, [userId, from, to])
  return convertNeeds(db, userId, crops, [...ordered, ...standing, ...predictions.map((p) => ({
    d: p.delivery_date, product_id: p.product_id, qty: p.qty, customer_id: p.customer_id, prediction: p,
  }))], { byCustomer, swaps })
}

export async function convertNeeds(db, userId, crops, demand, { byCustomer = false, swaps = false } = {}) {
  const rows = async (sql) => (await db.query(sql, [userId])).rows
  const packs = await rows('select crop_id, unit, grams::float8 as grams from pack_weights where user_id = $1')
  const mixes = await rows('select mix_crop_id, component_crop_id, share_pct::float8 as pct from mix_components where user_id = $1')
  const prodCrops = await rows('select product_id, crop_id, grams::float8 as grams from product_crops where user_id = $1')
  const prods = await rows('select id, name, one_off from products where user_id = $1')
  const packOf = new Map(packs.map((p) => [`${p.crop_id}|${p.unit}`, p.grams]))
  const prodOf = new Map(prods.map((p) => [p.id, p]))
  const name = (cid) => crops.get(cid)?.name ?? `crop ${cid}`

  const missing = { pack_weights: new Map(), product_crops: new Map(), mix_components: new Map() }
  const need = new Map()
  let line = []                                       // the crops of the line being worked out
  const addNeed = (crop_id, r, grams) => { if (!r.cut?.includes(crop_id)) line.push({ crop_id, r, grams }) }
  const saveNeed = ({ crop_id, r, grams }) => {
    const date = r.d, was = r.was ?? null, customer_id = r.customer_id
    const k = `${crop_id}|${date}|${was}|${customer_id}|${r.prediction?.product_id ?? ''}|${r.order_id ?? ''}`
    need.set(k, { crop_id, date, was, grams: (need.get(k)?.grams ?? 0) + grams, ...(byCustomer ? { customer_id } : {}), ...(r.prediction ? { prediction: r.prediction } : {}), ...(r.order_id ? { order_id: r.order_id } : {}),
      ...(swaps ? { mixed: need.get(k)?.mixed ?? 0, shared: need.get(k)?.shared ?? new Map() } : {}) })
    const others = swaps ? new Set(line.map((x) => x.crop_id).filter((id) => id !== crop_id)) : new Set()
    if (!others.size) return
    const n = need.get(k)
    n.mixed += grams
    for (const id of others) n.shared.set(id, (n.shared.get(id) ?? 0) + grams)
  }
  const addCropGrams = (cid, r, grams) => {          // a mix crop is split into its component crops
    if (!crops.get(cid)?.is_mix) return addNeed(cid, r, grams)
    const parts = mixes.filter((m) => m.mix_crop_id === cid)
    if (!parts.length) missing.mix_components.set(cid, { crop_id: cid, crop_name: name(cid) })
    for (const p of parts) addNeed(p.component_crop_id, r, grams * p.pct / 100)
  }
  for (const r of demand) {
    line = []
    addLine(r)
    line.forEach(saveNeed)
  }
  function addLine(r) {
    if (r.product_id != null) {                                // a product: its own recipe says how many grams of each crop
      const parts = prodCrops.filter((p) => p.product_id === r.product_id), p = prodOf.get(r.product_id)
      // a one-off can be left empty: it may not be greens at all
      if (!parts.length && !p?.one_off) missing.product_crops.set(r.product_id, { product_id: r.product_id, product_name: p?.name ?? `product ${r.product_id}` })
      for (const pc of parts) addCropGrams(pc.crop_id, r, pc.grams * r.qty)
      return
    }
    const g = packOf.get(`${r.crop_id}|${r.unit}`)
    if (g == null) missing.pack_weights.set(`${r.crop_id}|${r.unit}`, { crop_id: r.crop_id, crop_name: name(r.crop_id), unit: r.unit })
    else addCropGrams(r.crop_id, r, g * r.qty)
  }
  return {
    needs: [...need.values()], dates: [...new Set(demand.map((r) => r.d))].sort(),
    missing: Object.fromEntries(Object.entries(missing).map(([k, m]) => [k, [...m.values()]])),
  }
}
