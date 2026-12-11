// Deliveries nothing on the shelf can meet and that it is now too late to sow for. Worked out by running the harvest plan forward (so a tray
// planned for one day is not counted again for another), then keeping the shortages a sowing made today could not be ready for.
// Crops with no grams per tray, and products with no recipe, cannot be judged: the forecast lists those under `missing`.
import { EARLY_DAYS, addDays, cutBetween, cutDayOf, cuttingDays, cutsAhead, onTheShelf, planHarvest, todayIso } from './harvestplan.js'
import { loadBreaks, stopsGrowing } from './breaks.js'
import { loadMoves } from './days.js'
import { cropFacts, cropNeeds } from './needs.js'
import { loadSettings } from './settings.js'

export const LOOK_AHEAD = 42

/** The batches either side of a cutting day, so it is plain why neither will do. */
function around(sowings, cropId, day) {
  const mine = sowings.filter((s) => s.crop_id === cropId)
  const say = (s) => s && { planting_id: s.planting_id, sown_on: s.sown_on, ready_on: s.expected_harvest_on, opens_on: s.opens_on, last_cut_on: s.final_on, trays: s.left }
  return {
    earlier: say(mine.filter((s) => s.final_on < day).sort((a, b) => b.final_on.localeCompare(a.final_on))[0]) ?? null,
    next: say(mine.filter((s) => s.opens_on > day).sort((a, b) => a.opens_on.localeCompare(b.opens_on))[0]) ?? null,
  }
}

export async function uncovered(db, userId, today = todayIso(), breaks = null) {
  const settings = await loadSettings(db, userId), cut = cuttingDays(settings), ahead = cutsAhead(settings)
  const crops = await cropFacts(db, userId)
  const { sowings } = await onTheShelf(db, userId)
  const to = addDays(today, LOOK_AHEAD)
  const { needs, dates } = await cropNeeds(db, userId, today, addDays(to, 7), crops)
  const harvested = await cutBetween(db, userId, today, to)
  const moves = await loadMoves(db, userId, 'harvest')
  const unattended = (breaks ?? await loadBreaks(db, userId)).filter((b) => b.unattended)
  let possible = needs
  if (unattended.length) {
    const plannedCuts = await loadMoves(db, userId, 'harvest', { ignoreUnattended: true })
    possible = needs.filter((n) => {
      const grow = crops.get(n.crop_id)?.days
      if (grow == null) return true
      const cutOn = cutDayOf(n, cut, ahead, plannedCuts, today)
      const sow = addDays(cutOn, -Math.max(0, Math.round(grow) - (cut.length ? EARLY_DAYS : 0)))
      return !unattended.some((b) => stopsGrowing(b, sow, cutOn))
    })
  }
  const days = planHarvest({ cut, ahead, moves, from: today, to, sowings, needs: possible, dates, crops, harvested })
  const out = []
  for (const d of days) {
    for (const i of d.items) {
      const grow = crops.get(i.crop_id)?.days
      const deliveries = [...new Set(i.deliveries.filter((x) => x > today))]
      if (!(i.short > 0) || !deliveries.length || grow == null || d.date >= addDays(today, Math.round(grow) - EARLY_DAYS)) continue
      out.push({ crop_id: i.crop_id, crop_name: i.crop_name, cut_on: d.date, deliveries, trays_short: i.short, trays_needed: i.needed, ...around(sowings, i.crop_id, d.date) })
    }
  }
  return out
}
