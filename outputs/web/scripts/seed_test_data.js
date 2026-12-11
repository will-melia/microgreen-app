#!/usr/bin/env node
// Fill ONE account with ~6 months of believable made-up data, so every page of the app has something to show.
//
//   node scripts/seed_test_data.js --email you@example.com            # refuses if the account already has data
//   node scripts/seed_test_data.js --email you@example.com --reset    # wipes that account's farm data first, then seeds
//   node scripts/seed_test_data.js --email you@example.com --dry-run  # builds everything, prints totals, writes nothing
//
// The story: a small micro-greens farm that started on --start (default 6 months before today), sells to cafés,
// restaurants, a farm shop and a veg box company on Tuesday / Friday rounds, and gets better at growing over time
// (yields climb, losses fall). Everything is derived in the right order: customers and orders first, then the trays
// that had to be sown to fill them, then harvests, seed buying, costs and payments. Deterministic (fixed random seed).
// Runs as the database owner, so it writes explicit user_id on every row. Only touches the named user.
import 'dotenv/config'
import { pool, tx } from '../server/db.js'

const args = process.argv.slice(2)
const flag = (n) => args.includes(`--${n}`)
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined }
const email = opt('email')
if (!email) { console.error('usage: node scripts/seed_test_data.js --email <address> [--reset] [--dry-run] [--start YYYY-MM-DD]'); process.exit(1) }

// ---------- small helpers ----------
let seed = 20260609
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const between = (a, b) => a + rnd() * (b - a)
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const chance = (p) => rnd() < p
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d

const D = (s) => new Date(s + 'T00:00:00Z')
const iso = (d) => d.toISOString().slice(0, 10)
const addDays = (d, n) => new Date(d.getTime() + n * 86400000)
const daysBetween = (a, b) => Math.round((b - a) / 86400000)
const isoDow = (d) => d.getUTCDay() === 0 ? 7 : d.getUTCDay()
const mondayOf = (d) => addDays(d, -(isoDow(d) - 1))

const TODAY = D(iso(new Date()))
const START = D(opt('start') || iso(addDays(TODAY, -183)))           // first sowing day is the first Tuesday on/after this
const ROTA_WEEK1 = mondayOf(START)                                    // week 1 = the week the farm started
const rotaWeek = (d) => (Math.floor(daysBetween(mondayOf(ROTA_WEEK1), d) / 7) % 2 + 2) % 2 === 0 ? 1 : 2
const DELIVERY_DAYS = [2, 5]                                          // Tue, Fri (also the sowing and harvest days)

// ---------- catalogue the story uses (crop ids are looked up by slug at run time) ----------
// seed = g sown per tray, yield = g cut per tray when the farm is "settled", days = target days sow to cut,
// pack = grams per punnet, price = £ per punnet (wholesale, until the October rise), pack/seedbag = what seed is bought in.
const CROPS = {
  'pea-tendril':           { seed: 220, yield: 430, days: 10, pack: 60, price: 3.00, soak: 8,  blackout: 3, bag: 5000, bagPrice: 21,  perKg: null, supplier: 'Greenfield Seeds' },
  'sunflower-black-oil-small-black-seeded': { seed: 180, yield: 470, days: 10, pack: 70, price: 3.00, soak: 8, blackout: 3, bag: 5000, bagPrice: 24, supplier: 'Greenfield Seeds' },
  'radish-rambo':          { seed: 40,  yield: 320, days: 7,  pack: 40, price: 3.20, soak: 0,  blackout: 3, bag: 1000, bagPrice: 17,  supplier: 'Sproutwell' },
  'rocket-cultivated':     { seed: 22,  yield: 230, days: 10, pack: 35, price: 3.40, soak: 0,  blackout: 2, bag: 500,  bagPrice: 13,  supplier: 'Sproutwell' },
  'mustard-red-giant':     { seed: 22,  yield: 250, days: 7,  pack: 35, price: 3.20, soak: 0,  blackout: 2, bag: 500,  bagPrice: 11,  supplier: 'Sproutwell' },
  'broccoli-calabrese':    { seed: 28,  yield: 260, days: 8,  pack: 40, price: 3.20, soak: 0,  blackout: 3, bag: 1000, bagPrice: 19,  supplier: 'Sproutwell' },
  'coriander':             { seed: 60,  yield: 150, days: 14, pack: 25, price: 3.80, soak: 12, blackout: 5, bag: 1000, bagPrice: 15,  supplier: 'Greenfield Seeds' },
  'basil-genovese':        { seed: 12,  yield: 130, days: 14, pack: 20, price: 4.00, soak: 0,  blackout: 4, bag: 250,  bagPrice: 12,  supplier: 'Greenfield Seeds' },
  'beetroot-bulls-blood':  { seed: 70,  yield: 200, days: 11, pack: 30, price: 3.60, soak: 6,  blackout: 4, bag: 1000, bagPrice: 14,  supplier: 'Sproutwell' },
  'cress-plain-common':    { seed: 50,  yield: 260, days: 7,  pack: 40, price: 2.60, soak: 0,  blackout: 2, bag: 1000, bagPrice: 9,   supplier: 'Greenfield Seeds' },
}
// Mixes are sold, never sown: a mix order is turned into component crops by weight.
const MIXES = {
  'rainbow-radish-trio': { pack: 40, price: 3.40, parts: { 'radish-rambo': 34, 'radish-china-rose': 33, 'radish-sango': 33 } },
  'flavour-bomb-mix':    { pack: 35, price: 3.60, parts: { 'mustard-red-giant': 40, 'rocket-cultivated': 30, 'radish-rambo': 30 } },
}
// the two extra radish varieties only ever appear inside the trio mix; they share radish-rambo's growing numbers
const ALIAS_GROWING = { 'radish-china-rose': 'radish-rambo', 'radish-sango': 'radish-rambo' }
const growing = (slug) => CROPS[slug] || CROPS[ALIAS_GROWING[slug]]
const OCT_RISE = D(iso(addDays(START, 114))).getTime()               // price rise ~ month 4
const priceRiseDate = new Date(OCT_RISE)

