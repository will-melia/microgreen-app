// Automatic harvest: once a cutting day has passed, what the harvest plan (harvestplan.js) said to cut that day is written down as harvested on
// that day. Only sowings with auto_harvest on; the others still count in the plan, so a tray is never planned twice.
// It is marked automatic and has no weight (yield_g null), so it never touches yield averages. Crops with no days to harvest are never harvested automatically.
// It runs with the other automatic steps (automatic.js). It only ever adds, and a day
// that already has a harvest of the crop, logged by somebody or by the app, is left as it is (bar trays on their last day).
import { addDays, cutWindow, cuttingDays, onTheShelf, planFor, todayIso } from './harvestplan.js'
import { loadSettings } from './settings.js'
import { loadMoves } from './days.js'

/** Write down every passed cutting day, in order. Returns how many plantings were touched. */
export async function autoHarvest(c, userId) {
  const today = todayIso()
  const opened = (s) => s.opens_on < today
  const found = (await onTheShelf(c, userId)).sowings.filter(opened)
  if (!found.some((s) => s.auto_harvest)) return 0
  // two pages loading at once both get here: take the plantings one at a time, then look again at what is really left
  const ids = found.map((s) => s.planting_id)
  await c.query('select 1 from plantings where user_id = $1 and id = any($2::bigint[]) order by id for update', [userId, ids])
  const shelf = await onTheShelf(c, userId, ids)
  const sowings = shelf.sowings.filter(opened), auto = new Set(sowings.filter((s) => s.auto_harvest).map((s) => s.planting_id))
  if (!auto.size) return 0
  await holdForBreaks(c, userId, sowings, today)
  const from = sowings.filter((s) => s.auto_harvest).map((s) => s.opens_on).sort()[0]
  const touched = new Set()
  for (const day of await planFor(c, userId, { ...shelf, sowings, from, to: addDays(today, -1), passed: true })) {
    for (const p of day.items.flatMap((i) => i.parts)) {
      if (!auto.has(p.planting_id) || !(p.trays || p.part_g)) continue
      touched.add(p.planting_id)
      if (!p.trays) { await snip(c, userId, p.planting_id, day.date, p.part_g); continue }
      // one automatic row per sowing and day
      const { rowCount } = await c.query('update harvests set trays = trays + $4 where planting_id = $1 and user_id = $2 and automatic and harvested_on = $3', [p.planting_id, userId, day.date, p.trays])
      if (!rowCount) await c.query('insert into harvests (user_id, planting_id, harvested_on, trays, yield_g, automatic) values ($1, $2, $3, $4, null, true)', [userId, p.planting_id, day.date, p.trays])
      if (p.part_g) await snip(c, userId, p.planting_id, day.date, p.part_g)             // after the trays: it is from the next one
    }
  }
  return touched.size
}

const snip = (c, userId, plantingId, day, grams) =>
  c.query('insert into part_cuts (user_id, planting_id, cut_on, grams, automatic) values ($1, $2, $3, $4, true)', [userId, plantingId, day, grams])

/** Mark the sowings that were ready during a closure that has started. The mark stays even if the closure is later changed or removed. */
async function holdForBreaks(c, userId, sowings, today) {
  const { rows: closed } = await c.query('select first_day::text as a, last_day::text as b from breaks where user_id = $1 and harvesting and first_day <= $2::date', [userId, today])
  for (const s of closed.length ? sowings : []) {
    const hit = [s.unattended_from, ...closed.filter((x) => s.opens_on <= x.b && s.final_on >= x.a).map((x) => x.a)]
      .filter((d) => d && d <= today).sort()[0]
    if (!hit || (s.held_from && s.held_from <= hit)) continue
    s.held_from = hit
    await c.query('update plantings set held_from = $3 where id = $1 and user_id = $2', [s.planting_id, userId, hit])
  }
}

const AUTOMATIC = `
  select h.id, h.planting_id, h.harvested_on::text as harvested_on, p.sown_on::text as sown_on, g.days_to_harvest::int as days
    from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
    left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
   where h.user_id = $1 and p.crop_id = $2 and h.automatic`
async function putBack(c, userId, cropId, which) {
  const { rows } = await c.query(AUTOMATIC, [userId, cropId])
  if (!rows.length) return
  const cut = cuttingDays(await loadSettings(c, userId)), moves = await loadMoves(c, userId, 'harvest')
  const ids = rows.filter((h) => which(h, h.days == null ? null : cutWindow(h.sown_on, addDays(h.sown_on, h.days), cut, moves), cut)).map((h) => h.id)
  if (ids.length) await c.query('delete from harvests where id = any($1::bigint[]) and user_id = $2', [ids, userId])
}

/**
 * Somebody is saying what was really cut of a crop on a day that has passed, so what the app wrote down for that day makes way for it (its trays
 * go back on the shelf for the next cutting day). Other sowings on their last day stay as they are. With no cutting days set nothing moves.
 */
export const makeWay = async (c, userId, cropId, day, plantingIds) => {
  await c.query('delete from part_cuts s using plantings p where p.id = s.planting_id and s.user_id = $1 and p.crop_id = $2 and s.cut_on = $3 and s.automatic', [userId, cropId, day])
  await putBack(c, userId, cropId, (h, w, cut) => cut.length > 0 && h.harvested_on === day && (plantingIds.includes(h.planting_id) || !w || w.final_on > day))
}

/** After a longer growing time: trays harvested automatically from a sowing that is not ready yet go back on the shelf. */
export const notReadyYet = (c, userId, cropId) => putBack(c, userId, cropId, (_h, w) => w != null && w.opens_on >= todayIso())
