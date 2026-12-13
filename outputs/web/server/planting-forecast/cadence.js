import { addDays, daysApart, isoDow } from '../dates.js'
import { mondayOf } from './outlook.js'

// Customer notes can contain contact details, gate codes or instructions. Only
// expose explicit frequency signals, never the raw CRM record.
export function crmCycle(text) {
  if (!text) return null
  const fortnight = /\b(fortnight(?:ly)?|bi[- ]?weekly|every (?:other|second|2|two) weeks?|alternate weeks?|every (?:14|fourteen) days?|every other (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i
  const weekly = /\b(weekly|each week|every week|every (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i
  const hints = new Set()
  for (const part of text.split(/[|;\n.!?]/)) {
    if (/\b(no|not|never|cancel\w*|stopped|paused|used to|previously|former\w*|ended|was)\b/i.test(part)) continue
    if (fortnight.test(part)) hints.add(14)
    if (weekly.test(part.replace(fortnight, ''))) hints.add(7)
  }
  return hints.size === 1 ? [...hints][0] : null
}

function usualDay(customer, days, pack) {
  const unknown = new Set(customer.unverified_sale_days)
  const verified = days.filter((d) => !unknown.has(d))
  const sample = verified.length ? verified : days
  const route = customer.route_days?.length === 1 ? customer.route_days[0] : null
  const counts = sample.map(isoDow)
  const weekday = route ?? counts.find((d) => counts.filter((x) => x === d).length >= Math.max(2, Math.floor(sample.length / 2) + 1))
  if (!weekday || (pack.delivery_days.length && !pack.delivery_days.includes(weekday))) return {}
  return { weekday, basis: route ? 'delivery route' : verified.length ? 'verified deliveries' : 'estimated from accounting dates' }
}

// Someone without a standing order who has gone well past their own usual gap has probably stopped, or orders only when
// they say so. Weeks with nothing recorded for anyone do not count as their silence. Four weeks is the least we wait.
// Sale-or-return is left alone: a sale shows only once stock is counted, so their history runs behind their deliveries.
export function goneQuiet(customer, pack) {
  if (customer.standing?.length || customer.terms === 'sale_and_return') return false
  const days = [...new Set([...(customer.visit_days ?? []), ...customer.history.filter((h) => h[3] > 0).map((h) => h[1])])]
    .filter((d) => d < pack.from).sort()
  if (!days.length) return false
  const gaps = days.slice(-7).slice(1).map((d, i) => daysApart(days.slice(-7)[i], d)).sort((a, b) => a - b)
  const usual = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0
  const unrecorded = (pack.unrecorded_weeks ?? []).filter((week) => week > days.at(-1)).length
  return daysApart(days.at(-1), pack.from) - 7 * unrecorded > Math.max(28, 2 * usual)
}

// A visit and its basket are separate observations. Use the six complete
// calendar weeks plus deliveries already made this week. The previous visit
// can corroborate an interrupted pattern, but isn't required for three visits.
export function visitPattern(customer, pack) {
  if (customer.standing?.length && customer.order_pattern === 'standing') return { source: 'rota' }
  const start = addDays(mondayOf(pack.from), -42)
  const days = [...new Set(customer.visit_days ?? customer.history.filter((h) => h[3] > 0).map((h) => h[1]))]
    .filter((d) => d < pack.from).sort()
  const recent = days.filter((d) => d >= start)
  const latest = recent.at(-1)
  const signal = customer.crm_interval_days
  const sparse = { source: 'history', visit_days: recent, likelihood: recent.length > 1 ? 'possible' : 'insufficient history' }
  if (!latest || daysApart(latest, pack.from) > 28) return { ...sparse, likelihood: 'insufficient history' }
  const gaps = new Set(pack.unrecorded_weeks)
  const sample = recent.slice(-4)
  const weeks = sample.map(mondayOf)
  const weekly = sample.length === 4 && weeks.slice(1).every((w, i) => {
    const n = daysApart(weeks[i], w) / 7
    if (n < 1 || n > 3) return false
    for (let j = 1; j < n; j++) if (!gaps.has(addDays(weeks[i], j * 7))) return false
    return true
  })
  const visits = days.slice(-3)
  const intervals = visits.slice(1).map((d, i) => daysApart(visits[i], d))
  const close = (n) => Math.abs(n - 14) <= 3
  const skipped = (n) => Math.abs(n - 28) <= 3
  const repeated = intervals.length === 2 && intervals.some(close) && intervals.every((n) => close(n) || skipped(n))
  const lastGap = intervals.at(-1)
  const fortnight = repeated || close(lastGap) || (skipped(lastGap) && (signal === 14 || gaps.has(addDays(mondayOf(latest), -14))))
    || (signal === 14 && recent.length === 1)
  const weeklyHint = signal === 7 && (recent.length === 1 || Math.abs(lastGap - 7) <= 2)
  const interval = weekly ? 7 : fortnight ? 14 : weeklyHint ? 7 : null
  if (!interval) return sparse
  const supporting = interval === 7 ? sample : repeated ? visits : recent.slice(-2)
  const day = usualDay(customer, supporting, pack)
  // Anchor to the closest usual weekday, even if a one-off crossed a weekend.
  const anchor = day.weekday ? addDays(latest, (day.weekday - isoDow(latest) + 10) % 7 - 3) : latest
  let next = addDays(anchor, interval)
  const overdue = next < pack.from && mondayOf(next) < mondayOf(pack.from) && !gaps.has(mondayOf(next))
  if (daysApart(anchor, pack.from) > interval * 2) return sparse
  while (next < pack.from && (day.weekday || mondayOf(next) < mondayOf(pack.from))) next = addDays(next, interval)
  const due_weeks = []
  for (let d = next; d <= pack.through || (!day.weekday && mondayOf(d) <= pack.through); d = addDays(d, interval)) due_weeks.push(mondayOf(d))
  const supported = weekly || repeated || (interval === signal && supporting.length >= 2)
  return { source: signal === interval ? 'CRM and history' : 'history', interval_days: interval,
    visit_days: supporting, due_weeks, ...day, likelihood: supported && !overdue ? 'likely' : 'possible' }
}

// Only fill a missing basket when the product itself repeats. Never stack a
// second guessed basket on a visit whose product has changed.
function fortnightlySlots(customer, pattern, pack) {
  if (pattern.likelihood !== 'likely' || !pattern.weekday) return []
  const dates = pattern.due_weeks.map((week) => addDays(week, pattern.weekday - 1))
  const rows = customer.history.filter((h) => pattern.visit_days.includes(h[1]) && h[3] > 0)
  const result = []
  for (const product_id of new Set(rows.map((h) => h[2]))) {
    const items = rows.filter((h) => h[2] === product_id)
    const days = new Set(items.map((h) => h[1]))
    if (days.size < 2 || !days.has(pattern.visit_days.at(-1)) || items.length !== days.size
      || !pack.products.some((p) => p.id === product_id && (p.only_for == null || p.only_for === customer.id))
      || customer.standing.some((s) => s.product_id == null || s.product_id === product_id)) continue
    const qty = items.map((h) => h[3]).sort((a, b) => a - b)
    result.push({ product_id, dates, interval_days: 14, weekday: pattern.weekday, basis: pattern.basis,
      median_units: qty.length === 3 ? qty[1] : Math.round((qty[0] + qty[1]) / 2), order_ids: items.map((h) => h[0]),
      varied_basket: days.size < pattern.visit_days.length })
  }
  return result
}

export function recurringSlots(customer, pack) {
  if (customer.terms === 'sale_and_return' || customer.order_pattern === 'standing' && customer.standing.length) return []
  const pattern = customer.visit_pattern ?? visitPattern(customer, pack)
  if (pattern.interval_days === 14) return fortnightlySlots(customer, pattern, pack)
  const slots = []
  for (const product_id of new Set(customer.history.map((h) => h[2]))) {
    if (!pack.products.some((p) => p.id === product_id && (p.only_for == null || p.only_for === customer.id))
      || customer.standing.some((s) => s.product_id == null || s.product_id === product_id)) continue
    const rows = customer.history.filter((h) => h[2] === product_id)
    // A weekly buyer can alternate products. Check that product on its own,
    // without applying a customer-wide CRM hint to each basket component.
    const item = { ...customer, history: rows, visit_days: undefined, crm_interval_days: null }
    const cycle = visitPattern(item, pack)
    if (cycle.interval_days === 14) {
      slots.push(...fortnightlySlots(item, cycle, pack))
      continue
    }
    if (cycle.interval_days !== 7 || cycle.likelihood !== 'likely' || !cycle.weekday) continue
    const recent = rows.slice(-4)
    if (recent.length < 4 || recent.some((h, i) => h[3] <= 0 || h[1] !== cycle.visit_days[i])) continue
    const dates = cycle.due_weeks.map((week) => addDays(week, cycle.weekday - 1))
    const sorted = recent.map((h) => h[3]).sort((a, b) => a - b)
    slots.push({ product_id, weekday: cycle.weekday, interval_days: 7, dates, median_units: Math.round((sorted[1] + sorted[2]) / 2),
      order_ids: recent.map((h) => h[0]), basis: cycle.basis })
  }
  return slots
}
