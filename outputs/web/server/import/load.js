// Loads uploaded sheets into a farm's records by following a "plan": which tab holds what, and which column means what. The assistant
// writes the plan (agent.js); this file does all the reading, adding up and saving, so no figure is ever retyped by a model.
// The preview is the load itself, rolled back, so what is shown is exactly what will happen.
//
// A plan: { datasets: [{ type, sheet, first_row, columns: { field: 'C' }, ... }], crop_names, ignored, checks, date_order, dormant_after_days }
// Every query runs as the signed-in user (row-level security) and also names user_id.
import { createHash } from 'node:crypto'
import { addDays, todayIso } from '../dates.js'
import { harvestTrays, refreshStats } from '../grow.js'
import { logPlantingCost } from '../snapshots.js'
import { CUSTOMER_TYPES, STAGES, TERMS } from '../sales.js'
import { dueDeliveries } from '../rota.js'
import { habit, nextDue, parseItems, priceItems } from './pattern.js'

const PAID_AS = ['cash', 'bank_transfer', 'card', 'other', 'unpaid', 'free', 'part']
const FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']
const CATEGORIES = ['brassica', 'mustard', 'legume', 'herb', 'root/leaf', 'flower', 'grain/grass', 'shoot', 'mix']
const RECEIPT_PRODUCT = 'Past sale (items not recorded)'

// What each kind of data can hold. `need` = every row must have it (from a column, a record or a default).
export const TYPES = {
  customer_names: { what: 'Other spellings of a customer’s name, so each customer is loaded once', fields: ['name', 'aliases'], need: ['name', 'aliases'] },
  customers: { what: 'Customers and their details', fields: ['name', 'type', 'terms', 'contact_name', 'email', 'phone', 'address', 'town', 'postcode', 'notes', 'stage'], need: ['name'] },
  products: { what: 'Things sold, with their usual price', fields: ['name', 'price', 'notes'], need: ['name'] },
  recipes: { what: 'Grams of each crop in one of a product or mix', fields: ['product', 'crop', 'grams'], need: ['product', 'crop', 'grams'] },
  crops: { what: 'Growing settings for each crop', fields: ['crop', 'days_to_harvest', 'seed_g_per_tray', 'medium', 'medium_fills', 'est_yield_g', 'seed_price_per_g', 'active', 'notes'], need: ['crop'] },
  tray_inputs: { what: 'A growing medium bought by the bag', fields: ['item', 'medium', 'bag_price', 'trays_per_bag'], need: ['item', 'medium', 'bag_price', 'trays_per_bag'] },
  packaging: { what: 'Packaging and labels, price each', fields: ['item', 'price_each', 'category'], need: ['item', 'price_each'] },
  overheads: { what: 'Regular running costs', fields: ['name', 'amount', 'frequency', 'category'], need: ['name', 'amount', 'frequency'] },
  equipment: { what: 'Things bought once that last for years', fields: ['item', 'date', 'cost', 'qty', 'life_years', 'category', 'notes'], need: ['item', 'date', 'cost'] },
  sowings: { what: 'Trays sown', fields: ['ref', 'date', 'crop', 'trays', 'seed_g_per_tray', 'medium', 'notes'], need: ['date', 'crop', 'trays'] },
  harvests: { what: 'Trays cut, or lost', fields: ['date', 'crop', 'sowing_ref', 'trays', 'trays_failed', 'yield_g', 'fail_reason', 'notes'], need: ['date'] },
  standing_orders: { what: 'What a customer takes every week', fields: ['customer', 'weekday', 'product', 'qty', 'cycle', 'price'], need: ['customer', 'weekday', 'product', 'qty'] },
  delivery_items: { what: 'What went out in each delivery (packing list, punnet list): items as text like "2x Large mix + 1x Small mix", or a product and quantity per row. Joined to the sale of the same customer and day', fields: ['date', 'customer', 'items', 'product', 'qty'], need: ['date', 'customer'] },
  sales: { what: 'Sales, orders or invoices: one row per sale or per line', fields: ['date', 'customer', 'amount', 'product', 'qty', 'unit_price', 'paid', 'paid_date', 'invoice_ref', 'notes'], need: ['date', 'customer'] },
  payment_status: { what: 'A second table saying what is still owed on the sales', fields: ['sales_row', 'invoice_ref', 'amount_due', 'paid_date'], need: ['amount_due'] },
}
export const MEASURES = ['sales_total', 'owed_total', 'sales_rows', 'sales_by_week', 'trays_sown']

