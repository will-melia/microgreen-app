// What your orders need: grams of each crop for each delivery day. Used by the forecast (what to sow) and the harvest plan (what to cut).
//   units ordered -> grams (a product's own crop grams, else pack_weights for older crop lines) -> mixes split into their crops (mix_components)
// Anything that cannot be worked out is listed under `missing` instead of being guessed.

/**
 * Every crop with what is known about a tray of it: grams (your logged average, else your own estimate, planting_guide.est_yield_g_per_tray;
 * weighed beats estimated, always) and days to harvest (planting guide, else logged). `estimated` = the grams are your estimate.
 */
export async function cropFacts(db, userId) {
  const { rows } = await db.query(
    `select c.id, c.name, c.is_mix, coalesce(nullif(s.avg_yield_g_per_tray, 0), g.est_yield_g_per_tray)::float8 as g_per_tray,
            coalesce(s.avg_yield_g_per_tray, 0) = 0 as estimated,
            coalesce(g.days_to_harvest, ceil(s.avg_days_to_harvest))::float8 as days, g.sow_day
       from crops c
       left join user_crop_stats s on s.crop_id = c.id and s.user_id = $1
       left join planting_guide g on g.crop_id = c.id and g.user_id = $1`, [userId])
  return new Map(rows.map((c) => [c.id, c]))
}

/** Whole trays that give this many grams. */
export const traysFor = (grams, gPerTray) => Math.ceil(grams / gPerTray - 1e-9)

/**
 * Orders delivered between two days, plus standing orders not turned into orders yet.
 * { needs: [{ crop_id, date, was, grams }] (was = the day a moved order was first for, else null), dates: [every day with a delivery], missing: { pack_weights, product_crops, mix_components } }
 * Crops of an order that are cut already (orders.cut_crops) need nothing more. With `order`, only what that one order takes, whatever its state.
 */
export async function cropNeeds(db, userId, from, to, crops, { order = null } = {}) {
  const rows = async (sql, params = [userId]) => (await db.query(sql, params)).rows
  const ordered = await rows(
    `select o.delivery_date::text as d, o.moved_from::text as was, ${order == null ? 'o.cut_crops' : 'null'} as cut, l.crop_id, l.product_id, l.unit, sum(l.qty_ordered)::int as qty
       from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
      where o.user_id = $1 and ${order == null ? "o.status in ('draft', 'confirmed', 'delivered')" : 'o.id = $4'} and o.shop_bill_for is null and o.delivery_date between $2::date and $3::date and l.unit <> 'receipt'
      group by 1, 2, 3, 4, 5, 6`, order == null ? [userId, from, to] : [userId, from, to, order])
  const standing = order != null ? [] : await rows(
    `select g.d::date::text as d, r.crop_id, r.product_id, r.unit, sum(r.qty)::int as qty
       from generate_series($2::date, $3::date, interval '1 day') as g(d)
       cross join lateral rota_due(g.d::date) r
      where not exists (select 1 from orders o where o.user_id = $1 and o.customer_id = r.customer_id
                           and o.rota_date = g.d::date and o.source = 'rota')
      group by 1, 2, 3, 4`, [userId, from, to])
  const demand = [...ordered, ...standing]
  const packs = await rows('select crop_id, unit, grams::float8 as grams from pack_weights where user_id = $1')
  const mixes = await rows('select mix_crop_id, component_crop_id, share_pct::float8 as pct from mix_components where user_id = $1')
  const prodCrops = await rows('select product_id, crop_id, grams::float8 as grams from product_crops where user_id = $1')
  const prods = await rows('select id, name, one_off from products where user_id = $1')
  const packOf = new Map(packs.map((p) => [`${p.crop_id}|${p.unit}`, p.grams]))
  const prodOf = new Map(prods.map((p) => [p.id, p]))
  const name = (cid) => crops.get(cid)?.name ?? `crop ${cid}`

  const missing = { pack_weights: new Map(), product_crops: new Map(), mix_components: new Map() }
  const need = new Map()
  const addNeed = (crop_id, date, was, grams, cut) => { if (cut?.includes(crop_id)) return; const k = `${crop_id}|${date}|${was}`; need.set(k, { crop_id, date, was, grams: (need.get(k)?.grams ?? 0) + grams }) }
  const addCropGrams = (cid, d, was, grams, cut) => {          // a mix crop is split into its component crops
    if (!crops.get(cid)?.is_mix) return addNeed(cid, d, was, grams, cut)
    const parts = mixes.filter((m) => m.mix_crop_id === cid)
    if (!parts.length) missing.mix_components.set(cid, { crop_id: cid, crop_name: name(cid) })
    for (const p of parts) addNeed(p.component_crop_id, d, was, grams * p.pct / 100, cut)
  }
  for (const r of demand) {
    if (r.product_id != null) {                                // a product: its own recipe says how many grams of each crop
      const parts = prodCrops.filter((p) => p.product_id === r.product_id), p = prodOf.get(r.product_id)
      // a one-off can be left empty: it may not be greens at all
      if (!parts.length && !p?.one_off) missing.product_crops.set(r.product_id, { product_id: r.product_id, product_name: p?.name ?? `product ${r.product_id}` })
      for (const pc of parts) addCropGrams(pc.crop_id, r.d, r.was ?? null, pc.grams * r.qty, r.cut)
      continue
    }
    const g = packOf.get(`${r.crop_id}|${r.unit}`)
    if (g == null) missing.pack_weights.set(`${r.crop_id}|${r.unit}`, { crop_id: r.crop_id, crop_name: name(r.crop_id), unit: r.unit })
    else addCropGrams(r.crop_id, r.d, r.was ?? null, g * r.qty, r.cut)
  }
  return {
    needs: [...need.values()], dates: [...new Set(demand.map((r) => r.d))].sort(),
    missing: Object.fromEntries(Object.entries(missing).map(([k, m]) => [k, [...m.values()]])),
  }
}
