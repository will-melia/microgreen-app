import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { cutParts } from './planned.js'
import { shortName } from './art/art.jsx'
import { toast, tryTo } from './kit.jsx'
import { NONE, addDays, daysBetween, day10, fmtShort, grams, groupBy, isoDow, isoToday, money, plural, sum } from './lib.js'

// The things you do all day, each in one tap, each with an Undo. Every page uses these, so they always behave the same.

const refresh = (what) => { invalidate(...CHANGES[what]) }

/**
 * Sow: rows = [{ crop_id, crop_name, trays }]. The day, seed bag, grams of seed and medium are filled in by the app.
 * A row can also have `ways`: [{ trays, seed, medium, note }], some of its trays done differently. With `trial` they are kept side by side
 * with the rest under Trials.
 */
export const sow = (rows, { on } = {}) => tryTo(async () => {
  const done = [], trials = []
  const put = async (r, trays, extra) => {
    const x = await write('/api/plantings', { body: { crop_id: r.crop_id, trays, ...extra, ...(on && on !== isoToday() ? { sown_on: on } : {}) } })
    done.push({ ...x, added: trays })
    return x.id
  }
  for (const r of rows) {
    const ways = r.ways ?? NONE, rest = r.trays - sum(ways, (w) => w.trays)
    const arms = rest > 0 ? [{ variant: 'Usual', trays: rest, planting_id: await put(r, rest) }] : []
    for (const w of ways) {
      const planting_id = await put(r, w.trays, { ...(w.seed ? { seed_g_per_tray: Number(w.seed) } : {}), ...(w.medium ? { medium: w.medium } : {}), ...(w.note ? { notes: w.note } : {}) })
      arms.push({ variant: wayName(w), trays: w.trays, planting_id })
    }
    if (!r.trial || !ways.length) continue
    const changed = [ways.some((w) => w.seed) && 'Seed weight', ways.some((w) => w.medium) && 'Compost', ways.some((w) => w.note) && 'Note'].filter(Boolean).join(', ')
    const t = await write('/api/experiments', { body: { title: `${shortName(r.crop_name)}: ${ways.map(wayName).join(' / ')}`.slice(0, 120), variable: changed, crop_id: r.crop_id, status: 'running', started_on: on ?? isoToday() } })
    trials.push(t.id)
    for (const a of arms) await write('/api/experiment-trays', { body: { experiment_id: t.id, ...a } })
  }
  refresh('trays'); invalidate('/api/experiment')
  const n = sum(rows, (r) => r.trays)
  toast(`${rows.length === 1 ? `${plural(n, 'tray')} of ${shortName(rows[0].crop_name)} sown` : `${plural(n, 'tray')} sown`}${trials.length ? `, ${plural(trials.length, 'trial')} started` : ''}`, {
    undo: async () => {
      for (const id of trials) await write(`/api/experiments/${id}`, { method: 'DELETE' })
      // newest first. A sowing that joined an earlier one goes back to what it was; a new one goes altogether (and its bag closes again)
      const have = new Map()
      for (const d of [...done].reverse()) {
        const now = have.get(d.id) ?? d.trays ?? d.added, left = now - d.added
        have.set(d.id, left)
        await (left > 0 ? write(`/api/plantings/${d.id}`, { method: 'PATCH', body: { trays: left } }) : write(`/api/plantings/${d.id}`, { method: 'DELETE' }))
      }
      refresh('trays'); invalidate('/api/experiment')
    },
  })
})

/** "25 g seed, Coir": one way of doing some trays, in a few words. */
export const wayName = (w) => [w.seed && `${w.seed} g seed`, w.medium, w.note].filter(Boolean).join(', ').slice(0, 80)

