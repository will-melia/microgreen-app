import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { toast, tryTo } from './kit.jsx'
import { DAY_LONG, NONE, isoDow, isoToday, midDay, plural } from './lib.js'

// Changing the day of something, once, each with an Undo. (MoveDay.jsx is the sheet that asks.)

export const useDayMoves = () => useResource(keys.dayMoves).data?.moves ?? NONE

/** The usual days whose work is on `day` now: for sowing from the plan, for harvesting from your harvest days. `plan_days` come from useSowPlan. */
export function usualDays(kind, day, moves, { rows = NONE, cutting } = {}) {
  const here = moves.filter((m) => m.kind === kind && m.to === day).map((m) => m.from)
  if (kind === 'sow') return [...new Set([...rows.filter((r) => r.day === day).flatMap((r) => r.plan_days), ...here])]
  const usual = cutting && (!cutting.length || cutting.includes(isoDow(day))) && !moves.some((m) => m.kind === kind && m.from === day)
  return [...new Set([...(usual ? [day] : []), ...here])]
}

const send = async (kind, list) => { await write('/api/day-moves', { body: { kind, moves: list } }); await invalidate(...CHANGES.days) }

/** Move the sowing or harvest whose usual days are `froms` to `to`. to = the usual day puts it back. */
export const moveWork = (kind, froms, to, moves, note = '') => tryTo(async () => {
  const before = froms.map((from) => ({ from, to: moves.find((m) => m.kind === kind && m.from === from)?.to ?? from }))
  await send(kind, froms.map((from) => ({ from, to: to ?? from })))
  const what = kind === 'sow' ? 'Sowing' : 'Harvest'
  toast(to ? `${what} moved to ${midDay(to)}${note}` : `${what} put back`, { undo: () => send(kind, before) })
})

/** Move deliveries to another day. Standing orders carry on as they are. */
export const moveOrders = (orders, to, note = '') => tryTo(async () => {
  const set = async (list) => {
    for (const [id, delivery_date] of list) await write(`/api/orders/${id}`, { method: 'PATCH', body: { delivery_date } })
    await invalidate(...CHANGES.orders)
  }
  await set(orders.map((o) => [o.id, to]))
  toast(`${orders.length === 1 ? `${orders[0].customer_name}: delivery` : plural(orders.length, 'delivery', 'deliveries')} moved to ${midDay(to)}${note}`, {
    undo: () => set(orders.map((o) => [o.id, o.delivery_date])),
  })
})

const DOING = { sow: 'Sowing', harvest: 'Harvesting', deliver: 'Delivering' }
/** From now on: what was on weekday `from` is on weekday `to`. */
export const moveWeekday = (kind, from, to) => tryTo(async () => {
  const r = await write('/api/week-days', { body: { kind, from, to } })
  await invalidate(...CHANGES.days)
  const also = r.standing ? `, ${plural(r.standing, 'standing order')} too` : r.crops ? `, ${plural(r.crops, 'crop')} too` : ''
  toast(`${DOING[kind]} moved from ${DAY_LONG[from]} to ${DAY_LONG[to]}${also}${r.starts_on > isoToday() ? `, from ${midDay(r.starts_on)}` : ''}`)
})
