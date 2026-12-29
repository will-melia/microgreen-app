// What to cut on which day. Trays are cut on your cutting days only, and only as many as the deliveries need; the rest stay on the shelf for the
// next cutting day, until the last one of the run (Wednesday, Thursday, Friday: Friday). Used by GET /harvest-plan, GET /plantings (the ready day) and the automatic harvest.
import { cropFacts, cropNeeds, traysFor } from './needs.js'
import { loadSettings } from './settings.js'
import { loadBreaks } from './breaks.js'

import { addDays, isoDow, todayIso } from './dates.js'
import { loadMoves } from './days.js'
import { OPEN_G } from './partcuts.js'
export { addDays, isoDow, todayIso }

/** Trays may be cut this many days before they are fully grown, to make a delivery. */
export const EARLY_DAYS = 1
const HOLD_DAYS = 3                        // cutting every day of the week, so there is no last day of a run: trays are kept this long
const KEEP_LATE = 7                        // a tray is good this long past its last day, for a later order
const KEEP_MOVED = 7                       // trays are kept past their last day for a delivery moved up to this much later

// ---- the rule (pure: no database, no clock) ------------------------------------------------------------------------
/** The weekdays you cut on: your harvest days, else your delivery days. Empty = any day, and then trays are simply cut the day they are grown. */
export const cuttingDays = (s) => (s.harvest_days?.length ? s.harvest_days : s.delivery_days ?? [])

const isCut = (d, cut) => !cut.length || cut.includes(isoDow(d))
/** `moves` = one-off changes, Map usual day -> the day it happens instead (days.js). */
const NO_MOVES = new Map()
export const isCutDay = (d, cut, moves) => !moves.shut?.(d) && ([...moves.values()].includes(d) || (!moves.has(d) && isCut(d, cut)))
export const latestOnOrBefore = (d, weekdays) => { while (!isCut(d, weekdays)) d = addDays(d, -1); return d }
/** The day a delivery is cut: the latest cutting day up to it, or up to the day before it when you cut ahead. */
export function cutFor(delivery, cut, ahead = 0, moves = NO_MOVES) {
  const limit = addDays(delivery, -ahead)
  const usual = latestOnOrBefore(limit, cut), moved = moves.get(usual) ?? usual
  if (moved <= delivery && !moves.shut?.(moved)) return moved
  let d = limit                                   // moved to after this delivery has gone out, or closed: the harvest before it has to do
  while (!isCutDay(d, cut, moves)) d = addDays(d, -1)
  return d
}
/**
 * 1 = you cut the day before: harvest Tuesday to Thursday, deliver Wednesday to Friday. Told from the days themselves: some harvest day would
 * have nothing to do if deliveries were cut on their own day, and every one has when they are cut the day before. Otherwise 0.
 */
export function cutsAhead(s) {
  const cut = s.harvest_days ?? [], out = s.delivery_days ?? []
  if (!cut.length || !out.length) return 0
  const allUsed = (ahead) => new Set(out.map((w) => cutFor(`2024-01-0${w}`, cut, ahead)).map(isoDow)).size === cut.length       // (1 January 2024 was a Monday)
  return !allUsed(0) && allUsed(1) ? 1 : 0
}
/**
 * A moved delivery takes its harvest with it: cut on its new day (the day before when you cut ahead), whether or not you usually harvest then.
 * `from` = the first day still open: a day before it cannot be cut on, so the delivery day itself does.
 */
export function movedCutDay(delivery, cut, ahead = 0, moves = NO_MOVES, from = '') {
  let d = addDays(delivery, -ahead)
  if (d < from && delivery >= from) d = delivery
  return moves.shut?.(d) ? cutFor(delivery, cut, ahead, moves) : d
}
/** The harvest day of one need (needs.js): `was` marks a delivery that has been moved. */
export const cutDayOf = (n, cut, ahead, moves, from) => (n.was ? movedCutDay(n.date, cut, ahead, moves, from) : cutFor(n.date, cut, ahead, moves))
const nextOnOrAfter = (d, cut) => { while (!isCut(d, cut)) d = addDays(d, 1); return d }
/** From one cutting weekday to the next: [3, 4, 5] -> 1, 1, 5. */
const gapAfter = (dow, cut) => Math.min(...cut.map((x) => (x - dow + 6) % 7 + 1))