/** Make a row of the sowing plan (useSowPlan) come to `n` trays still to sow; 0 leaves it out. Kept until you put it back. */
export const setSowTrays = async (row, n) => {
  let left = n
  const changes = row.parts.map((p, i) => {
    const take = i === row.parts.length - 1 ? left : Math.min(left, p.trays_to_sow)
    left -= take
    return { crop_id: row.crop_id, days: p.plan_days, trays: p.already_sown + take }
  })
  await write('/api/sow-changes', { body: { changes } })
  await invalidate(...CHANGES.days)
}
/** Go back to what the orders work out to. */
export const resetSow = async (row) => {
  await write('/api/sow-changes', { body: { changes: row.parts.map((p) => ({ crop_id: row.crop_id, days: p.plan_days, trays: null })) } })
  await invalidate(...CHANGES.days)
}
export const dropSow = (row) => tryTo(async () => {
  const before = row.parts.map((p) => ({ crop_id: row.crop_id, days: p.plan_days, trays: p.changed ? p.trays_needed : null }))
  await setSowTrays(row, 0)
  toast(`${shortName(row.crop_name)} taken off`, { undo: async () => { await write('/api/sow-changes', { body: { changes: before } }); await invalidate(...CHANGES.days) } })
})

/** Harvest trays from one shelf tile, or of one crop (`ids` = its sowings; the oldest go first). `weight` (grams) can wait; it is for all the trays, or only `weighed` of them. `each` = their own weights, if weighed one by one. */
export const harvest = (g, { trays = g.trays_remaining, weight = null, weighed = trays, each = null, on } = {}) => tryTo(async () => {
  const r = await write('/api/harvests', { body: { planting_ids: g.ids ?? [g.id], trays, yield_g: weight, ...(each ? { tray_weights: each } : {}), ...(weight != null && weighed < trays ? { weighed_trays: weighed } : {}), ...(on && on !== isoToday() ? { harvested_on: on } : {}) } }, CHANGES.trays)
  toast(`${plural(trays, 'tray')} of ${shortName(g.crop_name)} harvested${weight == null ? ', not weighed' : `, ${grams(weight)}${weighed < trays ? ` from ${plural(weighed, 'tray')}` : ''}`}`, {
    undo: async () => { for (const id of r.ids ?? [r.id]) await write(`/api/harvests/${id}`, { method: 'DELETE' }); refresh('trays') },
  })
})

export const bin = (g, { trays, reason }) => tryTo(async () => {
  // a tile can stand for several sowings: take the trays from each in turn
  const ids = g.ids ?? [g.id], made = []
  let left = trays
  for (const p of g.parts ?? [g]) {
    if (left <= 0 || !ids.includes(p.id)) continue
    const take = Math.min(left, p.trays_remaining)
    if (take > 0) { made.push((await write('/api/discards', { body: { planting_id: p.id, trays: take, reason } })).id); left -= take }
  }
  refresh('trays')
  toast(`${plural(trays, 'tray')} thrown away`, { undo: async () => { for (const id of made) await write(`/api/discards/${id}`, { method: 'DELETE' }); refresh('trays') } })
})

export const deliver = (orders) => tryTo(async () => {
  for (const o of orders) await write(`/api/orders/${o.id}/deliver`, { body: {} })
  refresh('orders')
  toast(orders.length === 1 ? `${orders[0].customer_name}: delivered` : `${orders.length} orders delivered`, {
    undo: async () => { for (const o of orders) await write(`/api/orders/${o.id}`, { method: 'PATCH', body: { status: 'confirmed' } }); refresh('orders') },
  })
})

/** Everything (or `amount` of it) a customer owes, or only the invoices in `order_ids`, paid today the way they usually pay. */
export const pay = ({ customer_id, name, owed, method, order_ids, amount = owed, paid_on }) => tryTo(async () => {
  const r = await write(`/api/customers/${customer_id}/payments`, { body: { amount: Math.round(amount * 100) / 100, method, order_ids, ...(paid_on ? { paid_on } : {}) } }, CHANGES.orders)
  const what = !order_ids ? '' : r.payments.length > 3 ? ` for ${r.payments.length} invoices` : ` for ${r.payments.map((p) => fmtShort(p.delivery_date)).join(', ')}`
  toast(`${money(amount)} from ${name}${what}`, { undo: async () => { for (const p of r.payments) await write(`/api/order-payments/${p.id}`, { method: 'DELETE' }); refresh('orders') } })
})