// ---------- customers & their standing orders ----------
// rota: [weekday, cycle, crop slug, [[from-offset-days, qty], ...]] -- quantity steps up as the customer grows.
const CUSTOMERS = [
  { key: 'cafe', name: 'Maple Street Café', type: 'cafe', pattern: 'standing', terms: 'invoice', days: 14, start: 7, discount: 0,
    contact: 'Priya', email: 'orders@maplestreetcafe.example', phone: '07700 900101', addr: '12 Maple Street', town: 'Crewkerne', postcode: 'TA18 7AA',
    notes: 'Likes pea tendril on the avocado toast. Ring ahead if short.',
    rota: [[2, 'every', 'pea-tendril', [[0, 5], [70, 6], [140, 8]]], [2, 'every', 'sunflower-black-oil-small-black-seeded', [[0, 5], [70, 6]]], [2, 'every', 'radish-rambo', [[0, 4]]],
           [5, 'every', 'sunflower-black-oil-small-black-seeded', [[0, 4], [90, 6]]], [5, 'every', 'rocket-cultivated', [[0, 4]]]] },
  { key: 'tannery', name: 'The Old Tannery Kitchen', type: 'restaurant', pattern: 'standing', terms: 'invoice', days: 30, start: 28, discount: 0.05,
    contact: 'Marcus (head chef)', email: 'kitchen@oldtannery.example', phone: '07700 900102', addr: 'The Old Tannery, Mill Lane', town: 'Crewkerne', postcode: 'TA18 8BB',
    delivery: 'Back door off the car park. Chef signs for it before 11.', notes: 'Tasting-menu garnish: wants the small punnets as fresh as possible.',
    rota: [[2, 'every', 'pea-tendril', [[0, 6], [80, 8]]], [2, 'every', 'radish-rambo', [[0, 4], [90, 6]]], [2, 'every', 'rainbow-radish-trio', [[0, 4], [100, 6]]],
           [2, 'week1', 'coriander', [[0, 4]]], [2, 'week2', 'beetroot-bulls-blood', [[0, 4]]],
           [5, 'every', 'flavour-bomb-mix', [[0, 6], [100, 8]]], [5, 'every', 'sunflower-black-oil-small-black-seeded', [[0, 6]]], [5, 'every', 'basil-genovese', [[0, 3]]]] },
  { key: 'farmshop', name: 'Hendford Farm Shop', type: 'farm_shop', pattern: 'standing', terms: 'sale_and_return', days: 30, start: 42, discount: 0.1,
    contact: 'Gwen', email: 'buying@hendfordfarmshop.example', phone: '07700 900103', addr: 'Hendford Lane', town: 'Yeovil', postcode: 'BA20 2CC',
    delivery: 'Goods-in at the side door; chiller by the dairy.', notes: 'Sale-and-return: unsold punnets come back the following Friday.',
    rota: [[5, 'every', 'pea-tendril', [[0, 6], [60, 8], [120, 10]]], [5, 'every', 'sunflower-black-oil-small-black-seeded', [[0, 6], [60, 8], [120, 10]]],
           [5, 'every', 'radish-rambo', [[0, 6], [90, 8]]], [5, 'every', 'rocket-cultivated', [[0, 4], [90, 6]]], [5, 'every', 'flavour-bomb-mix', [[60, 6]]]] },
  { key: 'harbour', name: 'Harbour & Vine', type: 'restaurant', pattern: 'mixed', terms: 'invoice', days: 30, start: 63, discount: 0,
    contact: 'Ellis', email: 'chef@harbourandvine.example', phone: '07700 900104', addr: '3 Quay Street', town: 'Lyme Regis', postcode: 'DT7 3DD',
    notes: 'Standing Tuesday order plus extras when the specials change.', adhoc: { prob: 0.45, days: [5], lines: [1, 3], qty: [3, 8] },
    rota: [[2, 'every', 'pea-tendril', [[0, 5], [90, 6]]], [2, 'every', 'mustard-red-giant', [[0, 5]]]] },
  { key: 'vegbox', name: 'Somerset Veg Box Co', type: 'online', pattern: 'standing', terms: 'prepaid', days: 0, start: 84, discount: 0.15,
    contact: 'Dan', email: 'supply@somersetvegbox.example', phone: '07700 900105', addr: 'Unit 4, Haynes Business Park', town: 'Ilminster', postcode: 'TA19 9EE',
    delivery: 'Pack-house bay 2, ring on arrival.', notes: 'Pays up front each Monday for the week. Counts as part of the veg box, so mixes sell well.',
    rota: [[2, 'every', 'pea-tendril', [[0, 10], [60, 12]]], [2, 'every', 'sunflower-black-oil-small-black-seeded', [[0, 10], [60, 12]]], [2, 'every', 'radish-rambo', [[0, 8], [60, 10]]],
           [2, 'every', 'broccoli-calabrese', [[0, 6], [60, 8]]], [2, 'every', 'rainbow-radish-trio', [[0, 6]]]] },
  { key: 'fox', name: 'The Fox & Barley', type: 'restaurant', pattern: 'random', terms: 'invoice', days: 30, start: 98, discount: 0,
    contact: 'Jo', email: 'jo@foxandbarley.example', phone: '07700 900106', addr: 'High Street', town: 'Ilminster', postcode: 'TA19 0FF',
    notes: 'Orders when the menu needs it. No set amount, so no rota.', adhoc: { prob: 0.55, days: [2, 5], lines: [2, 4], qty: [2, 8] } },
  { key: 'private', name: 'Private sales (cash)', type: 'private', pattern: 'random', terms: 'cash', days: 0, start: 21, discount: 0,
    notes: 'Neighbours and farm-gate customers, paid in cash or card on collection.', adhoc: { prob: 0.7, days: [5], lines: [1, 3], qty: [1, 4] } },
  { key: 'bluebell', name: 'Bluebell Bistro', type: 'restaurant', pattern: 'standing', terms: 'invoice', days: 30, start: 35, until: 140, active: false, discount: 0,
    contact: 'Reception', email: 'accounts@bluebellbistro.example', phone: '07700 900107', addr: 'Fore Street', town: 'Chard', postcode: 'TA20 1GG',
    notes: 'Stopped ordering in the autumn (closed for refurbishment). Last invoice still unpaid.',
    rota: [[2, 'every', 'sunflower-black-oil-small-black-seeded', [[0, 5]]], [2, 'every', 'pea-tendril', [[0, 4]]], [2, 'every', 'radish-rambo', [[0, 3]]]] },
]

