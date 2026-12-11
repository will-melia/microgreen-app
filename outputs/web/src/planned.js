// The harvest plan read from the screens' side: which trays of a planned cut are for orders, and what a planned cut fills into the harvest form.
// Plain functions with no React, so they can be tested (server/test/planning.test.js).
import { NONE, day10, fmtDay, grams, sum } from './lib.js'

/** How many of an item's planned trays are for orders; the rest are only there because it is their last cutting day. */
export const forOrders = (i) => Math.max(0, i.suggested - (i.spare ?? 0))

/** The same cut, sowing by sowing (oldest first, which is how they are cut): [{ planting_id, trays, ordered, available }]. */
export function cutParts(i) {
  let left = forOrders(i)
  return i.parts.map((p) => { const ordered = Math.min(left, p.trays); left -= ordered; return { ...p, ordered } })
}

/** One planned cut as the tray panel wants it: every sowing it can come from, with the plan's day and number filled in. */
export function plannedTray(shelf, item, day) {
  const ids = item.parts.map((p) => p.planting_id)
  const parts = shelf.flatMap((r) => r.parts).filter((p) => ids.includes(p.id)).sort((a, b) => day10(a.sown_on).localeCompare(day10(b.sown_on)) || a.id - b.id)
  if (!parts.length) return null
  const used = new Set(item.parts.filter((p) => p.trays > 0).map((p) => p.planting_id))
  const from = parts.filter((p) => used.has(p.id)), first = from[0] ?? parts[0]
  const row = shelf.find((r) => r.ids.includes(first.id))
  const due = (from.length ? from : [first]).map((p) => day10(p.expected_harvest_on)).sort().at(-1) || null
  const have = sum(parts, (p) => p.trays_remaining)
  return {
    g: { ...row, key: `plan|${day}|${item.crop_id}`, ids: parts.map((p) => p.id), parts, due, sown: day10(first.sown_on), trays_remaining: have, suggest: Math.min(have, item.suggested), planned: NONE },
    planned: { day, trays: Math.min(have, item.suggested) || 1, ordered: forOrders(item), deliveries: item.deliveries, ...(item.part_g > 0 ? { snip: item.part_g, snip_from: item.parts.find((p) => p.part_g > 0).planting_id, whole: item.suggested } : {}) },
  }
}

/**
 * Every batch (one crop sown on one day) as it should stand on `day`: `left` is what is on the shelf less what the plan cuts before then, `take` what it
 * cuts that day. `shelf` = useShelf().rows.
 */
export function batchesOn(shelf, cropId, day) {
  return shelf.filter((r) => r.crop_id === cropId).sort((a, b) => a.sown.localeCompare(b.sown)).map((r) => {
    const before = r.planned.filter((c) => c.day < day)
    return {
      row: r, sown: r.sown, due: r.due, opens: r.parts[0]?.opens_on ?? null, onShelf: r.trays_remaining, before,
      take: sum(r.planned.filter((c) => c.day === day), (c) => c.trays),
      snip: sum(r.planned.filter((c) => c.day === day), (c) => c.g ?? 0), snipped: r.snipped ?? 0,
      left: Math.max(0, r.trays_remaining - sum(before, (c) => c.trays)),
      later: r.planned.filter((c) => c.day > day),
    }
  })
}

/** A batch in words: { tone: 'ready' | 'wait' | 'gone', label, more }. */
export function batchState(b, day, today) {
  const on = (d) => (d === today ? 'today' : fmtDay(d))
  const what = (c) => [c.trays > 0 && `${c.trays}`, c.g > 0 && grams(c.g)].filter(Boolean).join(' and ')
  const cuts = (list) => list.map((c) => `${what(c)} ${c.day === today ? 'today' : `on ${fmtDay(c.day)}`}`).join(', ')
  if (!b.left) return { tone: 'gone', label: 'Used up', more: `planned to be cut: ${cuts(b.before)}` }
  const grown = b.due && b.due <= day, early = !grown && b.opens && b.opens <= day
  const label = !b.due ? 'No growing days set' : grown ? (b.due === day ? `Ready ${on(day)}` : `Ready since ${on(b.due)}`) : early ? `Can cut early, ready ${on(b.due)}` : `Not ready until ${on(b.due)}`
  const more = [
    !grown && !early && b.opens && b.opens < b.due && `can be cut from ${on(b.opens)}`,
    b.before.length > 0 && `after ${cuts(b.before)}`,
    b.take > 0 && `${b.take} to cut ${on(day)}`,
    b.snip > 0 && `${grams(b.snip)} to snip ${on(day)}`,
    b.later.length > 0 && `planned: ${cuts(b.later.slice(0, 2))}`,
  ].filter(Boolean).join(' · ')
  return { tone: grown || early ? 'ready' : 'wait', label, more }
}