/** Everything ever sold: your products, and the one-offs made on an order. For showing what is in a line, never for choosing from. */
export function useSoldProducts() {
  const products = useResource(keys.products).data?.items ?? NONE
  const oneOffs = useResource(keys.oneOffs).data?.items ?? NONE
  return (id) => products.find((p) => p.id === id) ?? oneOffs.find((p) => p.id === id)
}

// ---- what there is to do -------------------------------------------------------------------------------------------

/** The next few delivery days: your delivery days from Setup, or simply the next days when none are set. */
export function useDeliveryDays(n = 4) {
  const days = useResource(keys.settings).data?.settings.delivery_days ?? NONE
  const out = []
  for (let i = 0; out.length < n && i < 28; i++) { const d = addDays(isoToday(), i); if (!days.length || days.includes(isoDow(d))) out.push(d) }
  return out
}

export const HOW = [['bank_transfer', 'Bank'], ['cash', 'Cash'], ['card', 'Card'], ['other', 'Other']]
/** Who owes what: one row per customer, the longest overdue first, with how they paid last time. */
export function useOwed() {
  const items = useResource(keys.receivables).data?.items ?? NONE
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const customers = useResource(keys.customers).data?.items ?? NONE
  return [...groupBy(items, (r) => r.customer_id).values()].map((rows) => {
    const id = rows[0].customer_id
    const last = orders.filter((o) => o.customer_id === id).flatMap((o) => o.payments ?? NONE).sort((a, b) => b.paid_on.localeCompare(a.paid_on) || b.id - a.id)[0]
    const terms = customers.find((c) => c.id === id)?.terms
    return {
      customer_id: id, name: rows[0].customer_name, rows, owed: sum(rows, (r) => r.balance_owed), overdue: Math.max(...rows.map((r) => r.days_overdue)),
      due_on: rows.map((r) => r.due_on).sort()[0], method: last?.method ?? (terms === 'cash' ? 'cash' : 'bank_transfer'),
    }
  }).sort((a, b) => b.overdue - a.overdue || a.due_on.localeCompare(b.due_on) || b.owed - a.owed)
}

const LATE = 3                                                  // a sowing missed by more than this will not be ready in time, so it stops nagging
/** What to sow: one entry per crop and day. Anything missed in the last three days moves to today; anything older is listed as too late. */
export function useSowPlan() {
  const res = useResource(keys.forecast())
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const today = isoToday()
  const todo = [], tooLate = [], left = []                          // left = taken off, or cut down, by you
  for (const i of res.data?.items ?? NONE) {
    if (!(i.trays_to_sow > 0)) {
      if (i.changed && i.planned_trays > i.trays_needed && daysBetween(i.sow_by, today) <= LATE) left.push({ crop_id: i.crop_id, crop_name: i.crop_name, day: i.sow_by < today ? today : i.sow_by, trays: i.planned_trays - i.trays_needed, plan_days: i.plan_days, parts: [i] })
      continue
    }
    if (daysBetween(i.sow_by, today) > LATE) tooLate.push(i)
    else todo.push({ ...i, day: i.sow_by < today ? today : i.sow_by, late: i.sow_by < today })
  }
  const rows = [...groupBy(todo, (i) => `${i.crop_id}|${i.day}`).values()].map((g) => {
    const tip = guide.find((x) => x.crop_id === g[0].crop_id)
    const trays = sum(g, (x) => x.trays_to_sow)
    const planned = sum(g, (x) => Math.max(0, x.planned_trays - x.already_sown))
    return { crop_id: g[0].crop_id, crop_name: g[0].crop_name, day: g[0].day, trays, parts: g, plan_days: g.flatMap((x) => x.plan_days ?? []), changed: g.some((x) => x.changed), planned, medium: tip?.medium ?? '', seed_each: Number(tip?.seed_g_per_tray) || null, estimated: g[0].yield_estimated === true, late: g.some((x) => x.late), deliveries: g.flatMap((x) => x.deliveries), seed_g: tip?.seed_g_per_tray ? trays * Number(tip.seed_g_per_tray) : null, soak: Number(tip?.soak_hours) || 0 }
  }).sort((a, b) => a.day.localeCompare(b.day) || a.crop_name.localeCompare(b.crop_name))
  return { res, rows, tooLate, left, missing: res.data?.missing, uncovered: res.data?.uncovered }
}

