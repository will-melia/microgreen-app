// The farm picture: one page of plain text, made fresh for every question, so most everyday questions need no lookup at all.
// Today and the next 7 days (deliveries, cutting, sowing), every batch growing with its week colour, who owes what,
// anything that needs attention, and the names of the customers, products and crops in use. Aim: 6,000 tokens or fewer.
// Everything comes from the same routes the pages use (api.js), so it says what the screens say.
import { addDays } from '../dates.js'
import { tagger } from '../../src/tags.js'

const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
const LONG = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const WEEKDAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
export const day10 = (d) => (typeof d === 'string' ? d.slice(0, 10) : d)
export const dayWords = (d) => (d ? DAY.format(new Date(`${day10(d)}T12:00:00Z`)) : '')
export const longDay = (d) => LONG.format(new Date(`${day10(d)}T12:00:00Z`))
export const moneyIn = (currency = 'GBP') => {
  const f = new Intl.NumberFormat('en-GB', { style: 'currency', currency })
  return (n) => (n == null ? '?' : f.format(Math.round(n * 100) / 100))
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const cap = (list, n, more = (k) => `and ${k} more`) => (list.length > n ? [...list.slice(0, n), more(list.length - n)] : list)

/** The week colour of each sowing, worked out as the Trays page does (src/WeekTag.jsx): planted batches plus the ones still to sow. */
export function weekTags(plantings, guide, sowPlan) {
  const days = new Map(guide.map((g) => [g.crop_id, Number(g.days_to_harvest)]))
  const dueOf = (cropId, sown) => (days.get(cropId) > 0 ? addDays(sown, Math.round(days.get(cropId))) : null)
  const tag = tagger([...plantings.map((p) => ({ crop_id: p.crop_id, sown: day10(p.sown_on), due: day10(p.expected_harvest_on) })),
    ...sowPlan.map((r) => ({ crop_id: r.crop_id, sown: day10(r.sow_by), due: dueOf(r.crop_id, day10(r.sow_by)) }))])
  return (cropId, sown, due) => tag(cropId, day10(sown), day10(due) || dueOf(cropId, day10(sown)))
}

export async function farmPicture(get, today) {
  const end = addDays(today, 6)
  const [me, settings, packing, plan, forecast, plantings, owed, breaks, customers, products, crops, guide] = await Promise.all([
    get('/api/onboarding'), get('/api/settings'), get('/api/packing', { from: today, to: end }), get('/api/harvest-plan', { from: today, to: end }),
    get('/api/forecast'), get('/api/plantings'), get('/api/receivables'), get('/api/breaks'),
    get('/api/customers', { active: 'true' }), get('/api/products', { active: 'true' }), get('/api/crops', { growing: 'true' }), get('/api/guide'),
  ])
  const s = settings.settings ?? {}
  const money = moneyIn(s.currency)
  const days = (list) => (list?.length ? list.map((d) => WEEKDAYS[d]).join(', ') : 'not set')
  const tagOf = weekTags(plantings.plantings, guide.guide, forecast.items ?? [])
  const out = []
  const line = (t = '') => out.push(t)

  line(`FARM PICTURE, worked out just now. Today is ${longDay(today)}.`)
  line(`Farm: ${me.farm?.name || 'not named yet'}${me.farm?.town ? `, ${me.farm.town}` : ''}. Money is in ${s.currency || 'GBP'}. Sowing days: ${days(s.planting_days)}. Cutting days: ${days(s.harvest_days)}. Delivery days: ${days(s.delivery_days)}. Usual unit: ${s.default_unit || 'not set'}.`)
  if (me.me?.displayName) line(`You are talking to ${me.me.displayName}${me.me.jobTitle ? ` (${me.me.jobTitle})` : ''}.`)
  const away = (breaks.items ?? []).filter((b) => b.last_day >= today)
  if (away.length) {
    line(`Time off coming: ${away.map((b) => {
      const what = ['sowing', 'harvesting', 'delivering'].filter((k) => b[k]).join(', ')
      return `${b.customer_name ? `${b.customer_name} takes no deliveries` : `no ${what}`} ${dayWords(b.first_day)} to ${dayWords(b.last_day)}${b.note ? ` (${b.note})` : ''} [time off ${b.id}]`
    }).join('; ')}.`)
  }

  // ---- the next 7 days
  line(); line('THE NEXT 7 DAYS')
  const packDay = new Map((packing.days ?? []).map((d) => [d.date, d]))
  const cutDay = new Map((plan.days ?? []).map((d) => [d.date, d]))
  const sowRows = (forecast.items ?? []).filter((r) => r.trays_to_sow > 0)
  for (let i = 0; i < 7; i++) {
    const d = addDays(today, i)
    const p = packDay.get(d), c = cutDay.get(d)
    const sow = sowRows.filter((r) => (i === 0 ? day10(r.sow_by) <= d : day10(r.sow_by) === d))
    const parts = []
    if (p?.orders?.length) {
      const drops = p.orders.map((o) => {
        const what = o.lines.length ? o.lines.map((l) => `${l.qty} ${l.name}`).join(', ') : 'no items written down'
        const flags = [o.status === 'delivered' && 'delivered', o.status === 'cancelled' && 'cancelled', o.is_estimate && 'estimate, not confirmed', o.shop_stock && (o.shop_left ? 'left at shop' : 'shop stock to leave')].filter(Boolean)
        return `${o.customer} (order ${o.id}): ${what}${flags.length ? ` [${flags.join(', ')}]` : ''}`
      })
      parts.push(`  Deliver ${plural(p.orders.length, 'drop')}: ${drops.join('; ')}.`)
      if (p.missed?.length) parts.push(`  Missed: ${p.missed.map((m) => m.customer).join(', ')}.`)
    }
    const cuts = (c?.items ?? []).filter((it) => it.suggested > 0 || it.part_g > 0 || it.short > 0)
    if (cuts.length) {
      parts.push(`  Cut: ${cuts.map((it) => {
        const what = [it.suggested > 0 && plural(it.suggested, 'whole tray'), it.part_g > 0 && `snip ${it.part_g} g from a tray`].filter(Boolean).join(' and ') || 'nothing yet'
        return `${it.crop_name} ${what}${it.short > 0 ? ` (${plural(it.short, 'tray')} short)` : ''}${it.spare > 0 ? ` (${it.spare} of those only because it is their last day)` : ''}`
      }).join('; ')}.`)
    }
    if (sow.length) parts.push(`  Sow: ${sow.map((r) => `${r.crop_name} ${plural(r.trays_to_sow, 'tray')}${day10(r.sow_by) < today ? ` (overdue, was due ${dayWords(r.sow_by)})` : ''}`).join(', ')}.`)
    line(`${dayWords(d)}${i === 0 ? ' (today)' : ''}${parts.length ? '' : ': nothing planned.'}`)
    parts.forEach((t) => line(t))
  }

  // ---- growing
  const growing = plantings.plantings.filter((p) => p.trays_remaining > 0).sort((a, b) => day10(a.expected_harvest_on ?? '9').localeCompare(day10(b.expected_harvest_on ?? '9')) || a.crop_name.localeCompare(b.crop_name))
  line(); line(`GROWING NOW: ${plural(growing.reduce((n, p) => n + p.trays_remaining, 0), 'tray')} in ${plural(growing.length, 'batch', 'batches')}`)
  for (const p of growing) {
    const t = tagOf(p.crop_id, p.sown_on, p.expected_harvest_on)
    const when = p.opens_on ? `cut ${dayWords(p.opens_on)} to ${dayWords(p.final_on)}` : `ready ${dayWords(p.expected_harvest_on)}`
    line(`- ${p.crop_name}: ${plural(p.trays_remaining, 'tray')} left, sown ${dayWords(p.sown_on)}, ${when}${t ? `, tag ${t.colour} (${t.words})` : ''}${p.held_from ? ', held back' : ''} [batch ${p.id}]`)
  }

  // ---- money owed
  const items = owed.items ?? []
  line(); line(`OWED TO YOU: ${money(owed.total_owed)} on ${plural(items.length, 'order')}`)
  const by = new Map()
  for (const o of items) {
    const c = by.get(o.customer_id) ?? { name: o.customer_name, owed: 0, n: 0, oldest: 0 }
    c.owed += o.balance_owed; c.n += 1; c.oldest = Math.max(c.oldest, o.days_overdue ?? 0)
    by.set(o.customer_id, c)
  }
  const debtors = [...by.values()].sort((a, b) => b.owed - a.owed)
  for (const c of cap(debtors, 15, (k) => ({ more: k }))) {
    line(c.more ? `- and ${c.more} more customers (get_money for all)` : `- ${c.name}: ${money(c.owed)} on ${plural(c.n, 'order')}${c.oldest > 0 ? `, oldest ${c.oldest} days overdue` : ''}`)
  }

  // ---- needs attention
  const notes = []
  for (const u of forecast.uncovered ?? []) notes.push(`${u.crop_name} is ${plural(u.trays_short, 'tray')} short for the cut on ${dayWords(u.cut_on)}${u.next ? `; next batch ready ${dayWords(u.next.ready_on)}` : ''}.`)
  for (const r of (forecast.items ?? []).filter((x) => x.swap)) {
    notes.push(`${r.crop_name} is short for ${dayWords(r.deliveries.map((d) => d.date).sort().at(-1))}, but spare ${r.swap.with.map((s) => `${s.crop_name} (${s.grams} g)`).join(' and ')} in the same mixes makes it up: ${plural(r.swap.trays, 'tray')} fewer to sow.`)
  }
  for (const c of forecast.cannot_grow ?? []) notes.push(`Cannot grow in time: ${c.crop_name ?? c.name ?? JSON.stringify(c)}.`)
  const miss = forecast.missing ?? {}
  for (const [k, words] of [['pack_weights', 'no pack weight'], ['product_crops', 'no contents'], ['mix_components', 'a mix with no parts'], ['yield', 'no yield per tray'], ['days_to_harvest', 'no days to grow']]) {
    if (miss[k]?.length) notes.push(`Sowing plan is missing ${words} for: ${miss[k].map((x) => x.name ?? x.crop_name ?? x).join(', ')}.`)
  }
  for (const d of packing.days ?? []) {
    if (d.missing?.length) notes.push(`${dayWords(d.date)}: drops with no items written down: ${d.missing.join(', ')}.`)
    if (d.unknown?.length) notes.push(`${dayWords(d.date)}: products with no contents: ${d.unknown.join(', ')}.`)
  }
  const unpricedProducts = (products.items ?? []).filter((p) => p.unpriced?.length)
  if (unpricedProducts.length) notes.push(`Products without a price for some customers: ${unpricedProducts.map((p) => p.name).join(', ')}.`)
  line(); line('NEEDS ATTENTION'); (notes.length ? cap(notes, 20) : ['Nothing flagged.']).forEach((t) => line(`- ${t}`))

  // ---- names
  line(); line('NAMES IN USE (look up details with the tools)')
  line(`Active customers (${customers.count}): ${customers.items.map((c) => c.name).join(', ') || 'none'}. Inactive customers and prospects: use find_customers.`)
  line(`Products on sale (${products.count}): ${products.items.map((p) => p.name).join(', ') || 'none'}.`)
  line(`Crops being grown (${crops.count}): ${crops.crops.map((c) => c.name).join(', ') || 'none'}.`)
  return out.join('\n')
}