/** The first and the last day a sowing is cut. `expected` = the day it is fully grown. A day moved for once takes its trays with it. */
export function cutWindow(sownOn, expected, cut, moves = NO_MOVES) {
  const w = usualWindow(sownOn, expected, cut)
  const final_on = moves.get(w.final_on) ?? w.final_on, opens_on = moves.get(w.opens_on) ?? w.opens_on
  return { opens_on: opens_on < final_on ? opens_on : final_on, final_on }
}
function usualWindow(sownOn, expected, cut) {
  if (!cut.length) return { opens_on: expected, final_on: expected }
  const early = addDays(expected, -EARLY_DAYS)
  const opens_on = nextOnOrAfter(early < sownOn ? sownOn : early, cut)
  if (cut.length === 7) return { opens_on, final_on: addDays(opens_on, HOLD_DAYS) }
  const longest = Math.max(...cut.map((d) => gapAfter(d, cut)))
  let final_on = opens_on
  while (gapAfter(isoDow(final_on), cut) < longest) final_on = nextOnOrAfter(addDays(final_on, 1), cut)
  return { opens_on, final_on }
}

/**
 * The day to sow for the cuts that start on `first`, for a crop that takes `days` to grow: its own sowing day (`sowDays`, else any of the farm's
 * `planting` days), the latest one that has it fully grown by then. A weekday that just misses would put the sowing back a whole week, and those
 * trays belong to the cuts of the week before. So when they would be finished by `first`: that weekday a little later, cut EARLY_DAYS early like
 * any other tray; else another planting day that is in time. If nothing fits, the usual day stands.
 */
export function sowDayFor(first, days, { cut, sowDays, planting }) {
  const grown = addDays(first, -days), usual = latestOnOrBefore(grown, sowDays)
  if (!cut.length || cut.length === 7) return usual
  const early = addDays(grown, EARLY_DAYS)
  return [usual, latestOnOrBefore(early, sowDays), latestOnOrBefore(grown, planting), latestOnOrBefore(early, planting)]
    .find((d) => { const w = usualWindow(d, addDays(d, days), cut); return w.opens_on <= first && w.final_on >= first }) ?? usual
}

const group = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r) } return m }
const total = (rows, f) => rows.reduce((a, r) => a + f(r), 0)

/**
 * The plan for every cutting day from `from` to `to`, each day planned on what the days before it leave.
 *   sowings    [{ planting_id, crop_id, sown_on, opens_on, final_on, left, used }]   what is on the shelf before `from`; used = grams already
 *              snipped from the opened tray
 *   needs      [{ crop_id, date, grams }], dates = the delivery days            (needs.js)
 *   crops      Map crop_id -> { name, g_per_tray }
 *   harvested  [{ crop_id, planting_id, date, trays, automatic }]               already cut: it counts towards that day's need (a snip has trays 0 and `grams`)
 *   ahead      cutsAhead()
 * Trays are part cut when the grams are known: an item says how many trays are finished (`suggested`) and how many grams are snipped from one
 * that stays (`part_g`). An opened tray stays until its last day, and past it (up to KEEP_LATE days) while a later order can use it.
 * A moved delivery is cut on its own new day, which is then a harvest day too. When nothing fresher will be ready for it, trays that would be on
 * their last day are kept for it instead (`kept` on the item).
 *   passed     these days are over, so say what is still to be written down as cut. A day that already has a harvest of the crop is settled: only
 *              trays on their last day are added (not from a sowing somebody cut from themselves that day), so a later order or a new average
 *              never changes it. Trays of a crop with unknown grams wait for their last day
 */
