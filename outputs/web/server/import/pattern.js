// What a farm's history says about deliveries: what went out each time, what each item cost, and who takes the same thing on the
// same day every week or fortnight. Spreadsheets rarely list standing orders; their sales and packing tabs show them.
// Pure functions, so the same history always gives the same answer.
import { addDays, daysApart, isoDow } from '../dates.js'

const mondayOf = (iso) => addDays(iso, 1 - isoDow(iso))
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : null }

/** "2x Large mix + 1x Small mix" -> [{ name, qty }]. A name with no number is one of it. */
export function parseItems(text) {
  const out = []
  for (const part of String(text ?? '').split(/\s*(?:\+|;|\n)\s*/)) {
    if (!part.trim()) continue
    let m = /^(\d+)\s*[x×*]\s*(.+)$/i.exec(part.trim()), qty, name
    if (m) [, qty, name] = m
    else if ((m = /^(.+?)\s*[x×*]\s*(\d+)$/i.exec(part.trim()))) [, name, qty] = m
    else [qty, name] = [1, part]
    if (Number(qty) > 0 && Number(qty) <= 100000 && name.trim()) out.push({ name: name.trim().slice(0, 120), qty: Number(qty) })
  }
  return out
}

/** How big one of these is beside a large one: only used to share out a basket's known total when nothing else prices an item. */
export function sizeOf(name) {
  const grams = /(\d+)\s*g\b/i.exec(name)
  if (grams) return Number(grams[1]) / 200
  if (/\b(extra large|xl|xxl)\b/i.test(name)) return 1.4
  if (/\bsmall\b/i.test(name)) return 0.4
  if (/\b(medium|med)\b/i.test(name)) return 0.6
  return 1
}

/**
 * Share a sale's total across its items. -> { lines: [{ name, qty, each }], rest } with each and rest to 4 places and
 * sum(qty * each) + rest exactly the total, so the money is never changed by being itemised.
 */
export function priceItems(total, items, priceOf) {
  const known = items.map((i) => ({ ...i, known: priceOf(i.name) }))
  // one unit of size in money, taken from the items that do have a price, so the others are on the same scale
  const scale = median(known.filter((i) => i.known > 0).map((i) => i.known / sizeOf(i.name))) ?? 1
  const weighted = known.map((i) => ({ ...i, w: i.known > 0 ? i.known : sizeOf(i.name) * scale }))
  const whole = Math.round(total * 10_000), sum = weighted.reduce((a, i) => a + i.qty * i.w, 0)
  const lines = weighted.map((i) => ({ name: i.name, qty: i.qty, units: Math.floor((whole * i.w) / sum) }))
  let rest = whole - lines.reduce((a, l) => a + l.qty * l.units, 0)
  for (const l of [...lines].sort((a, b) => a.qty - b.qty)) { const add = Math.floor(rest / l.qty); l.units += add; rest -= add * l.qty }
  return { lines: lines.map((l) => ({ name: l.name, qty: l.qty, each: l.units / 10_000 })), rest: rest / 10_000 }
}

export const basketKey = (items) => [...items].map((i) => `${i.qty}|${i.name.toLowerCase()}`).sort().join('+')

/** Visits a day apart are one delivery written down twice (packed one day, entered the next): the packing day is kept. */
function joinVisits(visits) {
  const out = []
  for (const v of [...visits].sort((a, b) => a.date.localeCompare(b.date))) {
    const last = out.at(-1)
    if (last && daysApart(last.date, v.date) <= 1) {
      if (v.items && !last.items) Object.assign(last, { date: v.date, items: v.items })
      last.amount = Math.max(last.amount ?? 0, v.amount ?? 0)
    } else out.push({ ...v })
  }
  return out
}

/** The basket of each visit: what was written down, else what was in the last basket that cost the same. */
function fillBaskets(visits) {
  const byAmount = new Map()
  for (const v of visits) if (v.items && v.amount > 0) byAmount.set(v.amount, v.items)
  const seen = new Map()
  return visits.map((v) => {
    const items = v.items ?? seen.get(v.amount) ?? byAmount.get(v.amount) ?? null
    if (v.items && v.amount > 0) seen.set(v.amount, v.items)
    return { ...v, items }
  })
}

/** The basket they take, if they take the same one nearly every time. */
function usualBasket(visits) {
  const known = visits.filter((v) => v.items)
  const mode = (list) => {
    const n = new Map()
    for (const v of list) n.set(basketKey(v.items), (n.get(basketKey(v.items)) ?? 0) + 1)
    return [...n].sort((a, b) => b[1] - a[1])[0] ?? [null, 0]
  }
  let [key, n] = mode(known.slice(-4))
  if (n < 3) {                                       // or two thirds of a longer run, back to normal the last time
    [key, n] = mode(known.slice(-6))
    if (n < 4 || basketKey(known.at(-1).items) !== key) return null
  }
  return known.findLast((v) => basketKey(v.items) === key)
}

/**
 * One customer's habit. visits = [{ date, amount, items: [{ name, qty }] | null }], openWeeks = Mondays on which the farm delivered
 * to anybody (a week it was shut does not count against anyone), end = the last day the records cover.
 * -> null when there is no habit, else { every: 7 | 14, weekday, last, state: 'steady' | 'varies' | 'stopped' | 'unknown', usual }
 */
export function habit(visits, openWeeks, end) {
  const all = fillBaskets(joinVisits(visits)).filter((v) => v.date <= end)
  const recent = all.filter((v) => daysApart(v.date, end) <= 84)
  if (recent.length < 3) return null
  const weeks = [...openWeeks].sort()
  const tail = recent.slice(-5).map((v) => mondayOf(v.date))
  const open = tail.slice(1).map((w, i) => weeks.indexOf(w) - weeks.indexOf(tail[i])).filter((g) => g > 0)
  const calendar = tail.slice(1).map((w, i) => daysApart(tail[i], w) / 7).filter((g) => g > 0)
  if (calendar.length < 2) return null
  const typical = median(calendar)
  const weekly = typical < 1.5 && open.filter((g) => g === 1).length >= Math.min(3, open.length)
  // fortnightly has to have been so more than once, with no long silence in the middle
  const fortnightly = typical >= 1.5 && typical <= 2.5 && calendar.filter((g) => g === 2).length >= 2 && Math.max(...calendar) <= 4
  const every = weekly ? 7 : fortnightly ? 14 : null
  if (!every) return null

  const days = recent.slice(-4).map((v) => isoDow(v.date))
  const weekday = [...days].reverse().sort((a, b) => days.filter((d) => d === b).length - days.filter((d) => d === a).length)[0]
  const last = recent.at(-1).date
  // how many times they were due since, and did not come
  let missed = 0
  for (let week = addDays(mondayOf(last), every); addDays(week, weekday - 1) < end; week = addDays(week, every)) if (every === 14 || openWeeks.has(week)) missed++
  const usual = usualBasket(recent)
  const state = missed > 1 ? 'stopped' : !recent.some((v) => v.items) ? 'unknown' : usual ? 'steady' : 'varies'
  return { every, weekday, last, state, usual }
}

/** The next day on or after `from` that this habit falls on. */
export function nextDue({ every, weekday, last }, from) {
  let day = addDays(mondayOf(last), every + weekday - 1)
  while (day < from) day = addDays(day, every)
  return day
}