// ---- reading cells ------------------------------------------------------------------------------------------------------
export function colIndex(letters) {
  if (!/^[A-Z]{1,3}$/.test(String(letters))) return -1
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
}
export const colName = (i) => (i < 26 ? String.fromCharCode(65 + i) : colName(Math.floor(i / 26) - 1) + colName(i % 26))
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
const blank = (v) => v === null || v === undefined || v === ''
// "(paid 9.90)" after a name is a note about one sale, not part of the name
const bare = (s) => String(s).replace(/\s*\((?=[^)]*(\bpaid\b|\bstop|\d))[^)]*\)/gi, '').trim() || String(s).trim()
const nameKey = (s) => norm(bare(s)).replace(/[.,'’]/g, '').replace(/^the /, '')
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const words = (v, max) => (blank(v) ? null : String(v).trim().slice(0, max) || null)
const round = (n, d = 2) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d

export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (blank(v)) return null
  let s = String(v).trim().replace(/[£$€,\s]/g, '')
  const negative = /^\(.*\)$/.test(s)
  if (negative) s = s.slice(1, -1)
  if (!/^-?(\d+(\.\d+)?|\.\d+)$/.test(s)) return null
  return negative ? -Number(s) : Number(s)
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
export function toDay(v, order = 'dmy') {
  if (blank(v)) return null
  if (typeof v === 'number') return v > 30000 && v < 80000 ? addDays('1899-12-30', Math.floor(v)) : null      // a spreadsheet's day number
  const s = String(v).trim()
  let y, m, d, x
  if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s))) [, y, m, d] = x
  else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/.exec(s))) { [, d, m, y] = x; if (order === 'mdy') [d, m] = [m, d] }
  else if ((x = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,})[\s,-]+(\d{2}|\d{4})$/i.exec(s))) { [, d, , y] = x; m = MONTHS.indexOf(x[2].slice(0, 3).toLowerCase()) + 1 }
  else if ((x = /^([a-z]{3,})[\s-]+(\d{1,2})(?:st|nd|rd|th)?[\s,-]+(\d{4})$/i.exec(s))) { [, , d, y] = x; m = MONTHS.indexOf(x[1].slice(0, 3).toLowerCase()) + 1 }
  else return null
  y = Number(y) < 100 ? 2000 + Number(y) : Number(y)
  const day = `${y}-${String(Number(m)).padStart(2, '0')}-${String(Number(d)).padStart(2, '0')}`
  const t = Date.parse(`${day}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day && y >= 1990 && y <= 2100 ? day : null
}

const WEEKDAY = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const toWeekday = (v) => (/^[1-7]$/.test(String(v)) ? Number(v) : WEEKDAY.findIndex((d) => d.startsWith(norm(v).slice(0, 3))) + 1 || null)

// ---- the plan -----------------------------------------------------------------------------------------------------------
/** What is wrong with the plan itself, in words the assistant can act on. */
export function checkPlan(plan, sheets) {
  const bad = []
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.datasets)) return ['The plan needs a "datasets" list.']
  const byKey = new Map(sheets.map((s) => [s.key, s]))
  const covered = new Set()
  const column = (c, where) => { if (colIndex(c) < 0) bad.push(`${where}: "${c}" is not a column letter.`) }
  plan.datasets.forEach((ds, i) => {
    const at = `datasets[${i}] (${ds?.type})`
    const type = TYPES[ds?.type]
    if (!type) return bad.push(`datasets[${i}]: unknown type "${ds?.type}". Types: ${Object.keys(TYPES).join(', ')}.`)
    const given = new Set([...Object.keys(ds.defaults ?? {}), ...Object.keys(ds.columns ?? {})])
    if (ds.records !== undefined) {
      if (!Array.isArray(ds.records) || ds.records.length > 500) return bad.push(`${at}: "records" is a list of up to 500 rows. Use columns for more.`)
      for (const r of ds.records) for (const k of Object.keys(r ?? {})) given.add(k)
    } else {
      if (!byKey.has(ds.sheet)) return bad.push(`${at}: there is no sheet "${ds.sheet}".`)
      if (!ds.columns || !Object.keys(ds.columns).length) return bad.push(`${at}: give "columns" (field to column letter) or "records".`)
    }
    if (ds.sheet) covered.add(ds.sheet)
    for (const k of given) if (!type.fields.includes(k)) bad.push(`${at}: unknown field "${k}". Fields: ${type.fields.join(', ')}.`)
    for (const k of type.need) if (!given.has(k)) bad.push(`${at}: needs "${k}".`)
    for (const c of Object.values(ds.columns ?? {})) column(c, at)
    for (const c of [...(ds.only_when ?? []), ...(ds.skip_when ?? []), ...(ds.blank_when ?? [])]) column(c?.column, at)
    if (ds.type === 'delivery_items' && !given.has('items') && !given.has('product')) bad.push(`${at}: needs "items" (text) or "product" and "qty".`)
    if (ds.type === 'sales') {
      if (!given.has('amount') && !(given.has('qty') && given.has('unit_price'))) bad.push(`${at}: needs "amount", or both "qty" and "unit_price".`)
      if (!given.has('paid') && !['paid', 'unpaid'].includes(ds.paid_default)) bad.push(`${at}: with no "paid" column, set paid_default to "paid" or "unpaid".`)
      for (const v of Object.values(ds.value_maps?.paid ?? {})) if (!PAID_AS.includes(v)) bad.push(`${at}: paid markers map to one of ${PAID_AS.join(', ')}, not "${v}".`)
    }
    if (ds.type === 'payment_status' && !given.has(ds.match_by === 'invoice_ref' ? 'invoice_ref' : 'sales_row')) {
      bad.push(`${at}: set match_by to "row" (with column sales_row = the sales tab's row number) or "invoice_ref".`)
    }
  })
  for (const [i, k] of (plan.checks ?? []).entries()) {
    if (!MEASURES.includes(k?.measure)) bad.push(`checks[${i}]: measure is one of ${MEASURES.join(', ')}.`)
    else if (!byKey.has(k.sheet)) bad.push(`checks[${i}]: there is no sheet "${k.sheet}".`)
    else if (k.measure === 'sales_by_week') { column(k.week_ending, `checks[${i}]`); column(k.total, `checks[${i}]`) }
    else if (!/^[A-Z]{1,3}[1-9]\d*$/.test(k.cell ?? '')) bad.push(`checks[${i}]: give the "cell" holding the sheet's own figure, such as "L2".`)
    if (k?.sheet) covered.add(k.sheet)
  }
  for (const x of plan.ignored ?? []) covered.add(x?.sheet)
  const missed = sheets.filter((s) => !covered.has(s.key))
  if (missed.length) bad.push(`Say what happens to every sheet: add these to a dataset or to "ignored" with a reason: ${missed.map((s) => `${s.key} (${s.name})`).join(', ')}.`)
  return bad.slice(0, 30)
}

const matches = (cells, c) => {
  const v = cells[colIndex(c.column)]
  if (c.blank !== undefined) return blank(v) === Boolean(c.blank)
  if (c.equals !== undefined) return norm(v) === norm(c.equals)
  if (c.contains !== undefined) return norm(v).includes(norm(c.contains))
  return false
}

/** The dataset's rows as objects with named fields. */
export function rowsOf(ds, sheets) {
  const defaults = (o) => { for (const [k, v] of Object.entries(ds.defaults ?? {})) if (blank(o[k])) o[k] = v; return o }
  if (ds.records) return ds.records.map((r) => defaults({ ...r, _row: null, _sheet: 'typed in the plan' }))
  const sheet = sheets.find((s) => s.key === ds.sheet)
  const out = []
  for (let i = (ds.first_row ?? 2) - 1; i < Math.min(ds.last_row ?? sheet.rows.length, sheet.rows.length); i++) {
    const cells = sheet.rows[i] ?? []
    const o = { _row: i + 1, _sheet: sheet.name }
    let any = false
    for (const [field, col] of Object.entries(ds.columns)) { o[field] = cells[colIndex(col)] ?? null; if (!blank(o[field])) any = true }
    if (!any || (ds.skip_when ?? []).some((c) => matches(cells, c))) continue
    if (ds.only_when?.length && !ds.only_when.some((c) => matches(cells, c))) continue
    for (const c of ds.blank_when ?? []) if (matches(cells, c)) o[c.field] = null
    out.push(defaults(o))
  }
  return out
}

// ---- loading ------------------------------------------------------------------------------------------------------------
class Load {
  constructor(c, uid, plan, sheets) {
    Object.assign(this, { c, uid, plan, sheets, today: todayIso(), created: {}, already: {}, skipped: [], skippedCount: 0, problems: new Set(), notes: new Set() })
    this.order = plan.date_order === 'mdy' ? 'mdy' : 'dmy'
    this.customers = new Map(); this.products = new Map(); this.alias = new Map(); this.newCustomers = new Map()
    this.cropsBy = new Map(); this.orderIds = new Set(); this.sowingRefs = new Map(); this.cropsHarvested = new Set()
    this.sales = { rows: 0, total: 0, from: null, to: null, list: [] }
    this.sowing = { trays: 0, from: null }
  }

  q(sql, params) { return this.c.query(sql, params) }
  async one(sql, params) { return (await this.q(sql, params)).rows[0] }
  count(kind, n = 1) { this.created[kind] = (this.created[kind] ?? 0) + n }
  had(kind) { this.already[kind] = (this.already[kind] ?? 0) + 1 }
  skip(row, why) { this.skippedCount++; if (this.skipped.length < 100) this.skipped.push({ sheet: row._sheet, row: row._row, why }) }
  datasets(type) { return this.plan.datasets.filter((d) => d.type === type) }
  rows(type) { return this.datasets(type).flatMap((d) => rowsOf(d, this.sheets)) }
  day(v) { return toDay(v, this.order) }

  /** One record, on its own: if the database refuses it, that row is left out and reported, and the rest carry on. */
  async attempt(row, fn) {
    await this.q('savepoint one')
    try {
      const out = await fn()
      await this.q('release savepoint one')
      return out
    } catch (e) {
      await this.q('rollback to savepoint one')
      if (!e.status && !/^(22|23|MG)/.test(e.code ?? '')) throw e
      this.skip(row, e.code === '23505' ? 'It is already recorded.' : e.code?.startsWith('22') || e.code === '23514' ? 'A value on this row is not allowed (too long, too large or negative).' : e.message)
      return null
    }
  }

  // ---- names -------------------------------------------------------------------------------------------------------
  canonical(name) { return this.alias.get(nameKey(name)) ?? bare(name) }