export function planHarvest({ cut, ahead = 0, moves = NO_MOVES, from, to, sowings, needs = [], dates = [], crops, harvested = [], passed = false }) {
  const left = new Map(sowings.map((s) => [s.planting_id, s.left]))
  const used = new Map(sowings.map((s) => [s.planting_id, s.used ?? 0]))
  const shelf = group([...sowings].sort((a, b) => a.sown_on.localeCompare(b.sown_on) || a.planting_id - b.planting_id), (s) => s.crop_id)   // oldest first
  const dayOf = (n) => cutDayOf(n, cut, ahead, moves, from)
  const needOn = group(needs, (n) => `${n.crop_id}|${dayOf(n)}`)
  const moved = needs.filter((n) => n.was).map((n) => ({ ...n, on: dayOf(n), was_cut: cutFor(n.was, cut, ahead, moves) }))
  const extra = new Set(moved.map((n) => n.on)), movedTo = new Map(moved.map((n) => [n.date, n.on]))
  const served = group(dates, (d) => movedTo.get(d) ?? cutFor(d, cut, ahead, moves))
  const cutOn = group(harvested, (h) => `${h.crop_id}|${h.date}`)
  const ids = [...new Set([...shelf.keys(), ...needs.map((n) => n.crop_id)])]
  const trays = (s) => left.get(s.planting_id)
  const days = []
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!isCutDay(d, cut, moves) && !extra.has(d)) continue
    const items = []
    for (const crop_id of ids) {
      const wants = needOn.get(`${crop_id}|${d}`) ?? [], done = cutOn.get(`${crop_id}|${d}`) ?? []
      // a sowing that was ready while you were closed is never written down by itself: it waits until you say what happened
      const open = (shelf.get(crop_id) ?? []).filter((s) => s.opens_on <= d && trays(s) > 0
        && (!s.forecast_surplus || (wants.length && d <= s.final_on))
        && !(s.unattended_from && d >= s.unattended_from) && !(passed && s.held_from && d >= s.held_from))
      if (!open.length && !wants.length) continue
      const crop = crops.get(crop_id), g = crop?.g_per_tray ?? null
      const grams = total(wants, (n) => n.grams), already = total(done, (h) => h.trays), snipped = total(done, (h) => h.grams ?? 0)
      const needed = !grams ? 0 : g ? traysFor(grams, g) : null
      const settled = passed && done.length > 0
      const due = open.filter((s) => !s.forecast_surplus && s.final_on <= d && !(passed && done.some((h) => !h.automatic && h.planting_id === s.planting_id)))
      let want = settled || !g ? 0 : Math.max(0, grams - already * g - snipped)             // grams still to find today
      const toMeet = settled ? 0 : needed == null ? (passed ? 0 : Infinity) : g && want > 1e-6 ? traysFor(want, g) : 0
      const available = total(open, trays)
      // an order after today that trays of this sowing would still be good for
      const wantedLater = (s) => !s.forecast_surplus && needs.some((n) => { if (n.crop_id !== crop_id) return false; const on = dayOf(n); return on > d && on <= addDays(s.final_on, KEEP_LATE) })
      // deliveries moved from this harvest (or an earlier one) to a later day: keep what fresher trays will not be ready for in time
      const later = g ? moved.filter((n) => n.crop_id === crop_id && n.was_cut <= d && n.on > d && n.on <= addDays(d, KEEP_MOVED)) : []
      const dueTrays = total(due, trays)
      let kept = 0, hold = 0                  // trays held back; grams still to hold back
      if (later.length && dueTrays) {
        const last = later.map((n) => n.on).sort().at(-1)
        const fresh = (shelf.get(crop_id) ?? []).filter((s) => s.final_on > d)
        const perDay = (list) => [...group(list, dayOf)].sort((a, b) => a[0].localeCompare(b[0])).map(([on, ns]) => [on, total(ns, (n) => n.grams)])
        const movedDays = new Set(later.map((n) => n.on))
        let wanted = 0                          // hold = how far fresh trays are behind by a moved delivery's day, counting the orders before it
        for (const [on, n] of perDay(needs.filter((x) => x.crop_id === crop_id && dayOf(x) > d && dayOf(x) <= last))) {
          wanted += n
          if (movedDays.has(on)) hold = Math.max(hold, wanted - total(fresh.filter((s) => s.opens_on <= on), trays) * g)
        }
      }
      // grams known: take what the orders want, oldest sowing first, leaving an opened tray where it can still be used
      const parts = []
      if (g) {
        for (const s of open) {
          const n = trays(s), u = used.get(s.planting_id)
          const take = Math.min(want, Math.max(0, n * g - u))
          want -= take
          let whole = Math.min(n, Math.floor((u + take) / g + 1e-9))               // trays finished by the orders
          let rest = Math.max(0, u + take - whole * g)                               // gone from the tray that is left opened
          let part_g = rest > 1e-9 ? Math.min(take, rest) : 0
          const isDue = due.includes(s)
          // nothing else will use it: finished with today's order, or (nothing taken today) left to be listed as spare on its last day
          if (rest > 1e-9 && whole < n && !(s.final_on > d || wantedLater(s))) { if (take > 0) whole += 1; rest = 0; part_g = 0 }
          const opened = rest > 1e-9 && whole < n
          let extra = 0
          if (isDue) {                                                              // on their last day, whatever is not being kept goes too
            const spare = n - whole - (opened ? 1 : 0)
            if (opened && hold > 1e-6) { kept += 1; hold -= g - rest }               // what is left of the opened tray counts first
            const keep = hold > 1e-6 ? Math.min(spare, traysFor(hold, g)) : 0         // today's own orders have had theirs
            kept += keep
            hold -= keep * g
            extra = spare - keep
          }
          parts.push({ planting_id: s.planting_id, sown_on: s.sown_on, trays: whole + extra, extra, part_g: part_g > 0 ? Math.max(1, Math.round(part_g)) : 0, available: n, opens_on: s.opens_on, final_on: s.final_on })
          left.set(s.planting_id, n - whole - extra)
          used.set(s.planting_id, opened ? rest : 0)
        }
      } else {
        const suggested = Math.min(available, Math.max(dueTrays, toMeet))
        let take = suggested
        const pool = settled ? due : open                                          // oldest first, so the ones on their last day go first
        for (const s of open) {
          const n = pool.includes(s) ? Math.min(take, trays(s)) : 0
          take -= n
          parts.push({ planting_id: s.planting_id, sown_on: s.sown_on, trays: n, extra: 0, part_g: 0, available: trays(s), opens_on: s.opens_on, final_on: s.final_on })
        }
        // nobody knows how many of these will really be used, so the next day can still count on all but the ones on their last day
        for (const p of parts) if (needed != null || p.final_on <= d) left.set(p.planting_id, p.available - p.trays)
      }
      const suggested = total(parts, (p) => p.trays)
      items.push({
        crop_id, crop_name: crop?.name ?? `crop ${crop_id}`, needed, grams_needed: grams, g_per_tray: g, harvested: already, snipped_g: snipped, suggested, available,
        spare: needed == null ? 0 : total(parts, (p) => p.extra), short: g && want > 1e-6 ? traysFor(want, g) : 0, part_g: Math.round(total(parts, (p) => p.part_g) * 10) / 10,
        last_day: dueTrays > kept, kept, kept_for: kept ? [...new Set(later.map((n) => n.date))].sort() : [], deliveries: wants.map((n) => n.date).sort(), parts: parts.map(({ extra, ...p }) => p),
      })
    }
    days.push({ date: d, deliveries: served.get(d) ?? [], items: items.sort((a, b) => a.crop_name.localeCompare(b.crop_name)) })
  }
  return days
}

