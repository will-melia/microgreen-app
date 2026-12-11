// The harvest plan read from the screens' side: which trays of a planned cut are for orders, and what a planned cut fills into the harvest form.
// Plain functions with no React, so they can be tested (server/test/planning.test.js).
import { NONE, day10, sum } from './lib.js'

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
    planned: { day, trays: Math.min(have, item.suggested) || 1, ordered: forOrders(item), deliveries: item.deliveries },
  }
}