  async customer(name, date) {
    let real = this.canonical(name).slice(0, 120)
    const key = nameKey(real)
    let id = this.customers.get(key)
    if (!id) {
      if (real === real.toLowerCase()) real = real.replace(/(^|[\s(-])([a-z])/g, (_, a, b) => a + b.toUpperCase())
      id = (await this.one('insert into customers (user_id, name) values ($1,$2) returning id', [this.uid, real])).id
      this.customers.set(key, id)
      this.newCustomers.set(id, { name: real, last: null, staged: false })
      this.count('customers')
    }
    const fresh = this.newCustomers.get(id)
    if (fresh && date && (!fresh.last || date > fresh.last)) fresh.last = date
    return id
  }

  async product(name) {
    const real = String(name).trim().slice(0, 120)
    let id = this.products.get(norm(real))
    if (!id) {
      id = (await this.one('insert into products (user_id, name) values ($1,$2) returning id', [this.uid, real])).id
      this.products.set(norm(real), id)
      this.count('products')
    }
    return id
  }

  /** What the farm calls an item here (the plan can say two spellings are one product). */
  itemName(written) {
    const hit = Object.entries(this.plan.item_products ?? {}).find(([k]) => norm(k) === norm(written))?.[1]
    return String(hit?.name ?? written).trim().slice(0, 120)
  }

  async crop(name) {
    const key = norm(name)
    if (this.cropsBy.has(key)) return this.cropsBy.get(key)
    const mapped = Object.entries(this.plan.crop_names ?? {}).find(([k]) => norm(k) === key)?.[1]
    const find = (w) => this.catalogue.find((x) => x.slug === w) ?? this.catalogue.find((x) => norm(x.name) === norm(w))
    let hit = typeof mapped === 'string' ? find(mapped) : mapped?.new ? find(mapped.new) : find(name)
    if (!hit && mapped?.new) {
      const real = String(mapped.new).slice(0, 120)
      const base = real.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'crop'
      const category = CATEGORIES.includes(mapped.category) ? mapped.category : 'herb'
      let slug = base
      for (let n = 2; await this.one('select 1 from crops where slug = $1 and user_id = $2', [slug, this.uid]); n++) slug = `${base}-${n}`
      const { id } = await this.one('insert into crops (user_id, slug, name, crop_group, category, is_mix) values ($1,$2,$3,$3,$4,$5) returning id', [this.uid, slug, real, category, category === 'mix'])
      hit = { id, slug, name: real }
      this.catalogue.push(hit)
      this.count('new_crops')
    }
    if (!hit) this.problems.add(`Unknown crop "${name}": add it to crop_names, as a catalogue slug or {"new": "Name", "category": "herb"}.`)
    this.cropsBy.set(key, hit ?? null)
    return hit ?? null
  }

  async item(name, kind, unit, category) {
    const real = String(name).trim().slice(0, 120)
    const found = await this.one('select id, kind from cost_items where user_id = $1 and lower(name) = lower($2)', [this.uid, real])
    if (found) return found.id
    const { id } = await this.one('insert into cost_items (user_id, name, kind, unit, category) values ($1,$2,$3,$4,$5) returning id', [this.uid, real, kind, unit, category])
    this.count('cost_items')
    return id
  }

  async purchase(itemId, date, price, size) {
    if (await this.one('select 1 from purchases where user_id = $1 and item_id = $2 limit 1', [this.uid, itemId])) return
    await this.q('insert into purchases (user_id, item_id, purchased_on, price_paid, pack_size, notes) values ($1,$2,$3,$4,$5,$6)', [this.uid, itemId, date, price, size, 'From your spreadsheet'])
    this.count('purchases')
  }

  async recipeLine(cropId, itemId, qty) {
    if (await this.one('select 1 from recipe_lines where user_id = $1 and crop_id = $2 and item_id = $3 limit 1', [this.uid, cropId, itemId])) return
    await this.q('insert into recipe_lines (user_id, crop_id, item_id, qty_per_tray, from_planting_guide) values ($1,$2,$3,$4,$5)', [this.uid, cropId, itemId, qty, qty == null])
  }

  // ---- the steps, in the order things depend on each other ---------------------------------------------------------
  async start() {
    const { c, uid } = this
    this.catalogue = (await c.query('select id, slug, name from crops where user_id is null or user_id = $1 order by user_id nulls first', [uid])).rows
    for (const r of this.rows('customer_names')) {
      const list = Array.isArray(r.aliases) ? r.aliases : String(r.aliases ?? '').split(/[;,|]/)
      for (const a of [r.name, ...list]) if (!blank(a) && !blank(r.name)) this.alias.set(nameKey(a), String(r.name).trim())
    }
    this.joinShops()
    for (const r of (await c.query('select id, name from customers where user_id = $1', [uid])).rows) {
      this.customers.set(nameKey(r.name), r.id)
      if (!this.customers.has(nameKey(this.canonical(r.name)))) this.customers.set(nameKey(this.canonical(r.name)), r.id)
    }
    for (const r of (await c.query('select id, name from products where user_id = $1 and not one_off', [uid])).rows) this.products.set(norm(r.name), r.id)
    // costs count from the first day anything was sown
    const sown = this.rows('sowings').map((r) => this.day(r.date)).filter((d) => d && d <= this.today).sort()
    this.costFrom = sown[0] ?? this.today
  }

  /** "Brookside" and "Brookside Farm Shop" on the same books are one business. */
  joinShops() {
    const names = new Map()
    for (const type of ['customers', 'sales', 'delivery_items']) for (const r of this.rows(type)) {
      const name = r.name ?? r.customer
      if (blank(name)) continue
      const spelt = this.canonical(name), key = nameKey(spelt)
      if (!names.has(key) || /\p{Lu}/u.test(spelt)) names.set(key, spelt)      // one written with capitals reads best
    }
    const joined = []
    for (const [key, name] of names) {
      const short = key.replace(/ farm shop$/, '')
      if (short === key || !names.has(short)) continue
      for (const [from, to] of this.alias) if (nameKey(to) === key) this.alias.set(from, names.get(short))
      this.alias.set(key, names.get(short))
      joined.push(name)
    }
    if (joined.length) this.notes.add(`Taken as the same customer with or without “Farm Shop”: ${joined.join(', ')}.`)
  }

  async loadCustomers() {
    for (const r of this.rows('customers')) {
      if (blank(r.name)) continue
      await this.attempt(r, async () => {
        const id = await this.customer(r.name)
        const fresh = this.newCustomers.get(id)
        const set = {
          customer_type: CUSTOMER_TYPES.includes(r.type) ? r.type : null, terms: TERMS.includes(r.terms) ? r.terms : null,
          contact_name: words(r.contact_name, 120), email: words(r.email, 254), phone: words(r.phone, 30), address_line1: words(r.address, 120),
          town: words(r.town, 80), postcode: words(r.postcode, 12), notes: words(r.notes, 2000), stage: STAGES.includes(r.stage) ? r.stage : null,
        }
        if (set.stage && fresh) fresh.staged = true
        // details already in the app are never written over
        for (const [k, v] of Object.entries(set)) {
          if (v == null) continue
          const only = fresh ? '' : ` and ${k} is null`
          await this.q(`update customers set ${k} = $3 where id = $1 and user_id = $2${only}`, [id, this.uid, v])
        }
        if (!fresh) this.had('customers')
      })
    }
  }

  async loadCrops() {
    this.grownNow = []
    for (const r of this.rows('crops')) {
      if (blank(r.crop)) continue
      await this.attempt(r, async () => {
        const crop = await this.crop(r.crop)
        if (!crop) return
        const n = (v) => { const x = toNumber(v); return x != null && x > 0 ? x : null }
        const v = [n(r.seed_g_per_tray), n(r.days_to_harvest), words(r.medium, 100), n(r.est_yield_g), words(r.notes, 2000)]
        if (v.some((x) => x != null)) {
          const { fresh } = await this.one(
            `insert into planting_guide (user_id, crop_id, seed_g_per_tray, days_to_harvest, medium, est_yield_g_per_tray, notes) values ($1,$2,$3,$4,$5,$6,$7)
             on conflict (user_id, crop_id) do update set seed_g_per_tray = coalesce(planting_guide.seed_g_per_tray, excluded.seed_g_per_tray),
               days_to_harvest = coalesce(planting_guide.days_to_harvest, excluded.days_to_harvest), medium = coalesce(planting_guide.medium, excluded.medium),
               est_yield_g_per_tray = coalesce(planting_guide.est_yield_g_per_tray, excluded.est_yield_g_per_tray), notes = coalesce(planting_guide.notes, excluded.notes)
             returning (xmax = 0) as fresh`,
            [this.uid, crop.id, ...v])
          if (fresh) this.count('crop_settings')
          else this.had('crop_settings')
        }
        if (!/^(no|false|0|n|inactive|stopped)$/i.test(String(r.active ?? '').trim())) await this.q('insert into growing_crops (user_id, crop_id) values ($1,$2) on conflict do nothing', [this.uid, crop.id])
        this.grownNow.push({ crop, medium: norm(r.medium), fills: n(r.medium_fills) ?? 1 })
        const perG = n(r.seed_price_per_g)
        if (perG) {
          const item = await this.item(`${crop.name} seed`, 'consumable', 'g', 'seed')
          await this.purchase(item, this.costFrom, round(perG * 1000, 4), 1000)
          await this.recipeLine(crop.id, item, null)
        }
      })
    }
  }

  async loadProducts() {
    for (const r of this.rows('products')) {
      if (blank(r.name)) continue
      await this.attempt(r, async () => {
        const known = this.products.has(norm(r.name))
        const id = await this.product(r.name)
        if (known) this.had('products')
        const price = toNumber(r.price)
        if (price != null && price >= 0 && !(await this.one('select 1 from product_prices where user_id = $1 and product_id = $2 and customer_id is null limit 1', [this.uid, id]))) {
          await this.q('insert into product_prices (user_id, product_id, unit_price, valid_from) values ($1,$2,$3,$4)', [this.uid, id, price, this.today])
          this.count('prices')
        }
      })
    }
    for (const r of this.rows('recipes')) {
      if (blank(r.product) || blank(r.crop)) continue
      await this.attempt(r, async () => {
        const grams = toNumber(r.grams)
        if (!(grams > 0)) return this.skip(r, 'No weight for this ingredient.')
        const crop = await this.crop(r.crop)
        if (!crop) return
        const id = await this.product(r.product)
        const { rowCount } = await this.q('insert into product_crops (user_id, product_id, crop_id, grams) values ($1,$2,$3,$4) on conflict (user_id, product_id, crop_id) do nothing', [this.uid, id, crop.id, grams])
        if (rowCount) this.count('recipe_lines')
      })
    }
  }

  async loadCosts() {
    for (const r of this.rows('tray_inputs')) {
      await this.attempt(r, async () => {
        const price = toNumber(r.bag_price), trays = toNumber(r.trays_per_bag)
        if (!(price >= 0) || !(trays > 0) || blank(r.item)) return this.skip(r, 'Needs a name, a bag price and trays per bag.')
        const item = await this.item(r.item, 'consumable', 'tray', 'compost')
        await this.purchase(item, this.costFrom, price, trays)
        for (const g of this.grownNow) if (g.medium === norm(r.medium)) await this.recipeLine(g.crop.id, item, g.fills)
      })
    }
    for (const r of this.rows('packaging')) {
      await this.attempt(r, async () => {
        const price = toNumber(r.price_each)
        if (!(price >= 0) || blank(r.item)) return this.skip(r, 'Needs a name and a price.')
        const item = await this.item(r.item, 'consumable', 'each', r.category === 'label' ? 'label' : 'packaging')
        await this.purchase(item, this.costFrom, price, 1)
      })
    }
    for (const r of this.rows('overheads')) {
      await this.attempt(r, async () => {
        const amount = toNumber(r.amount), frequency = norm(r.frequency)
        if (!(amount > 0)) return
        if (!FREQUENCIES.includes(frequency)) return this.skip(r, `Say how often it is paid: ${FREQUENCIES.join(', ')}.`)
        const category = ['electricity', 'water', 'rent', 'labour', 'delivery'].includes(r.category) ? r.category : 'other'
        const item = await this.item(r.name, 'overhead', frequency, category)
        if (await this.one('select 1 from overheads where user_id = $1 and item_id = $2 limit 1', [this.uid, item])) return this.had('overheads')
        await this.q("insert into overheads (user_id, item_id, valid_from, basis, amount, frequency) values ($1,$2,$3,'amount',$4,$5)", [this.uid, item, this.costFrom, amount, frequency])
        this.count('overheads')
      })
    }
    for (const r of this.rows('equipment')) {
      await this.attempt(r, async () => {
        const date = this.day(r.date), cost = toNumber(r.cost), qty = Math.round(toNumber(r.qty) ?? 1) || 1, life = toNumber(r.life_years)
        if (!date || !(cost >= 0) || blank(r.item)) return this.skip(r, 'Needs a name, a date and a cost.')
        const category = ['tray', 'tool', 'light', 'shelving'].includes(r.category) ? r.category : 'other'
        const item = await this.item(r.item, 'equipment', 'each', category)
        const each = round(cost / qty, 4)
        if (await this.one('select 1 from equipment_assets where user_id = $1 and item_id = $2 and purchased_on = $3 and price_each = $4', [this.uid, item, date, each])) return this.had('equipment')
        await this.q('insert into equipment_assets (user_id, item_id, purchased_on, quantity, price_each, method, life_years, notes) values ($1,$2,$3,$4,$5,$6,$7,$8)',
          [this.uid, item, date, qty, each, life > 0 ? 'straight_line' : 'expense_now', life > 0 ? life : null, words(r.notes, 2000)])
        this.count('equipment')
      })
    }
  }

  async loadSowings() {
    const claimed = new Set()
    for (const r of this.rows('sowings')) {
      await this.attempt(r, async () => {
        const date = this.day(r.date), trays = toNumber(r.trays)
        if (!date || !Number.isInteger(trays) || trays < 1 || blank(r.crop)) return this.skip(r, 'Needs a date, a crop and a whole number of trays.')
        if (date > this.today) return this.skip(r, 'Sown in the future, so it is a plan rather than a sowing.')
        const crop = await this.crop(r.crop)
        if (!crop) return
        const seed = toNumber(r.seed_g_per_tray), medium = words(r.medium, 100), notes = words(r.notes, 2000)
        this.sowing.trays += trays
        const found = (await this.q('select id from plantings where user_id = $1 and crop_id = $2 and sown_on = $3 and trays = $4 and notes is not distinct from $5 order by id', [this.uid, crop.id, date, trays, notes])).rows.find((p) => !claimed.has(p.id))
        let id = found?.id
        if (id) this.had('sowings')
        else {
          id = (await this.one('insert into plantings (user_id, crop_id, sown_on, trays, seed_g_per_tray, medium, notes) values ($1,$2,$3,$4,$5,$6,$7) returning id',
            [this.uid, crop.id, date, trays, seed > 0 ? seed : null, medium, notes])).id
          await this.q('insert into growing_crops (user_id, crop_id) values ($1,$2) on conflict do nothing', [this.uid, crop.id])
          await logPlantingCost(this.c, this.uid, id, { basis: 'backfilled' })
          this.count('sowings')
        }
        claimed.add(id)
        if (!blank(r.ref)) this.sowingRefs.set(norm(r.ref), id)
      })
    }
  }

  async loadHarvests() {
    const claimed = new Set()
    const rows = this.rows('harvests').map((r) => ({ ...r, on: this.day(r.date) })).sort((a, b) => String(a.on).localeCompare(String(b.on)))
    for (const r of rows) {
      await this.attempt(r, async () => {
        const trays = toNumber(r.trays) ?? 0, failed = toNumber(r.trays_failed) ?? 0
        if (!r.on || r.on > this.today) return this.skip(r, 'No harvest date that has happened yet.')
        if (!Number.isInteger(trays) || !Number.isInteger(failed) || trays < 0 || failed < 0 || trays + failed === 0) return this.skip(r, 'No number of trays.')
        let p = null
        if (!blank(r.sowing_ref)) {
          const id = this.sowingRefs.get(norm(r.sowing_ref))
          if (!id) return this.skip(r, `Its sowing (${r.sowing_ref}) is not in the sowings.`)
          p = await this.one('select id, crop_id from plantings where id = $1 and user_id = $2', [id, this.uid])
        } else {
          if (blank(r.crop)) return this.skip(r, 'No crop or sowing given.')
          const crop = await this.crop(r.crop)
          if (!crop) return
          p = await this.one(
            `select p.id, p.crop_id from plantings p where p.user_id = $1 and p.crop_id = $2 and p.sown_on <= $3 and p.trays >=
                 $4 + coalesce((select sum(trays) from harvests h where h.planting_id = p.id and h.user_id = p.user_id and not h.automatic), 0)
                    + coalesce((select sum(trays) from discards d where d.planting_id = p.id and d.user_id = p.user_id), 0)
              order by p.sown_on, p.id limit 1`, [this.uid, crop.id, r.on, trays + failed])
          if (!p) return this.skip(r, 'No sowing with that many trays left to cut.')
        }
        if (trays) {
          const there = (await this.q('select id from harvests where user_id = $1 and planting_id = $2 and harvested_on = $3 and trays = $4 and not automatic', [this.uid, p.id, r.on, trays])).rows.find((h) => !claimed.has(h.id))
          if (there) { claimed.add(there.id); this.had('harvests') } else {
            const g = toNumber(r.yield_g)
            const [id] = await harvestTrays(this.c, this.uid, { pids: [p.id], harvestedOn: r.on, trays, each: null, yieldG: g > 0 ? g : null, weighed: trays, notes: words(r.notes, 2000) })
            claimed.add(id)
            this.count('harvests')
          }
        }
        if (failed) {
          if (await this.one('select 1 from discards where user_id = $1 and planting_id = $2 and discarded_on = $3 and trays = $4', [this.uid, p.id, r.on, failed])) return this.had('losses')
          const reason = ['mould', 'damping_off', 'pests', 'dried_out', 'poor_germination', 'contamination', 'overgrown', 'unsold'].includes(r.fail_reason) ? r.fail_reason : 'other'
          await this.q('insert into discards (user_id, planting_id, discarded_on, trays, reason, notes) values ($1,$2,$3,$4,$5,$6)', [this.uid, p.id, r.on, failed, reason, words(r.fail_reason, 2000)])
          this.count('losses')
        }
        this.cropsHarvested.add(p.crop_id)
      })
    }
    for (const id of this.cropsHarvested) await refreshStats(this.c, this.uid, id)
  }

  async loadStandingOrders() {
    for (const r of this.rows('standing_orders')) {
      await this.attempt(r, async () => {
        const weekday = toWeekday(r.weekday), qty = toNumber(r.qty)
        if (!weekday || !Number.isInteger(qty) || qty < 1 || blank(r.customer) || blank(r.product)) return this.skip(r, 'Needs a customer, a weekday, a product and a quantity.')
        const customer = await this.customer(r.customer), product = await this.product(this.itemName(r.product))
        const cycle = ['week1', 'week2'].includes(r.cycle) ? r.cycle : 'every'
        const price = toNumber(r.price)
        if (price != null && !(await this.one('select 1 from product_prices where user_id = $1 and product_id = $2 and customer_id = $3 limit 1', [this.uid, product, customer]))) {
          await this.q('insert into product_prices (user_id, customer_id, product_id, unit_price, valid_from) values ($1,$2,$3,$4,$5)', [this.uid, customer, product, price, this.today])
        }
        if (await this.one('select 1 from customer_rota where user_id = $1 and customer_id = $2 and product_id = $3 and weekday = $4 and cycle = $5 and (valid_to is null or valid_to >= current_date)', [this.uid, customer, product, weekday, cycle])) return this.had('standing_orders')
        await this.q("update customers set order_pattern = 'standing' where id = $1 and user_id = $2 and order_pattern = 'random'", [customer, this.uid])
        await this.standing(customer, product, weekday, cycle, qty, this.today)
      })
    }
  }

  async standing(customer, product, weekday, cycle, qty, from) {
    await this.q("insert into customer_rota (user_id, customer_id, product_id, weekday, cycle, qty, unit, valid_from) values ($1,$2,$3,$4,$5,$6,'each',$7)", [this.uid, customer, product, weekday, cycle, qty, from])
    this.count('standing_orders')
  }

  /** week1 or week2: a new farm has not said which week is which, so the first fortnightly order sets it. */
  async cycleFor(day) {
    await this.q('insert into user_settings (user_id) values ($1) on conflict (user_id) do nothing', [this.uid])
    await this.q("update user_settings set rota_week1_start = $2::date - (extract(isodow from $2::date)::int - 1) where user_id = $1 and rota_week1_start is null", [this.uid, this.today])
    return `week${(await this.one('select rota_week_of($2::date, rota_week1_start) as n from user_settings where user_id = $1', [this.uid, day])).n}`
  }

  /** What each customer last paid for each thing, so the next order of it has their price. */
  async loadCustomerPrices() {
    if (!this.packed.size) return
    await this.q(
      `insert into product_prices (user_id, customer_id, product_id, unit_price, valid_from)
       select distinct on (o.customer_id, l.product_id) o.user_id, o.customer_id, l.product_id, l.unit_price, $3::date
         from order_lines l join orders o on o.id = l.order_id and o.user_id = l.user_id
        where o.user_id = $1 and o.id = any($2::bigint[]) and l.unit <> 'receipt' and l.unit_price > 0 and o.delivery_date >= $3::date - 84
          and not exists (select 1 from product_prices x where x.user_id = o.user_id and x.customer_id = o.customer_id and x.product_id = l.product_id)
        order by o.customer_id, l.product_id, o.delivery_date desc, o.id desc`, [this.uid, [...this.orderIds], this.today])
  }

  /** Who takes the same thing on the same day: put on the standing orders. Who comes regularly but changes: listed, not added. */
  async loadHabits() {
    this.habits = { added: [], varies: [], stopped: [] }
    if (!this.plan.standing_from_history) return
    const past = this.sales.list.filter((s) => s.date <= this.today)
    const end = past.reduce((m, s) => (s.date > m ? s.date : m), '')
    if (!end || end < addDays(this.today, -21)) { this.notes.add('The sales stop too long ago to say what anyone takes now, so no standing orders were worked out.'); return }
    const openWeeks = new Set(past.map((s) => addDays(s.date, 1 - (new Date(`${s.date}T00:00:00Z`).getUTCDay() || 7))))
    const visits = new Map()
    const visit = (who, date) => {
      const key = nameKey(who)
      const v = visits.get(key) ?? { who, days: new Map() }
      visits.set(key, v)
      if (!v.days.has(date)) v.days.set(date, { date, amount: 0, items: null })
      return v.days.get(date)
    }
    for (const s of past) visit(s.who, s.date).amount = round(visit(s.who, s.date).amount + s.amount)
    for (const d of this.packed.values()) if (d.date <= this.today) visit(d.who, d.date).items = [...d.items].map(([name, qty]) => ({ name, qty }))

    const excluded = new Set((this.plan.not_standing ?? []).map((n) => nameKey(this.canonical(n))))
    const listed = new Set(this.rows('standing_orders').filter((r) => !blank(r.customer)).map((r) => nameKey(this.canonical(r.customer))))
    for (const [key, v] of [...visits].sort((a, b) => a[0].localeCompare(b[0]))) {
      const customer = this.customers.get(key)
      if (!customer || excluded.has(key) || listed.has(key)) continue
      const days = [...v.days.values()]
      const h = habit(days, openWeeks, end)
      if (!h) continue
      const { name, order_pattern: pattern } = await this.one('select name, order_pattern from customers where id = $1 and user_id = $2', [customer, this.uid])
      const often = `${h.every === 7 ? 'Weekly' : 'Fortnightly'}, ${DAY_NAMES[h.weekday - 1]}s`
      if (h.state === 'stopped') { this.habits.stopped.push({ customer: name, often, last: h.last }); continue }
      if (h.state !== 'steady') { this.habits.varies.push({ customer: name, often, last: h.last, why: h.state === 'unknown' ? 'The sheets do not say what they take.' : 'What they take changes.' }); continue }
      // a standing order already in the app is the farmer's: left alone
      if (pattern === 'standing' && (await this.one('select 1 from customer_rota where user_id = $1 and customer_id = $2 and (valid_to is null or valid_to >= current_date) limit 1', [this.uid, customer]))) continue
      // nothing already sold today, or already entered ahead, is ordered a second time
      const sold = this.sales.list.filter((s) => nameKey(s.who) === key).reduce((m, s) => (s.date > m ? s.date : m), '')
      const from = sold >= this.today ? addDays(sold, 1) : this.today
      const next = nextDue(h, from)
      const cycle = h.every === 7 ? 'every' : await this.cycleFor(next)
      await this.q("update customers set order_pattern = 'standing', active = true, stage = 'customer' where id = $1 and user_id = $2", [customer, this.uid])
      for (const item of h.usual.items) await this.standing(customer, await this.product(item.name), h.weekday, cycle, item.qty, from)
      this.habits.added.push({ customer: name, often, takes: h.usual.items.map((i) => `${i.qty} × ${i.name}`).join(' + '), paid: h.usual.amount || null, next })
    }
  }

  /** Recipes for sized items: the same proportions as the mix they are made of, at their own weight. */
  async loadItemRecipes() {
    for (const [written, spec] of Object.entries(this.plan.item_products ?? {})) {
      const grams = toNumber(spec?.grams)
      const product = this.products.get(norm(this.itemName(written)))
      if (!product || !spec?.mix || !(grams > 0)) continue
      const mix = this.products.get(norm(spec.mix))
      const { rows } = mix ? await this.q('select crop_id, grams::float8 as grams from product_crops where user_id = $1 and product_id = $2', [this.uid, mix]) : { rows: [] }
      const total = rows.reduce((a, r) => a + r.grams, 0)
      if (!total) { this.notes.add(`No recipe called "${spec.mix}" was found for ${this.itemName(written)}.`); continue }
      if (product === mix || (await this.one('select 1 from product_crops where user_id = $1 and product_id = $2 limit 1', [this.uid, product]))) continue
      for (const r of rows) {
        await this.q('insert into product_crops (user_id, product_id, crop_id, grams) values ($1,$2,$3,$4) on conflict do nothing', [this.uid, product, r.crop_id, round((r.grams * grams) / total)])
        this.count('recipe_lines')
      }
    }
  }

  /** What the standing orders put on the next seven days, so it can be seen before anything is saved. */
  async coming() {
    const due = await dueDeliveries(this.c, this.today, addDays(this.today, 7))
    if (!due.size) return []
    const { rows: names } = await this.q('select id, name from customers where user_id = $1', [this.uid])
    const { rows: products } = await this.q('select id, name from products where user_id = $1', [this.uid])
    const who = new Map(names.map((r) => [r.id, r.name])), what = new Map(products.map((r) => [r.id, r.name]))
    return [...due.values()].map((d) => ({
      date: d.day, customer: who.get(d.customer_id),
      takes: [...d.lines.values()].map((l) => `${l.qty} × ${what.get(l.product_id) ?? 'crop'}`).join(' + '),
      total: round([...d.lines.values()].reduce((a, l) => a + l.qty * (l.price ?? 0), 0)),
    })).sort((a, b) => a.date.localeCompare(b.date) || a.customer.localeCompare(b.customer))
  }

  /** What the second table says about each sale, by the sales tab's row number or by invoice number. */
  statuses(sheetKey) {
    const by = new Map()
    for (const ds of this.datasets('payment_status')) {
      if (ds.applies_to && ds.applies_to !== sheetKey) continue
      const invoice = ds.match_by === 'invoice_ref'
      for (const r of rowsOf(ds, this.sheets)) {
        const key = invoice ? norm(r.invoice_ref) : toNumber(r.sales_row)
        const due = toNumber(r.amount_due)
        if (key && due != null) by.set(`${invoice ? 'ref' : 'row'}:${key}`, { due, paidOn: this.day(r.paid_date), ref: words(r.invoice_ref, 200) })
      }
    }
    return by
  }

  /** One sales row, understood: who, when, how much, and what has been paid. */
  sale(ds, r, statuses, unmapped) {
    const date = this.day(r.date)
    const who = blank(r.customer) ? null : this.canonical(r.customer)
    const qty = toNumber(r.qty), price = toNumber(r.unit_price)
    let amount = toNumber(r.amount)
    if (amount == null && qty != null && price != null) amount = round(qty * price)
    if (!date && !who && amount == null) return null
    if (!date) return this.skip(r, `No date I can read (${r.date ?? 'blank'}).`), null
    if (!who) return this.skip(r, 'No customer name.'), null
    if (amount == null) return this.skip(r, 'No amount.'), null
    if (amount < 0) return this.skip(r, 'A negative amount (a refund or correction), which orders cannot hold.'), null
    amount = round(amount)

    const ref = words(r.invoice_ref, 200)
    const status = statuses.get(`row:${r._row}`) ?? (ref ? statuses.get(`ref:${norm(ref)}`) : undefined)
    const mark = norm(r.paid)
    const map = Object.fromEntries(Object.entries(ds.value_maps?.paid ?? {}).map(([k, v]) => [norm(k), v]))
    let as = ds.paid_default === 'paid' ? 'other' : 'unpaid'
    if (ds.columns?.paid || r.paid != null) {
      as = map[mark] ?? (mark ? map['*'] : ds.paid_default === 'paid' ? 'other' : 'unpaid')
      if (!as) { unmapped.set(mark, (unmapped.get(mark) ?? 0) + 1); as = 'unpaid' }
    }
    const free = as === 'free'
    let paid = 0, method = ['cash', 'bank_transfer', 'card', 'other'].includes(as) ? as : 'other'
    let paidOn = this.day(r.paid_date) ?? date
    if (status) {
      paid = Math.max(0, round(amount - Math.max(0, status.due)))
      if (!['cash', 'bank_transfer', 'card'].includes(as)) method = 'bank_transfer'
      paidOn = status.paidOn ?? paidOn
    } else if (as === 'part') {
      const left = toNumber(/[\d,]+(\.\d+)?/.exec(mark)?.[0])
      paid = left == null ? 0 : Math.max(0, round(amount - left))
    } else if (!free && as !== 'unpaid') paid = amount
    return {
      r, date, who, amount, free, paid: free ? 0 : paid, method, paidOn, ref: ref ?? status?.ref ?? null,
      product: words(r.product, 120), qty, notes: words(r.notes, 800),
    }
  }

  async loadSales() {
    const seen = new Set((await this.q("select import_ref from orders where user_id = $1 and import_ref like 'upload:%'", [this.uid])).rows.map((x) => x.import_ref))
    const existing = new Map((await this.q("select id, import_ref from orders where user_id = $1 and import_ref like 'upload:%'", [this.uid])).rows.map((x) => [x.import_ref, x.id]))
    const nth = new Map()
    for (const ds of this.datasets('sales')) {
      const sheetKey = ds.sheet, statuses = this.statuses(sheetKey), unmapped = new Map()
      const sales = rowsOf(ds, this.sheets).map((r) => this.sale(ds, r, statuses, unmapped)).filter(Boolean)
      if (unmapped.size) this.problems.add(`Say what these paid markers mean in value_maps.paid: ${[...unmapped].slice(0, 20).map(([k, n]) => `"${k}" (${n} rows)`).join(', ')}.`)
      this.itemise(sales)
      // line-by-line sheets: one order for each customer and day (and invoice)
      const grouped = ds.group_rows ?? Boolean(ds.columns?.product)
      const orders = new Map()
      for (const s of sales) {
        const key = grouped ? `${s.date}|${norm(s.who)}|${norm(s.ref)}` : `row${s.r._row}|${orders.size}`
        if (!orders.has(key)) orders.set(key, [])
        orders.get(key).push(s)
        this.sales.rows++
        this.sales.total = round(this.sales.total + s.amount)
        if (!this.sales.from || s.date < this.sales.from) this.sales.from = s.date
        if (!this.sales.to || s.date > this.sales.to) this.sales.to = s.date
        this.sales.list.push({ date: s.date, amount: s.amount, free: s.free, who: s.who })
      }
      for (const lines of orders.values()) {
        const first = lines[0]
        const base = JSON.stringify([first.r._sheet, first.date, norm(first.who), lines.map((s) => [s.amount, s.product, s.qty])])
        const n = (nth.get(base) ?? 0) + 1
        nth.set(base, n)
        const importRef = `upload:${createHash('sha1').update(`${base}#${n}`).digest('hex')}`
        if (seen.has(importRef)) { this.had('orders'); this.orderIds.add(existing.get(importRef)); continue }
        await this.attempt(first.r, () => this.addOrder(lines, importRef))
      }
    }
  }

  /** The packing list: customer and day -> what went out. */
  readItems() {
    this.packed = new Map()                          // "who|date" -> { who, date, items: Map name -> qty, used }
    for (const r of this.rows('delivery_items')) {
      const date = this.day(r.date)
      if (!date || blank(r.customer)) continue
      const items = blank(r.items) ? (blank(r.product) ? [] : [{ name: String(r.product).trim(), qty: toNumber(r.qty) ?? 1 }]) : parseItems(r.items)
      const who = this.canonical(r.customer), key = `${nameKey(who)}|${date}`
      const d = this.packed.get(key) ?? { who, date, items: new Map(), used: false }
      for (const i of items) if (Number.isInteger(i.qty) && i.qty > 0) { const n = this.itemName(i.name); d.items.set(n, (d.items.get(n) ?? 0) + i.qty) }
      if (d.items.size) this.packed.set(key, d)
    }
  }

  /** Give each sale that only has a total the items packed for it, and work out what each item cost. The total is never changed. */
  itemise(sales) {
    if (!this.packed.size) return
    const matched = []
    for (const s of sales) {
      if (s.product || s.free || !(s.amount > 0)) continue
      for (const off of [0, -1, 1]) {
        const d = this.packed.get(`${nameKey(s.who)}|${addDays(s.date, off)}`)
        if (d && !d.used) { d.used = true; s.items = [...d.items].map(([name, qty]) => ({ name, qty })); matched.push(s); break }
      }
    }
    // a delivery of one kind of thing says what that thing costs: that customer's own figure first, then everybody's
    const own = new Map(), any = new Map()
    const push = (map, k, v) => map.set(k, [...(map.get(k) ?? []), v])
    for (const s of matched) if (s.items.length === 1) { const each = s.amount / s.items[0].qty; push(own, `${nameKey(s.who)}|${s.items[0].name}`, each); push(any, s.items[0].name, each) }
    const middle = (list) => (list ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null)
    for (const s of matched) {
      s.priced = priceItems(s.amount, s.items, (name) => middle(own.get(`${nameKey(s.who)}|${name}`)) ?? middle(any.get(name)))
      if (s.items.length > 1) this.notes.add('Where one payment covered several items, the price of each was worked out from what those items cost on their own.')
    }
  }

  async addOrder(lines, importRef) {
    const { uid } = this
    const first = lines[0]
    const customer = await this.customer(first.who, first.date)
    const ref = lines.find((s) => s.ref)?.ref ?? null
    const notes = [
      `From your spreadsheet: ${first.r._sheet}${first.r._row ? ` row ${first.r._row}` : ''}`,
      ref && ref.length > 40 && `Full invoice reference: ${ref}`,
      ...lines.filter((s) => s.free).map((s) => `Given free (£${s.amount.toFixed(2)})`),
      ...new Set(lines.map((s) => s.notes).filter(Boolean)),
    ].filter(Boolean).join(' | ').slice(0, 2000)
    const { id } = await this.one(
      `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, invoice_ref, invoiced_on, notes, import_ref)
       values ($1,$2,$3,$4,'ad_hoc',$5,$6,$7,$8,$9) returning id`,
      [uid, customer, first.date < this.today ? first.date : this.today, first.date, first.date > this.today ? 'confirmed' : 'delivered', ref?.slice(0, 40) ?? null, ref ? first.date : null, notes, importRef])
    const out = new Map()                                  // the same product twice on one order is one line
    let receipt = 0
    for (const s of lines) {
      if (s.priced) {
        for (const l of s.priced.lines) {
          const key = `${norm(l.name)}|${l.each}`
          if (out.has(key)) out.get(key).qty += l.qty
          else out.set(key, { product: l.name, qty: l.qty, each: l.each })
        }
        receipt = Math.round((receipt + s.priced.rest) * 10_000) / 10_000
        continue
      }
      const value = s.free ? 0 : s.amount
      const whole = s.product && Number.isInteger(s.qty) && s.qty > 0 && s.qty <= 100000
      const each = whole ? round(value / s.qty, 4) : null
      if (!whole || round(each * s.qty) !== value) {
        if (s.product) this.notes.add('Some rows had a product but no whole quantity that divides the amount, so only their total was kept.')
        receipt = round(receipt + value)
        continue
      }
      const key = `${norm(s.product)}|${each}`
      if (out.has(key)) out.get(key).qty += s.qty
      else if ([...out.keys()].some((k) => k.startsWith(`${norm(s.product)}|`))) receipt = round(receipt + value)      // same product at another price
      else out.set(key, { product: s.product, qty: s.qty, each })
    }
    for (const l of out.values()) {
      await this.q("insert into order_lines (user_id, order_id, product_id, qty_ordered, qty_delivered, unit, unit_price) values ($1,$2,$3,$4,$5,'each',$6)",
        [uid, id, await this.product(l.product), l.qty, first.date > this.today ? null : l.qty, l.each])
    }
    if (receipt > 0 || !out.size) {
      await this.q("insert into order_lines (user_id, order_id, product_id, qty_ordered, qty_delivered, unit, unit_price) values ($1,$2,$3,1,$4,'receipt',$5)",
        [uid, id, await this.product(RECEIPT_PRODUCT), first.date > this.today ? null : 1, receipt])
    }
    const paid = round(lines.reduce((a, s) => a + s.paid, 0))
    if (paid > 0) {
      const p = lines.find((s) => s.paid > 0)
      await this.q('insert into order_payments (user_id, order_id, paid_on, amount, method, notes) values ($1,$2,$3,$4,$5,$6)', [uid, id, p.paidOn, paid, p.method, 'From your spreadsheet'])
      this.count('payments')
    }
    this.count('orders')
    if (lines.some((s) => s.priced)) this.count('itemised_sales')
    this.orderIds.add(id)
  }

  /** Someone who has not bought for a while was a customer once: kept, but not listed as buying now. */
  async settleCustomers() {
    const after = this.plan.dormant_after_days ?? 90
    if (!(after > 0)) return
    const cutoff = addDays(this.today, -after)
    for (const [id, c] of this.newCustomers) {
      if (c.staged || !c.last || c.last >= cutoff) continue
      if (await this.one('select 1 from customer_rota where user_id = $1 and customer_id = $2 limit 1', [this.uid, id])) continue
      await this.q("update customers set stage = 'dormant' where id = $1 and user_id = $2", [id, this.uid])
      this.count('dormant_customers')
    }
  }

  /** The sheet's own totals against what is now in the app. */
  checks(owedTotal) {
    const out = []
    for (const k of this.plan.checks ?? []) {
      const sheet = this.sheets.find((s) => s.key === k.sheet)
      const label = String(k.label ?? k.measure).slice(0, 120)
      if (k.measure === 'sales_by_week') {
        let weeks = 0, agree = 0
        const differ = []
        for (const cells of sheet.rows.slice((k.first_row ?? 2) - 1)) {
          const end = this.day(cells[colIndex(k.week_ending)]), says = toNumber(cells[colIndex(k.total)])
          if (!end || says == null) continue
          const week = this.sales.list.filter((s) => s.date > addDays(end, -7) && s.date <= end)
          const has = round(week.reduce((a, s) => a + s.amount, 0))
          const sold = round(week.reduce((a, s) => a + (s.free ? 0 : s.amount), 0))      // some sheets leave what was given away out of a week's total
          weeks++
          if (Math.abs(has - says) < 0.015 || Math.abs(sold - says) < 0.015) agree++
          else if (differ.length < 12) differ.push({ week_ending: end, sheet_says: says, app_has: has })
        }
        out.push({ label, ok: weeks > 0 && agree === weeks, sheet_says: `${weeks} weeks`, app_has: `${agree} of ${weeks} weeks agree`, differ })
        continue
      }
      const m = /^([A-Z]+)(\d+)$/.exec(k.cell)
      const says = toNumber(sheet.rows[Number(m[2]) - 1]?.[colIndex(m[1])])
      const has = { sales_total: this.sales.total, owed_total: owedTotal, sales_rows: this.sales.rows, trays_sown: this.sowing.trays }[k.measure]
      out.push({ label, ok: says != null && Math.abs(says - has) < 0.015, sheet_says: says, app_has: has })
    }
    return out
  }

  async report() {
    const ids = [...this.orderIds]
    const { rows: [t] } = await this.q('select coalesce(sum(total),0)::float8 as total, coalesce(sum(amount_paid),0)::float8 as paid, coalesce(sum(balance_owed),0)::float8 as owed from order_totals where user_id = $1 and order_id = any($2::bigint[])', [this.uid, ids])
    const { rows: owedBy } = await this.q(
      `select c.name as customer, sum(t.balance_owed)::float8 as owed, count(*)::int as sales from order_totals t join customers c on c.id = t.customer_id and c.user_id = t.user_id
        where t.user_id = $1 and t.order_id = any($2::bigint[]) and t.balance_owed > 0 group by c.name order by 2 desc limit 40`, [this.uid, ids])
    const { rows: top } = await this.q(
      `select c.name as customer, sum(t.total)::float8 as total, count(*)::int as sales, max(t.delivery_date)::text as last from order_totals t join customers c on c.id = t.customer_id and c.user_id = t.user_id
        where t.user_id = $1 and t.order_id = any($2::bigint[]) group by c.name order by 2 desc limit 15`, [this.uid, ids])
    return {
      created: this.created, already_there: this.already,
      totals: { sales_rows: this.sales.rows, sales: round(this.sales.total), in_app: round(t.total), paid: round(t.paid), owed: round(t.owed), from: this.sales.from, to: this.sales.to, trays_sown: this.sowing.trays,
        given_free: round(this.sales.list.reduce((a, s) => a + (s.free ? s.amount : 0), 0)) },          // in the sheet's total, not money in the app
      checks: this.checks(round(t.owed)), owed_by_customer: owedBy, top_customers: top,
      standing: this.habits.added, varies: this.habits.varies, stopped: this.habits.stopped, coming: await this.coming(),
      skipped: this.skipped, skipped_count: this.skippedCount, notes: [...this.notes],
      not_loaded: (this.plan.ignored ?? []).map((x) => ({ sheet: this.sheets.find((s) => s.key === x.sheet)?.name ?? x.sheet, reason: String(x.reason ?? '').slice(0, 300) })),
      problems: [...this.problems],
    }
  }
}

const ROLLBACK = Symbol('preview')

/**
 * Follow the plan. commit false = a preview: the same work, then undone. Nothing is ever saved while the report lists problems.
 * -> { problems, loaded, created, already_there, totals, checks, ... }
 */
export async function runPlan(db, userId, plan, sheets, { commit = false } = {}) {
  const wrong = checkPlan(plan, sheets)
  if (wrong.length) return { problems: wrong, loaded: false }
  let report
  try {
    await db.tx(async (c) => {
      // history from a spreadsheet does not use up the free trial (db/29_trial.sql); automatic steps wait their turn
      await c.query("select set_config('app.importing', 'on', true), pg_advisory_xact_lock(hashtext('automatic:' || $1))", [userId])
      const load = new Load(c, userId, plan, sheets)
      await load.start()
      await load.loadCustomers()
      await load.loadCrops()
      await load.loadProducts()
      await load.loadCosts()
      await load.loadSowings()
      await load.loadHarvests()
      load.readItems()
      await load.loadSales()
      await load.loadCustomerPrices()
      await load.loadStandingOrders()
      await load.loadHabits()
      await load.loadItemRecipes()
      await load.settleCustomers()
      report = await load.report()
      if (!commit || report.problems.length) throw ROLLBACK
    })
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
  return { ...report, loaded: commit && !report.problems.length }
}