/**
 * The trays on the shelves, one entry per crop and sowing day. `due` is its normal ready date (sown + the crop's growing days) and never moves with
 * orders. `ready` is the next day it can be cut: never a day you do not harvest on. `planned` is what the harvest plan takes from it, day by day,
 * so a tray promised to one day is not offered again on another.
 */
export function useShelf() {
  const res = useResource(keys.plantings)
  const plan = useResource(keys.harvestPlan).data
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const today = isoToday()
  const cutting = plan?.days.find((d) => d.date >= today)                    // the first harvest day from today on
  const toCut = cutting?.date === today ? cutting.items : NONE
  const live = (res.data?.plantings ?? NONE).filter((p) => p.trays_remaining > 0)
  const cuts = new Map()                                                     // planting id -> the days the plan cuts from it
  for (const d of plan?.days ?? NONE) {
    for (const i of d.items) {
      for (const p of cutParts(i)) if (p.trays > 0) cuts.set(p.planting_id, [...(cuts.get(p.planting_id) ?? []), { day: d.date, trays: p.trays, ordered: p.ordered }])
    }
  }
  const rows = [...groupBy(live, (p) => `${p.crop_id}|${day10(p.sown_on)}`).values()].map((parts) => {
    const p = parts[0], g = guide.find((x) => x.crop_id === p.crop_id)
    const sown = day10(p.sown_on), due = day10(p.expected_harvest_on) || null
    const ready = !p.opens_on ? null : p.opens_on > today ? p.opens_on : cutting?.date ?? today
    const age = daysBetween(sown, today), total = due ? daysBetween(sown, due) : null
    const item = toCut.find((i) => i.crop_id === p.crop_id), ids = parts.map((x) => x.id)
    const mine = ids.flatMap((id) => cuts.get(id) ?? [])
    const planned = [...groupBy(mine, (c) => c.day).entries()].map(([day, list]) => ({ day, trays: sum(list, (c) => c.trays), ordered: sum(list, (c) => c.ordered) })).sort((a, b) => a.day.localeCompare(b.day))
    const suggest = sum((item?.parts ?? NONE).filter((x) => ids.includes(x.planting_id)), (x) => x.trays)
    const dark = Number(g?.blackout_days) || 0
    return {
      key: `${p.crop_id}|${sown}`, crop_id: p.crop_id, crop_name: p.crop_name, ids, parts, sown, due, ready, age, total, planned,
      trays: sum(parts, (x) => x.trays), trays_remaining: sum(parts, (x) => x.trays_remaining),
      // how many of them to cut today; `unsure` = there are orders, but nobody has said what a tray gives
      suggest, unsure: item?.needed === null && plan.cutting_days.length > 0,
      covered: age < dark, uncover: dark ? addDays(sown, dark) : null, grown: total ? Math.min(1, age / total) : Math.min(1, age / 10),
      is_ready: (due != null && due <= today) || suggest > 0,
    }
  }).sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9') || a.crop_name.localeCompare(b.crop_name))
  return { res, rows }
}

/** "4 Pea, 2 Radish": an order in a few words. */
/** The things in an order. A 'receipt' line is only a total (imported history), so it is not one of them. */
export const items = (o) => (o.lines ?? NONE).filter((l) => l.unit !== 'receipt')
export const orderWords = (o) => items(o).map((l) => `${l.qty_delivered ?? l.qty_ordered} ${shortName(l.name)}`).join(', ') || (o.lines?.length ? 'Total only, no items recorded' : '')