// ---- the same, from the database -----------------------------------------------------------------------------------
/** The trays on the shelf of every crop with days to harvest, each sowing with the days it can be cut, and the cutting days: one query. */
export async function onTheShelf(db, userId, ids = null) {
  const { rows } = await db.query(
    `select p.id as planting_id, p.crop_id, c.name as crop_name, p.sown_on::text as sown_on, (p.sown_on + g.days_to_harvest::int)::text as expected_harvest_on, p.auto_harvest, p.forecast_surplus, p.held_from::text as held_from,
            (p.trays - coalesce(h.t, 0) - coalesce(x.t, 0))::int as left, coalesce(o.g, 0) as used, u.harvest_days, u.delivery_days
       from plantings p
       join crops c on c.id = p.crop_id
       join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id and g.days_to_harvest is not null
       left join user_settings u on u.user_id = p.user_id
       left join (select planting_id, sum(trays) as t from harvests where user_id = $1 group by 1) h on h.planting_id = p.id
       left join (select planting_id, sum(trays) as t from discards where user_id = $1 group by 1) x on x.planting_id = p.id
       left join (${OPEN_G}) o on o.planting_id = p.id
      where p.user_id = $1 and p.trays - coalesce(h.t, 0) - coalesce(x.t, 0) > 0 and ($2::bigint[] is null or p.id = any($2::bigint[]))`, [userId, ids])
  const settings = rows[0] ?? {}, cut = cuttingDays(settings), moves = await loadMoves(db, userId, 'harvest')
  const unattended = rows.length ? (await loadBreaks(db, userId)).filter((b) => b.unattended) : []
  const sowings = rows.map((s) => {
    const window = cutWindow(s.sown_on, s.expected_harvest_on, cut, moves)
    // The plan can still cut these before the break. Any trays left when it starts cannot be used later.
    const hit = unattended.find((b) => s.sown_on <= b.last_day)
    return { ...s, ...window, unattended_from: hit?.first_day }
  })
  return { cut, ahead: cutsAhead(settings), moves, sowings }
}

