import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { body, bool, f, int, oneOf } from './input.js'
import { crud } from './crud.js'

// Costs: items -> purchases -> recipes -> equipment -> overheads -> totals. Everything is per user (req.db).
// Per-tray figures are never typed in; they are derived by the views in db/05_costs.sql.
export const router = Router()
router.use(scoped)

const KINDS = ['consumable', 'equipment', 'overhead']
const CATEGORIES = ['seed', 'compost', 'packaging', 'label', 'tray', 'tool', 'light', 'shelving', 'electricity', 'water', 'rent', 'labour', 'delivery', 'other']
const METHODS = ['latest', 'average_recent']

// ---- settings ------------------------------------------------------------------------------
async function loadCostSettings(db, userId) {
  const { rows: [s] } = await db.query(
    'select default_unit_cost_method, average_recent_n, include_labour from cost_settings where user_id = $1', [userId])
  return s ?? { default_unit_cost_method: 'latest', average_recent_n: 3, include_labour: false }
}
router.get('/costs/settings', async (req, res) => res.json({ ok: true, settings: await loadCostSettings(req.db, req.auth.userId) }))
router.put('/costs/settings', async (req, res) => {
  const b = body(req)
  const cur = await loadCostSettings(req.db, req.auth.userId)
  const next = {
    default_unit_cost_method: 'default_unit_cost_method' in b ? oneOf(b.default_unit_cost_method, METHODS, 'Unit cost method') : cur.default_unit_cost_method,
    average_recent_n: 'average_recent_n' in b ? int(b.average_recent_n, 'Purchases to average', { min: 1, max: 50 }) : cur.average_recent_n,
    include_labour: 'include_labour' in b ? bool(b.include_labour, 'Include labour') : cur.include_labour,
  }
  await req.db.query(
    `insert into cost_settings (user_id, default_unit_cost_method, average_recent_n, include_labour) values ($1,$2,$3,$4)
     on conflict (user_id) do update set default_unit_cost_method=excluded.default_unit_cost_method,
       average_recent_n=excluded.average_recent_n, include_labour=excluded.include_labour`,
    [req.auth.userId, next.default_unit_cost_method, next.average_recent_n, next.include_labour])
  res.json({ ok: true, settings: next })
})

// ---- 1. items ------------------------------------------------------------------------------
// Items list with the current unit cost of each consumable (null until it has a purchase).
router.get('/costs/items', async (req, res) => {
  const { rows } = await req.db.query(
    `select to_jsonb(i) || jsonb_build_object('unit_cost', u.unit_cost, 'unit_cost_used', u.method) as j
       from cost_items i left join item_unit_costs u on u.item_id = i.id and u.user_id = i.user_id
      where i.user_id = $1
        and ($2::text is null or i.kind = $2) and ($3::boolean is null or i.archived = $3)
      order by i.kind, i.name`,
    [req.auth.userId, typeof req.query.kind === 'string' && req.query.kind ? oneOf(req.query.kind, KINDS, 'kind') : null,
      req.query.archived === 'true' ? true : req.query.archived === 'false' ? false : null])
  res.json({ ok: true, count: rows.length, items: rows.map((r) => r.j) })
})
crud(router, '/costs/items', {
  table: 'cost_items', list: false, order: 'kind, name',
  fields: {
    name: f.text('Name', 120).req, kind: f.oneOf('Kind', KINDS).req, unit: f.text('Unit', 20).req,
    category: f.oneOf('Category', CATEGORIES), unit_cost_method: f.oneOf('Unit cost method', METHODS),
    notes: f.text('Notes', 2000), archived: f.bool('Archived'),
  },
})

// ---- 2. purchases --------------------------------------------------------------------------
crud(router, '/costs/purchases', {
  table: 'purchases', order: 'purchased_on desc, id desc', filters: ['item_id'],
  fields: {
    item_id: f.id('Item').req, supplier: f.text('Supplier', 120), purchased_on: f.date('Purchased on').req,
    price_paid: f.num('Price paid', { max: 1e7 }).req, pack_size: f.num('Pack size', { min: 0, max: 1e10, exclusiveMin: true }).req,
    notes: f.text('Notes', 2000),
  },
})