// ---------- build the story in memory ----------
function build(crop) {
  const cid = (slug) => { const c = crop[slug]; if (!c) throw new Error('crop missing from catalogue: ' + slug); return c }
  const firstTue = (() => { let d = START; while (isoDow(d) !== 2) d = addDays(d, 1); return d })()
  const deliveryDates = []
  for (let d = firstTue; d <= addDays(TODAY, 7); d = addDays(d, 1)) if (DELIVERY_DAYS.includes(isoDow(d))) deliveryDates.push(d)

  const priceOf = (slug, customer, on) => {
    const base = (CROPS[slug] || MIXES[slug]).price + (on >= priceRiseDate ? 0.2 : 0)
    return round(Math.round(base * (1 - (customer.discount || 0)) * 20) / 20, 2)    // nearest 5p
  }
  const packOf = (slug) => (CROPS[slug] || MIXES[slug]).pack

  // --- orders ---
  const orders = []
  let invoiceN = 0
  for (const c of CUSTOMERS) {
    const startD = addDays(firstTue, c.start), endD = c.until != null ? addDays(firstTue, c.until) : null
    const rota = (c.rota || []).flatMap(([wd, cycle, slug, steps]) =>
      steps.map(([off, qty], i) => ({ wd, cycle, slug, qty, from: addDays(startD, off), to: steps[i + 1] ? addDays(startD, steps[i + 1][0] - 1) : (endD ? endD : null) })))
    c.rotaRows = rota
    for (const d of deliveryDates) {
      if (d < startD || (endD && d > endD)) continue
      const lines = new Map()
      for (const r of rota) {
        if (r.wd !== isoDow(d) || d < r.from || (r.to && d > r.to)) continue
        if (r.cycle !== 'every' && r.cycle !== 'week' + rotaWeek(d)) continue
        lines.set(r.slug, { qty: r.qty })
      }
      if (lines.size) orders.push({ c, d, source: 'rota', lines })
      if (c.adhoc && c.adhoc.days.includes(isoDow(d)) && chance(c.adhoc.prob)) {
        const pool = Object.keys({ ...CROPS, ...MIXES }).filter((s) => !['cress-plain-common'].includes(s) || chance(0.2))
        const n = Math.round(between(c.adhoc.lines[0], c.adhoc.lines[1]))
        const m = new Map()
        while (m.size < Math.min(n, pool.length)) m.set(pick(pool), { qty: Math.round(between(c.adhoc.qty[0], c.adhoc.qty[1])) })
        // a standing customer with extras gets them as a second (ad hoc) order only if the day has no rota order
        if (c.rotaRows && orders.some((o) => o.c === c && o.d.getTime() === d.getTime() && o.source === 'rota')) {
          const ex = orders.find((o) => o.c === c && o.d.getTime() === d.getTime() && o.source === 'rota')
          orders.push({ c, d, source: 'ad_hoc', lines: m })
          void ex
        } else orders.push({ c, d, source: 'ad_hoc', lines: m })
      }
    }
  }
  // order lines, prices, delivery, status
  let cancelled = 0
  for (const o of orders) {
    const future = o.d > TODAY
    const lateAdd = o.source === 'rota' ? 1 : Math.round(between(1, 3))
    o.orderDate = future ? TODAY : addDays(o.d, -lateAdd)
    if (o.orderDate > o.d) o.orderDate = o.d
    o.status = future ? 'confirmed' : 'delivered'
    if (!future && cancelled < 2 && o.source === 'ad_hoc' && chance(0.04)) { o.status = 'cancelled'; o.notes = 'Cancelled: menu changed, no stock needed.'; cancelled++ }
    o.lineRows = []
    for (const [slug, l] of o.lines) {
      const ordered = l.qty
      let delivered = null, returned = 0
      if (o.status === 'delivered') {
        delivered = ordered
        if (chance(0.03) && ordered > 2) delivered = ordered - Math.round(between(1, 2))            // short-cut tray
        if (o.c.terms === 'sale_and_return') returned = Math.min(delivered, Math.round(delivered * between(0, 0.25)))
      }
      o.lineRows.push({ slug, ordered, delivered, returned, price: priceOf(slug, o.c, o.d) })
    }
    const lt = o.lineRows.reduce((s, l) => s + ((l.delivered ?? l.ordered) - l.returned) * l.price, 0)
    o.delivery_charge = (o.source === 'ad_hoc' && ['fox', 'private', 'harbour'].includes(o.c.key) && lt < 30 && o.c.key !== 'private') ? 3 : 0
    o.linesTotal = round(lt, 2)
    o.total = round(lt + o.delivery_charge, 2)
  }
  orders.sort((a, b) => a.d - b.d || a.c.key.localeCompare(b.c.key))
  for (const o of orders) if (o.c.terms === 'invoice' || o.c.terms === 'sale_and_return') { if (o.status === 'delivered') { o.invoice = `INV-${iso(o.d).slice(0, 4)}-${String(++invoiceN).padStart(4, '0')}`; o.invoicedOn = o.d } }

  // --- payments ---
  for (const o of orders) {
    o.payments = []
    if (o.status !== 'delivered') continue
    const c = o.c
    if (c.terms === 'cash') { o.payments.push({ on: o.d, amount: o.total, method: chance(0.3) ? 'card' : 'cash' }); continue }
    if (c.terms === 'prepaid') { const p = addDays(o.d, -(isoDow(o.d) === 2 ? 1 : 4)); o.payments.push({ on: p, amount: o.total, method: 'bank_transfer' }); continue }
    // invoice customers pay after their terms (+ jitter); the Fox stops paying, Bluebell never paid its last bills
    const stopsPaying = (c.key === 'fox' && o.d >= addDays(START, 150)) || (c.key === 'bluebell' && o.d >= addDays(START, 120))
    if (stopsPaying) continue
    const due = addDays(o.d, c.days + Math.round(between(-6, 9)))
    if (due > TODAY) continue
    if (chance(0.08) && o.total > 40) {
      const part = round(o.total * 0.5, 2)
      o.payments.push({ on: due, amount: part, method: 'bank_transfer', notes: 'Part payment' })
      const rest = addDays(due, Math.round(between(7, 18)))
      if (rest <= TODAY) o.payments.push({ on: rest, amount: round(o.total - part, 2), method: 'bank_transfer', notes: 'Balance' })
    } else o.payments.push({ on: due, amount: o.total, method: chance(0.1) ? 'cash' : 'bank_transfer' })
  }

  // --- demand -> plantings (what had to be sown to fill the orders) ---
  const demand = new Map()                                           // key = "yyyy-mm-dd|slug" -> grams to cut
  const addDemand = (d, slug, g) => { const k = iso(d) + '|' + slug; demand.set(k, (demand.get(k) || 0) + g) }
  for (const o of orders) {
    if (o.status === 'cancelled') continue
    for (const l of o.lineRows) {
      const g = ((l.delivered ?? l.ordered)) * packOf(l.slug)
      if (MIXES[l.slug]) for (const [part, pct] of Object.entries(MIXES[l.slug].parts)) addDemand(o.d, part, g * pct / 100)
      else addDemand(o.d, l.slug, g)
    }
  }
  const skill = (d) => Math.min(1, 0.72 + 0.28 * (daysBetween(START, d) / 90))        // yield climbs over the first 3 months
  const lossRate = (d) => Math.max(0.03, 0.12 - 0.09 * (daysBetween(START, d) / 150))
  const candidates = (delivDow) => delivDow === 2 ? [7, 11, 14, 18] : [7, 10, 14, 17]
  const plantings = []
  for (const [k, g] of [...demand.entries()].sort()) {
    const [ds, slug0] = k.split('|'); const d = D(ds), slug = slug0
    const gr = growing(slug)
    if (!gr) throw new Error('no growing numbers for ' + slug)
    const gdays = candidates(isoDow(d)).find((n) => n >= gr.days - 1) || 18
    const sown = addDays(d, -gdays)
    if (sown > TODAY) continue                                                           // not sown yet
    const yPer = gr.yield * skill(sown)
    let trays = Math.max(1, Math.ceil(g / (yPer * 0.95)))
    if (chance(lossRate(sown) * trays)) trays += 1                                       // sow a spare if losses are likely
    plantings.push({ slug, sown, delivery: d, days: gdays, trays, seedRate: round(gr.seed * between(0.96, 1.05), 1), yPerTray: yPer, grams: g })
  }
  // merge plantings of the same crop sown on the same day for different deliveries (can't happen with the candidates above, but be safe)
  // --- harvests & discards ---
  const reasonsEarly = ['mould', 'mould', 'damping_off', 'poor_germination', 'dried_out', 'pests']
  const reasonsLate = ['poor_germination', 'overgrown', 'damping_off', 'contamination', 'dried_out']
  for (const p of plantings) {
    p.harvests = []; p.discards = []
    const past = p.delivery <= TODAY
    const p0 = lossRate(p.sown)
    let lost = 0
    for (let i = 0; i < p.trays; i++) if (chance(p0)) lost++
    if (!past && daysBetween(p.sown, TODAY) < 5) lost = 0                                // too early to have lost anything yet
    if (lost >= p.trays) lost = p.trays - 1
    if (lost > 0 && (past || daysBetween(p.sown, TODAY) >= 5)) {
      const on = past ? addDays(p.sown, Math.min(p.days, Math.round(between(4, p.days)))) : TODAY
      p.discards.push({ on, trays: lost, reason: pick(daysBetween(START, p.sown) < 70 ? reasonsEarly : reasonsLate), notes: null })
    }
    if (past) {
      const t = p.trays - lost
      if (t > 0) {
        const mult = between(0.9, 1.08)
        p.harvests.push({ on: p.delivery, trays: t, grams: Math.round(t * growing(p.slug).yield * skill(p.sown) * mult) })
      }
    }
  }
  return { orders, plantings, deliveryDates }
}