/** What is written down as cut between two days: harvests, and snips (trays 0). */
export async function cutBetween(db, userId, from, to) {
  const { rows } = await db.query(
    `select p.crop_id, h.planting_id, h.harvested_on::text as date, h.trays, 0::float8 as grams, h.automatic
       from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
      where h.user_id = $1 and h.harvested_on between $2::date and $3::date
     union all
     select p.crop_id, s.planting_id, s.cut_on::text, 0, s.grams::float8, s.automatic
       from part_cuts s join plantings p on p.id = s.planting_id and p.user_id = s.user_id
      where s.user_id = $1 and s.cut_on between $2::date and $3::date`, [userId, from, to])
  return rows
}

/** planHarvest() with the orders and harvests it needs looked up. */
export async function planFor(db, userId, { cut, ahead, moves = NO_MOVES, sowings, from, to, passed }) {
  const crops = await cropFacts(db, userId)
  if (passed && !cut.length) return planHarvest({ cut, moves, sowings, from, to, crops, passed })         // everything goes on the day it was grown: nothing to look up
  // a delivery can be cut days before it goes out, so look a week past the last day
  const { needs, dates } = await cropNeeds(db, userId, from, addDays(to, (cut.length ? 7 : 0) + (moves.size ? 7 : 0)), crops)
  const harvested = await cutBetween(db, userId, from, to)
  return planHarvest({ cut, ahead, moves, sowings, from, to, needs, dates, crops, harvested, passed })
}

/** What to cut from `from` to `to`. Always worked out from today on, because what is left later depends on what is cut first. */
export async function harvestPlan(db, userId, from, to, today = todayIso()) {
  const settings = await loadSettings(db, userId), cut = cuttingDays(settings)
  const { sowings } = await onTheShelf(db, userId)
  const moves = await loadMoves(db, userId, 'harvest')
  const days = await planFor(db, userId, { cut, ahead: cutsAhead(settings), moves, sowings, from: today, to })
  return { from, to, cutting_days: cut, harvest_on_delivery_day: !settings.harvest_days?.length, days: days.filter((d) => d.date >= from) }
}