// ---- 3. recipes: what goes into one tray of a crop ----------------------------------------
// Either a quantity per tray, or from_planting_guide (seed grams come from the planting guide, entered once).
// Lines are dated (valid_from / valid_to, either may be empty). To change compost: set valid_to on the old line, add a new line with
// valid_from the next day. cost_per_tray and unit_cost are shown for lines that apply today (is_current); history keeps its own cost.
router.get('/costs/recipes', async (req, res) => {
  const cropId = req.query.crop_id ? int(req.query.crop_id, 'crop', { max: 1e9 }) : null
  const { rows } = await req.db.query(
    `select r.id, r.crop_id, c.name as crop_name, r.item_id, i.name as item_name, i.unit, i.category,
            r.from_planting_guide, r.qty_per_tray::float8 as qty_per_tray_entered, r.notes,
            r.valid_from::text as valid_from, r.valid_to::text as valid_to,
            (l.recipe_line_id is not null) as is_current,
            l.qty_per_tray::float8 as qty_per_tray, l.unit_cost::float8 as unit_cost, l.cost_per_tray::float8 as cost_per_tray
       from recipe_lines r
       join crops c on c.id = r.crop_id
       join cost_items i on i.id = r.item_id and i.user_id = r.user_id
       left join recipe_line_costs l on l.recipe_line_id = r.id
      where r.user_id = $1 and ($2::int is null or r.crop_id = $2)
      order by c.name, i.name, r.valid_from nulls first`, [req.auth.userId, cropId])
  res.json({ ok: true, count: rows.length, items: rows })
})
crud(router, '/costs/recipes', {
  table: 'recipe_lines', list: false, order: 'crop_id, item_id', filters: ['crop_id'],
  fields: {
    crop_id: f.id('Crop').req, item_id: f.id('Item').req,
    qty_per_tray: f.num('Quantity per tray', { min: 0, max: 1e7, exclusiveMin: true }),
    from_planting_guide: f.bool('From planting guide'), notes: f.text('Notes', 2000),
    valid_from: f.date('Valid from'), valid_to: f.date('Valid to'),
  },
})

// ---- 4. equipment --------------------------------------------------------------------------
crud(router, '/costs/equipment', {
  table: 'equipment_assets', order: 'purchased_on desc, id desc', filters: ['item_id'],
  fields: {
    item_id: f.id('Item').req, purchased_on: f.date('Purchased on').req, quantity: f.int('Quantity', { min: 1, max: 100000 }),
    price_each: f.num('Price each', { max: 1e7 }).req, resale_each: f.num('Resale value each', { max: 1e7 }),
    method: f.oneOf('Method', ['straight_line', 'per_use', 'expense_now']).req,
    life_years: f.num('Life (years)', { min: 0, max: 200, exclusiveMin: true }),
    life_uses: f.int('Life (uses)', { min: 1, max: 1e9 }), retired_on: f.date('Retired on'), notes: f.text('Notes', 2000),
  },
})

// ---- 5. overheads --------------------------------------------------------------------------
crud(router, '/costs/overheads', {
  table: 'overheads', order: 'valid_from desc, id desc', filters: ['item_id'],
  fields: {
    item_id: f.id('Item').req, basis: f.oneOf('Basis', ['amount', 'estimate']),
    amount: f.num('Amount', { max: 1e7 }), frequency: f.oneOf('Frequency', ['daily', 'weekly', 'monthly', 'quarterly', 'yearly']),
    watts: f.num('Watts', { min: 0, max: 1e6, exclusiveMin: true }),
    hours_per_day: f.num('Hours per day', { min: 0, max: 24, exclusiveMin: true }),
    price_per_kwh: f.num('Price per kWh', { max: 1000 }),
    valid_from: f.date('Valid from').req, valid_to: f.date('Valid to'), notes: f.text('Notes', 2000),
  },
})

// ---- 6. totals -----------------------------------------------------------------------------
// What each overhead / straight-line asset costs per day today (labour only if the user opted in).
router.get('/costs/daily-overheads', async (req, res) => {
  const { rows } = await req.db.query(
    `select item_id, name, category, source, per_day::float8 as per_day from daily_overhead_costs where user_id = $1 order by per_day desc`,
    [req.auth.userId])
  res.json({ ok: true, items: rows, per_day: rows.reduce((a, r) => a + r.per_day, 0) })
})

/**
 * Cost of one tray of each crop = consumables (recipe) + tray depreciation + a share of overheads.
 * The overhead share is today's daily overhead spread over the trays you sow per day on average (last 28 days);
 * until anything has been sown there is no share (null), never a made-up number.
 */
export async function costPerTray(db, userId) {
  const { rows: crops } = await db.query(
    `select c.id as crop_id, c.name, k.consumables_per_tray::float8 as consumables_per_tray, k.lines_missing_cost::int as lines_missing_cost
       from crop_consumable_cost_per_tray k join crops c on c.id = k.crop_id
      where k.user_id = $1 order by c.name`, [userId])
  const { rows: [d] } = await db.query(
    `select coalesce((select per_tray from tray_depreciation_per_use where user_id = $1), 0)::float8 as tray_depreciation,
            coalesce((select sum(per_day) from daily_overhead_costs where user_id = $1), 0)::float8 as overhead_per_day,
            coalesce((select sum(trays) from plantings where user_id = $1 and sown_on > current_date - 28), 0)::float8 / 28 as trays_per_day`,
    [userId])
  const overheadPerTray = d.trays_per_day > 0 ? d.overhead_per_day / d.trays_per_day : null
  return {
    tray_depreciation: d.tray_depreciation, overhead_per_day: d.overhead_per_day,
    trays_sown_per_day_28d: d.trays_per_day, overhead_per_tray: overheadPerTray,
    crops: crops.map((c) => ({
      ...c, tray_depreciation: d.tray_depreciation, overhead_per_tray: overheadPerTray,
      total_per_tray: c.lines_missing_cost > 0 ? null : c.consumables_per_tray + d.tray_depreciation + (overheadPerTray ?? 0),
    })),
  }
}
router.get('/costs/per-tray', async (req, res) => res.json({ ok: true, ...(await costPerTray(req.db, req.auth.userId)) }))