// ---------- the cost side, built from what was grown ----------
function buildCosts(plantings) {
  // seed: each crop's seed bought in bags as stock runs out (FIFO), so seed_batches link to plantings
  const batches = []
  const perCrop = new Map()
  for (const p of plantings) { const base = CROPS[p.slug] ? p.slug : ALIAS_GROWING[p.slug]; (perCrop.get(base) || perCrop.set(base, []).get(base)).push(p) }
  for (const [slug, list] of perCrop) {
    list.sort((a, b) => a.sown - b.sown)
    const g = CROPS[slug]
    let remaining = 0, current = null, n = 0
    for (const p of list) {
      let need = p.trays * p.seedRate
      p.batch = null
      const take = () => { const use = Math.min(need, current.remaining); current.remaining -= use; need -= use; p.batch ||= current }
      if (current && current.remaining > 0) take()
      while (need > 0.001) {
        n++
        const rise = p.sown >= priceRiseDate ? 1.05 : 1
        const batchDate = addDays(p.sown, -Math.round(between(2, 6)))
        current = { slug, n, on: batchDate, size: g.bag, price: round(g.bagPrice * rise * between(0.97, 1.03), 2), remaining: g.bag, tracking: 'tracking' }
        batches.push(current); take()
      }
    }
    void remaining
  }
  // purchases to go with each batch
  return { batches }
}

// ---------- write ----------
async function main() {
  const { rows: [u] } = await pool.query('select id, email from users where lower(email) = lower($1)', [email])
  if (!u) throw new Error('no such account: ' + email)
  const userId = u.id
  const { rows: cropRows } = await pool.query('select id, slug, name from crops where user_id is null')
  const crop = Object.fromEntries(cropRows.map((r) => [r.slug, r]))
  for (const s of [...Object.keys(CROPS), ...Object.keys(MIXES), ...Object.keys(ALIAS_GROWING)]) if (!crop[s]) throw new Error('catalogue crop not found: ' + s)

  const story = build(crop)
  const { orders, plantings } = story
  const { batches } = buildCosts(plantings)

  const sumTotal = orders.filter((o) => o.status === 'delivered').reduce((s, o) => s + o.total, 0)
  const paid = orders.reduce((s, o) => s + o.payments.reduce((a, p) => a + p.amount, 0), 0)
  console.log(`Plan for ${u.email}: ${START.toISOString().slice(0, 10)} to ${iso(TODAY)}`)
  console.log(`  customers ${CUSTOMERS.length}, orders ${orders.length} (revenue £${sumTotal.toFixed(2)}, paid £${paid.toFixed(2)}, owed £${(sumTotal - paid).toFixed(2)})`)
  console.log(`  plantings ${plantings.length} (${plantings.reduce((s, p) => s + p.trays, 0)} trays), harvests ${plantings.filter((p) => p.harvests.length).length}, seed batches ${batches.length}`)
  if (flag('dry-run')) { console.log('Dry run: nothing written.'); return }

  await tx(async (c) => {
    const has = async (t) => (await c.query(`select count(*)::int n from ${t} where user_id = $1`, [userId])).rows[0].n
    let existing = 0
    for (const t of ['plantings', 'customers', 'cost_items', 'orders']) existing += await has(t)
    if (existing && !flag('reset')) throw new Error('that account already has farm data; re-run with --reset to wipe it and reseed')
    if (flag('reset')) {
      for (const t of ['order_payments', 'order_lines', 'orders', 'customer_rota', 'prices', 'pack_weights', 'customers', 'experiment_trays', 'experiments',
        'discards', 'harvests', 'user_crop_stats', 'plantings', 'seed_batches', 'recipe_lines', 'overheads', 'equipment_assets', 'purchases', 'cost_items',
        'cost_settings', 'mix_components', 'planting_guide', 'farm_staff', 'user_settings'])
        await c.query(`delete from ${t} where user_id = $1`, [userId])
    }
    const q = async (sql, params) => (await c.query(sql, params)).rows
    const q1 = async (sql, params) => (await q(sql, params))[0]

    // profile & settings (only fills what is empty)
    await c.query(`update farm_profile set farm_type = coalesce(farm_type, 'Micro-greens for cafés, restaurants, a farm shop and a veg box'),
       team_size = 2, about = coalesce(about, 'Small indoor micro-greens farm, started ${iso(START)}. Tuesday and Friday rounds across south Somerset and west Dorset. Test data.') where user_id = $1`, [userId])
    await c.query(`insert into farm_staff (user_id, name, job, kind) values ($1,'Sam','Packing and Friday deliveries','employee')`, [userId])
    await c.query(`insert into user_settings (user_id, currency, timezone, rota_week1_start, planting_days, harvest_days, delivery_days, tray_name, tray_length_cm, tray_width_cm, default_unit)
       values ($1,'GBP','Europe/London',$2,'{2,5}','{2,5}','{2,5}','1020 tray',54,28,'punnet')
       on conflict (user_id) do update set rota_week1_start=excluded.rota_week1_start, planting_days=excluded.planting_days, harvest_days=excluded.harvest_days,
         delivery_days=excluded.delivery_days, tray_name=excluded.tray_name, tray_length_cm=excluded.tray_length_cm, tray_width_cm=excluded.tray_width_cm`, [userId, iso(ROTA_WEEK1)])
    await c.query('insert into cost_settings (user_id, default_unit_cost_method, average_recent_n, include_labour) values ($1, \'latest\', 3, false) on conflict (user_id) do nothing', [userId])

    // planting guide, mixes, pack weights
    for (const [slug, g] of Object.entries(CROPS))
      await c.query(`insert into planting_guide (user_id, crop_id, seed_g_per_tray, soak_hours, blackout_days, days_to_harvest, medium, notes) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [userId, crop[slug].id, g.seed, g.soak, g.blackout, g.days, 'Coco coir mix', g.days >= 14 ? 'Slow crop: sow on a Tuesday or Friday two weeks ahead.' : null])
    for (const slug of Object.keys({ ...CROPS, ...ALIAS_GROWING, ...MIXES })) await c.query('insert into growing_crops (user_id, crop_id) values ($1,$2) on conflict do nothing', [userId, crop[slug].id])
    for (const [slug, m] of Object.entries(MIXES))
      for (const [part, pct] of Object.entries(m.parts)) await c.query('insert into mix_components (user_id, mix_crop_id, component_crop_id, share_pct) values ($1,$2,$3,$4)', [userId, crop[slug].id, crop[part].id, pct])
    for (const [slug, g] of Object.entries({ ...CROPS, ...MIXES }))
      await c.query('insert into pack_weights (user_id, crop_id, unit, grams) values ($1,$2,\'punnet\',$3)', [userId, crop[slug].id, g.pack])

    // cost items
    const item = async (name, kind, unit, category, notes) => (await q1('insert into cost_items (user_id, name, kind, unit, category, notes) values ($1,$2,$3,$4,$5,$6) returning id', [userId, name, kind, unit, category, notes || null])).id
    const buy = async (itemId, supplier, on, price, size) => (await q1('insert into purchases (user_id, item_id, supplier, purchased_on, price_paid, pack_size) values ($1,$2,$3,$4,$5,$6) returning id', [userId, itemId, supplier, iso(on), price, size])).id
    const seedItem = {}
    for (const slug of Object.keys(CROPS)) seedItem[slug] = await item(`${crop[slug].name} seed`, 'consumable', 'g', 'seed')
    const compostA = await item('Peat-free compost 50L', 'consumable', 'L', 'compost', 'First supplier. Replaced by coir in September.')
    const coir = await item('Coco coir mix 50L', 'consumable', 'L', 'compost', 'Better water holding; used from September.')
    const punnet = await item('Punnet + lid (250ml)', 'consumable', 'each', 'packaging')
    const label = await item('Roll of labels (500)', 'consumable', 'each', 'label')
    const trays = await item('1020 growing tray', 'equipment', 'each', 'tray')
    const racks = await item('Steel shelving rack', 'equipment', 'each', 'shelving')
    const lights = await item('LED grow light (4ft)', 'equipment', 'each', 'light')
    const fridge = await item('Second-hand chiller fridge', 'equipment', 'each', 'other')
    const scales = await item('Digital scales', 'equipment', 'each', 'tool')
    const elec = await item('Grow-light electricity', 'overhead', 'kWh', 'electricity')
    const rent = await item('Unit rent', 'overhead', 'month', 'rent')
    const water = await item('Water', 'overhead', 'month', 'water')
    const fuel = await item('Van fuel', 'overhead', 'week', 'delivery')
    const help = await item('Part-time help', 'overhead', 'week', 'labour')

    // purchases: seed bags (and a seed batch per bag), compost, punnets, labels
    const batchIds = new Map()
    for (const b of batches.sort((a, z) => a.on - z.on)) {
      const g = CROPS[b.slug]
      const pid = await buy(seedItem[b.slug], g.supplier, b.on, b.price, b.size)
      const id = (await q1(`insert into seed_batches (user_id, batch_ref, crop_id, crop_name, variety, supplier, purchase_id, purchased_on, tracking)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'tracking') returning id`, [userId, `${b.slug.split('-')[0].toUpperCase().slice(0, 5)}-${String(b.n).padStart(2, '0')}`, crop[b.slug].id, crop[b.slug].name, crop[b.slug].name.replace(/^\S+\s?/, '') || null, g.supplier, pid, iso(b.on)])).id
      batchIds.set(b, id)
    }
    const totalSown = plantings.reduce((s, p) => s + p.trays, 0)
    void totalSown
    const traysByMonth = new Map()
    for (const p of plantings) { const m = iso(p.sown).slice(0, 7); traysByMonth.set(m, (traysByMonth.get(m) || 0) + p.trays) }
    const months = [...traysByMonth.keys()].sort()
    for (const m of months) {
      const used = traysByMonth.get(m)
      const first = D(m + '-01'), on = addDays(first, Math.round(between(0, 4)))
      const septOn = D(iso(addDays(START, 84)))
      const coirFrom = septOn
      const compostItem = D(m + '-01') >= D(iso(addDays(coirFrom, -coirFrom.getUTCDate() + 1))) ? coir : compostA
      const bags = Math.max(1, Math.ceil(used * 1.2 / 50))
      const rise = D(m + '-01') >= priceRiseDate ? 1.06 : 1
      await buy(compostItem, 'Somerset Growers Supplies', on, round(bags * (compostItem === coir ? 11.4 : 8.9) * rise, 2), bags * 50)
      await buy(punnet, 'PackPro Ltd', addDays(on, 3), round(220 * 0.115 * rise, 2), 220)
      if (chance(0.5)) await buy(label, 'PackPro Ltd', addDays(on, 3), 14.5, 5)
    }
    await buy(compostA, 'Somerset Growers Supplies', addDays(START, -6), 71.2, 400)
    await buy(punnet, 'PackPro Ltd', addDays(START, -6), 25.3, 220)
    await buy(label, 'PackPro Ltd', addDays(START, -6), 14.5, 5)

    // equipment & overheads
    const eq = (itemId, on, qty, price, resale, method, life, uses) => c.query(
      `insert into equipment_assets (user_id, item_id, purchased_on, quantity, price_each, resale_each, method, life_years, life_uses) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [userId, itemId, iso(on), qty, price, resale, method, life, uses])
    const s0 = addDays(START, -10)
    await eq(trays, s0, 60, 1.85, 0, 'per_use', null, 150)
    await eq(trays, addDays(START, 49), 40, 1.9, 0, 'per_use', null, 150)
    await eq(racks, s0, 4, 62, 8, 'straight_line', 8, null)
    await eq(lights, s0, 8, 58, 0, 'straight_line', 5, null)
    await eq(lights, addDays(START, 49), 4, 61, 0, 'straight_line', 5, null)
    await eq(fridge, addDays(START, 14), 1, 140, 30, 'straight_line', 6, null)
    await eq(scales, s0, 1, 17.5, 0, 'expense_now', null, null)
    const ov = (itemId, basis, from, to, amount, freq, watts, hours, kwh) => c.query(
      `insert into overheads (user_id, item_id, basis, amount, frequency, watts, hours_per_day, price_per_kwh, valid_from, valid_to) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [userId, itemId, basis, amount, freq, watts, hours, kwh, iso(from), to ? iso(to) : null])
    const lightsChange = addDays(START, 84)
    await ov(elec, 'estimate', s0, addDays(lightsChange, -1), null, null, 700, 12, 0.28)
    await ov(elec, 'estimate', lightsChange, null, null, null, 1100, 12, 0.26)
    await ov(rent, 'amount', s0, null, 140, 'monthly')
    await ov(water, 'amount', s0, null, 14, 'monthly')
    await ov(fuel, 'amount', addDays(START, 7), null, 22, 'weekly')
    await ov(help, 'amount', addDays(START, 84), null, 85, 'weekly')

    // recipe lines per crop: seed from guide, plus compost (switches to coir with dated lines)
    const switchDay = D(iso(addDays(START, 84)))
    for (const slug of Object.keys(CROPS)) {
      const cid = crop[slug].id
      await c.query('insert into recipe_lines (user_id, crop_id, item_id, from_planting_guide) values ($1,$2,$3,true)', [userId, cid, seedItem[slug]])
      await c.query('insert into recipe_lines (user_id, crop_id, item_id, qty_per_tray, valid_to) values ($1,$2,$3,1.2,$4)', [userId, cid, compostA, iso(addDays(switchDay, -1))])
      await c.query('insert into recipe_lines (user_id, crop_id, item_id, qty_per_tray, valid_from) values ($1,$2,$3,1.1,$4)', [userId, cid, coir, iso(switchDay)])
    }

    // plantings, harvests, discards, stats
    const plantingIds = []
    for (const p of plantings) {
      const base = CROPS[p.slug] ? p.slug : ALIAS_GROWING[p.slug]
      void base
      const b = p.batch ? batchIds.get(p.batch) : null
      const r = await q1(`insert into plantings (user_id, crop_id, sown_on, trays, seed_g_per_tray, medium, seed_batch_id, notes) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
        [userId, crop[p.slug].id, iso(p.sown), p.trays, p.seedRate, p.sown >= switchDay ? 'Coco coir mix' : 'Peat-free compost', b, null])
      p.id = r.id; plantingIds.push(p)
      for (const d of p.discards) await c.query('insert into discards (user_id, planting_id, discarded_on, trays, reason, notes) values ($1,$2,$3,$4,$5,$6)', [userId, p.id, iso(d.on), d.trays, d.reason, d.notes])
      for (const h of p.harvests) await c.query('insert into harvests (user_id, planting_id, harvested_on, trays, yield_g) values ($1,$2,$3,$4,$5)', [userId, p.id, iso(h.on), h.trays, h.grams])
    }
    for (const slug of new Set(plantings.map((p) => p.slug))) {
      await c.query(
        `with s as (
           select count(*)::int as n, sum(h.trays)::int as trays, sum(h.yield_g) as g, avg(h.harvested_on - p.sown_on) as days, avg(p.seed_g_per_tray) as seed
             from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id where h.user_id = $1 and p.crop_id = $2)
         insert into user_crop_stats (user_id, crop_id, avg_yield_g_per_tray, avg_seed_g_per_tray, avg_days_to_harvest, harvest_count, total_trays, total_yield_g)
         select $1, $2, g / trays, seed, days, n, trays, g from s where n > 0`, [userId, crop[slug].id])
    }

    // customers, rota, prices
    const custId = {}
    for (const cu of CUSTOMERS) {
      custId[cu.key] = (await q1(
        `insert into customers (user_id, name, customer_type, order_pattern, terms, payment_days, contact_name, email, phone, address_line1, town, postcode, delivery_notes, notes, active, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
        [userId, cu.name, cu.type, cu.pattern, cu.terms, cu.terms === 'invoice' || cu.terms === 'sale_and_return' ? cu.days : null, cu.contact || null, cu.email || null, cu.phone || null,
          cu.addr || null, cu.town || null, cu.postcode || null, cu.delivery || null, cu.notes || null, cu.active !== false, iso(addDays(addDays(START, cu.start), -10))])).id
      for (const r of cu.rotaRows || [])
        await c.query('insert into customer_rota (user_id, customer_id, crop_id, weekday, cycle, qty, unit, valid_from, valid_to) values ($1,$2,$3,$4,$5,$6,\'punnet\',$7,$8)',
          [userId, custId[cu.key], crop[r.slug].id, r.wd, r.cycle, r.qty, iso(r.from), r.to ? iso(r.to) : null])
    }
    for (const [slug, g] of Object.entries({ ...CROPS, ...MIXES })) {
      await c.query('insert into prices (user_id, customer_id, crop_id, unit, unit_price, valid_from, valid_to) values ($1,null,$2,\'punnet\',$3,$4,$5)', [userId, crop[slug].id, g.price, iso(addDays(START, -7)), iso(addDays(priceRiseDate, -1))])
      await c.query('insert into prices (user_id, customer_id, crop_id, unit, unit_price, valid_from) values ($1,null,$2,\'punnet\',$3,$4)', [userId, crop[slug].id, round(g.price + 0.2, 2), iso(priceRiseDate)])
      for (const cu of CUSTOMERS.filter((x) => x.discount)) {
        const a = round(Math.round(g.price * (1 - cu.discount) * 20) / 20, 2), b2 = round(Math.round((g.price + 0.2) * (1 - cu.discount) * 20) / 20, 2)
        await c.query('insert into prices (user_id, customer_id, crop_id, unit, unit_price, valid_from, valid_to) values ($1,$2,$3,\'punnet\',$4,$5,$6)', [userId, custId[cu.key], crop[slug].id, a, iso(addDays(START, -7)), iso(addDays(priceRiseDate, -1))])
        await c.query('insert into prices (user_id, customer_id, crop_id, unit, unit_price, valid_from) values ($1,$2,$3,\'punnet\',$4,$5)', [userId, custId[cu.key], crop[slug].id, b2, iso(priceRiseDate)])
      }
    }

    // orders, lines, payments
    for (const o of orders) {
      const r = await q1(
        `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, invoice_ref, invoiced_on, delivery_charge, notes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [userId, custId[o.c.key], iso(o.orderDate), iso(o.d), o.source, o.status, o.invoice || null, o.invoicedOn ? iso(o.invoicedOn) : null, o.delivery_charge, o.notes || null])
      for (const l of o.lineRows)
        await c.query('insert into order_lines (user_id, order_id, crop_id, qty_ordered, qty_delivered, qty_returned, unit, unit_price) values ($1,$2,$3,$4,$5,$6,\'punnet\',$7)',
          [userId, r.id, crop[l.slug].id, l.ordered, l.delivered, l.returned, l.price])
      for (const p of o.payments)
        await c.query('insert into order_payments (user_id, order_id, paid_on, amount, method, notes) values ($1,$2,$3,$4,$5,$6)', [userId, r.id, iso(p.on), p.amount, p.method, p.notes || null])
    }

    // two experiments
    const pea = crop['pea-tendril'].id, sun = crop['sunflower-black-oil-small-black-seeded'].id
    const e1 = await q1(`insert into experiments (user_id, title, variable, hypothesis, crop_id, status, started_on, ended_on, conclusion) values ($1,$2,$3,$4,$5,'finished',$6,$7,$8) returning id`,
      [userId, 'Pea tendril seed rate', 'Seed per tray: 220 g vs 260 g', 'More seed gives a denser, heavier cut without more mould.', pea, iso(addDays(START, 60)), iso(addDays(START, 71)),
        'Extra seed gave about 4% more weight but cost more and mould crept up. Staying at 220 g.'])
    await c.query(`insert into experiment_trays (user_id, experiment_id, variant, trays, yield_g, notes) values ($1,$2,'220 g (control)',3,1290,null), ($1,$2,'260 g',3,1340,'One tray with a patch of mould')`, [userId, e1.id])
    const e2 = await q1(`insert into experiments (user_id, title, variable, hypothesis, crop_id, status, started_on) values ($1,$2,$3,$4,$5,'running',$6) returning id`,
      [userId, 'Sunflower on the top vs bottom shelf', 'Shelf position', 'Top shelf is warmer and should be ready a day earlier.', sun, iso(addDays(TODAY, -6))])
    await c.query(`insert into experiment_trays (user_id, experiment_id, variant, trays) values ($1,$2,'top shelf',2), ($1,$2,'bottom shelf',2)`, [userId, e2.id])
  })
  console.log('Done.')
}

main().then(() => pool.end()).catch(async (e) => { console.error('Failed:', e.message); await pool.end(); process.exit(1) })
