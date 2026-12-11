import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, f, id as idOf, num, optId, text } from './input.js'
import { crud } from './crud.js'
import { productUnitCostAsOf } from './snapshots.js'
import { todayIso } from './dates.js'

// Products: what you sell (a "Salad box"), which microgreens go in one unit and how many grams of each, and which packaging
// items one unit uses. Everything is per user (req.db). Packaging cost is derived from the latest purchase prices, never typed in.
//
// active = false is archived: off sale, still named on old orders, can be brought back. only_for = made for one customer. shelved = on sale but
// off the main list. `used` says what refers to a product (why it cannot be deleted), and `unpriced` names who has a coming order for it with no price.
export const router = Router()
router.use(scoped)

const MAX_LINES = 50

// One query returns products with their crop lines and packaging lines nested; totals are added in JS.
const SELECT = `
  select p.id, p.name, p.description, p.active, p.one_off, p.notes, p.created_at, p.updated_at, p.only_for, p.shelved,
    (select cu.name from customers cu where cu.id = p.only_for and cu.user_id = p.user_id) as only_for_name,
    (select jsonb_build_object(
              'orders', count(distinct o.id), 'coming', count(distinct o.id) filter (where o.delivery_date >= current_date), 'last_on', max(o.delivery_date) filter (where o.delivery_date <= current_date),
              'standing', (select count(*) from customer_rota r where r.product_id = p.id and r.user_id = p.user_id and (r.valid_to is null or r.valid_to >= current_date)))
       from order_lines l join orders o on o.id = l.order_id and o.user_id = l.user_id
      where l.product_id = p.id and l.user_id = p.user_id and o.status <> 'cancelled') as used,
    coalesce((select jsonb_agg(distinct cu.name)
                from order_lines l join orders o on o.id = l.order_id and o.user_id = l.user_id join customers cu on cu.id = o.customer_id and cu.user_id = o.user_id
               where l.product_id = p.id and l.user_id = p.user_id and o.status = 'draft' and o.delivery_date >= current_date and l.unit_price = 0), '[]'::jsonb) as unpriced,
    coalesce((select jsonb_agg(jsonb_build_object('id', pc.id, 'crop_id', pc.crop_id, 'crop_name', c.name, 'grams', pc.grams::float8,
                               -- a mix carries the allergens of everything in it, as well as its own
                               'allergens', (select coalesce(jsonb_agg(distinct a), '[]'::jsonb) from (
                                   select unnest(c.allergens) as a
                                   union select unnest(mc.allergens) from mix_components m join crops mc on mc.id = m.component_crop_id
                                          where m.mix_crop_id = c.id and m.user_id = pc.user_id) al))
                               order by c.name)
                from product_crops pc join crops c on c.id = pc.crop_id
               where pc.product_id = p.id and pc.user_id = p.user_id), '[]'::jsonb) as crops,
    coalesce((select jsonb_agg(jsonb_build_object('id', pk.id, 'item_id', pk.item_id, 'item_name', i.name, 'unit', i.unit,
                                                  'qty', pk.qty::float8, 'unit_cost', u.unit_cost::float8,
                                                  'cost', (pk.qty * u.unit_cost)::float8)
                               order by i.name)
                from product_packaging pk
                join cost_items i on i.id = pk.item_id and i.user_id = pk.user_id
                left join item_unit_costs u on u.item_id = pk.item_id and u.user_id = pk.user_id
               where pk.product_id = p.id and pk.user_id = p.user_id), '[]'::jsonb) as packaging,
    (select pp.unit_price::float8 from product_prices pp
      where pp.product_id = p.id and pp.user_id = p.user_id and pp.customer_id is null
        and pp.valid_from <= current_date and (pp.valid_to is null or pp.valid_to >= current_date)
      order by pp.valid_from desc, pp.id desc limit 1) as default_price,
    coalesce((select jsonb_agg(jsonb_build_object('customer_id', x.customer_id, 'customer_name', x.name, 'unit_price', x.unit_price) order by x.name)
                from (select distinct on (pp.customer_id) pp.customer_id, cu.name, pp.unit_price::float8 as unit_price
                        from product_prices pp join customers cu on cu.id = pp.customer_id and cu.user_id = pp.user_id
                       where pp.product_id = p.id and pp.user_id = p.user_id and pp.customer_id is not null
                         and pp.valid_from <= current_date and (pp.valid_to is null or pp.valid_to >= current_date)
                       order by pp.customer_id, pp.valid_from desc, pp.id desc) x), '[]'::jsonb) as customer_prices
  from products p`

function withTotals(p) {
  const total_g = p.crops.reduce((a, c) => a + c.grams, 0)
  const missing = p.packaging.filter((l) => l.cost == null).length
  return {
    ...p, total_g,
    allergens: [...new Set(p.crops.flatMap((c) => c.allergens))].sort(),
    // null until every packaging line has a purchase price, so a half-priced total never looks real
    packaging_cost: missing ? null : p.packaging.reduce((a, l) => a + l.cost, 0),
    packaging_missing_cost: missing,
  }
}

async function load(db, userId, productId = null) {
  const { rows } = await db.query(`${SELECT} where p.user_id = $1 and ($2::bigint is null or p.id = $2) order by p.name`, [userId, productId])
  return rows.map(withTotals)
}

/** Validates a list of lines; `key` is the id column (crop_id / item_id), `val` the amount column (grams / qty). */
function lines(list, key, val, label, { max }) {
  if (!Array.isArray(list) || list.length > MAX_LINES) throw new HttpError(400, `${label} must be a list of up to ${MAX_LINES} lines.`)
  const seen = new Set()
  return list.map((l, i) => {
    const row = idOf(l?.[key], `${label} line ${i + 1}`)
    if (seen.has(row)) throw new HttpError(400, `${label}: the same item is listed twice (line ${i + 1}). Add its amounts together instead.`)
    seen.add(row)
    const amount = num(l?.[val], `${label} amount in line ${i + 1}`, { min: 0, max, exclusiveMin: true })
    if (amount === null) throw new HttpError(400, `${label} line ${i + 1} needs an amount.`)
    return [row, amount]
  })
}

export async function writeLines(c, userId, productId, b) {
  if ('crops' in b) {
    const rows = lines(b.crops, 'crop_id', 'grams', 'Microgreens', { max: 100000 })
    await c.query('delete from product_crops where user_id = $1 and product_id = $2', [userId, productId])
    for (const [crop, grams] of rows) {
      await c.query('insert into product_crops (user_id, product_id, crop_id, grams) values ($1,$2,$3,$4)', [userId, productId, crop, grams])
    }
  }
  if ('packaging' in b) {
    const rows = lines(b.packaging, 'item_id', 'qty', 'Packaging', { max: 100000 })
    await c.query('delete from product_packaging where user_id = $1 and product_id = $2', [userId, productId])
    for (const [item, qty] of rows) {
      await c.query('insert into product_packaging (user_id, product_id, item_id, qty) values ($1,$2,$3,$4)', [userId, productId, item, qty])
    }
  }
}

// ---- prices ----------------------------------------------------------------------------------------------------------
// Set the CURRENT price for a product (customerId null = the default price list). Price history is kept: a change ends the old
// row yesterday and starts a new one today (a second change on the same day just edits today's row). price null = no price any more.
async function setPrice(c, userId, productId, customerId, price) {
  const today = todayIso()
  const { rows: [cur] } = await c.query(
    `select id, unit_price::float8 as p, valid_from::text as vf from product_prices
      where user_id = $1 and product_id = $2 and customer_id is not distinct from $3::bigint
        and valid_from <= $4::date and (valid_to is null or valid_to >= $4::date)
      order by valid_from desc, id desc limit 1`, [userId, productId, customerId, today])
  if (cur && price === cur.p) return
  if (cur) {
    if (cur.vf === today) {
      if (price == null) await c.query('delete from product_prices where id = $1 and user_id = $2', [cur.id, userId])
      else await c.query('update product_prices set unit_price = $3 where id = $1 and user_id = $2', [cur.id, userId, price])
      return
    }
    await c.query('update product_prices set valid_to = $3::date - 1 where id = $1 and user_id = $2', [cur.id, userId, today])
  }
  if (price != null) {
    await c.query('insert into product_prices (user_id, customer_id, product_id, unit_price, valid_from) values ($1,$2,$3,$4,$5)',
      [userId, customerId, productId, price, today])
  }
}

async function writePrices(c, userId, productId, b) {
  if ('default_price' in b) await setPrice(c, userId, productId, null, num(b.default_price, 'Default price', { max: 100000 }))
  if ('customer_prices' in b) {
    const list = b.customer_prices
    if (!Array.isArray(list) || list.length > 200) throw new HttpError(400, 'customer_prices must be a list of up to 200 customers.')
    const seen = new Set()
    const wanted = list.map((l, i) => {
      const cid = idOf(l?.customer_id, `customer in price ${i + 1}`)
      if (seen.has(cid)) throw new HttpError(400, `Customer prices: a customer is listed twice (line ${i + 1}).`)
      seen.add(cid)
      const price = num(l?.unit_price, `Price in line ${i + 1}`, { max: 100000 })
      if (price === null) throw new HttpError(400, `Customer prices: line ${i + 1} needs a price.`)
      return [cid, price]
    })
    const { rows: had } = await c.query(
      `select distinct customer_id from product_prices where user_id = $1 and product_id = $2 and customer_id is not null
          and valid_from <= current_date and (valid_to is null or valid_to >= current_date)`, [userId, productId])
    for (const h of had) if (!seen.has(h.customer_id)) await setPrice(c, userId, productId, h.customer_id, null)
    for (const [cid, price] of wanted) await setPrice(c, userId, productId, cid, price)
  }
}

router.get('/products', async (req, res) => {
  const oneOff = req.query.one_off === 'true'                    // one-offs belong to a single order, so they are only listed when asked for
  let items = (await load(req.db, req.auth.userId)).filter((p) => p.one_off === oneOff)
  if (req.query.active === 'true') items = items.filter((p) => p.active)
  if (req.query.active === 'false') items = items.filter((p) => !p.active)
  res.json({ ok: true, count: items.length, items })
})

// What one unit of each product costs to make TODAY (its greens + its packaging), for setting prices. `unit_cost` is null with the
// reasons in `missing` when something has no price, recipe or harvest yet. Orders keep the cost they were logged with, not this.
router.get('/products/costs', async (req, res) => {
  const items = await req.db.tx(async (c) => {
    const { rows } = await c.query('select id from products where user_id = $1 and active and not one_off order by id', [req.auth.userId])
    const memo = new Map(), out = []
    for (const p of rows) {
      const { unit_cost, snapshot } = await productUnitCostAsOf(c, req.auth.userId, p.id, todayIso(), memo)
      out.push({ product_id: p.id, unit_cost, missing: [...new Set(snapshot.missing)] })
    }
    return out
  })
  res.json({ ok: true, count: items.length, items })
})

router.get('/products/:id', async (req, res) => {
  const [item] = await load(req.db, req.auth.userId, idOf(req.params.id))
  if (!item) throw new HttpError(404, 'Not found.')
  res.json({ ok: true, item })
})

/** Who a product is made for, or null for anybody. */
async function onlyFor(c, userId, value) {
  const cid = optId(value, 'customer')
  if (cid == null) return null
  const { rows: [r] } = await c.query('select 1 from customers where id = $1 and user_id = $2', [cid, userId])
  if (!r) throw new HttpError(400, 'That customer is not on your list.')
  return cid
}

// Create: { name*, description, notes, active, only_for, shelved, crops: [{ crop_id, grams }], packaging: [{ item_id, qty }],
//           default_price, customer_prices: [{ customer_id, unit_price }] }
router.post('/products', async (req, res) => {
  const b = body(req)
  const name = text(b.name, 'Name', 120)
  if (!name) throw new HttpError(400, 'Name is required.')
  const description = text(b.description, 'Description', 1000), notes = text(b.notes, 'Notes', 2000)
  const active = 'active' in b && b.active !== '' && b.active != null ? bool(b.active, 'Active') : true
  const pid = await req.db.tx(async (c) => {
    const { rows: [p] } = await c.query(
      'insert into products (user_id, name, description, active, notes, only_for, shelved) values ($1,$2,$3,$4,$5,$6,$7) returning id',
      [req.auth.userId, name, description, active, notes, await onlyFor(c, req.auth.userId, b.only_for), b.shelved == null ? null : bool(b.shelved, 'Off the main list')])
    await writeLines(c, req.auth.userId, p.id, b)
    await writePrices(c, req.auth.userId, p.id, b)
    return p.id
  })
  const [item] = await load(req.db, req.auth.userId, pid)
  res.status(201).json({ ok: true, id: pid, item })
})

// Change only what is sent. `crops` / `packaging` / `customer_prices`, when present, REPLACE the whole list. `default_price` null clears it.
router.patch('/products/:id', async (req, res) => {
  const pid = idOf(req.params.id)
  const b = body(req)
  await req.db.tx(async (c) => {
    const { rows: [prev] } = await c.query('select * from products where id = $1 and user_id = $2 for update', [pid, req.auth.userId])
    if (!prev) throw new HttpError(404, 'Not found.')
    const next = {
      name: 'name' in b ? text(b.name, 'Name', 120) : prev.name,
      description: 'description' in b ? text(b.description, 'Description', 1000) : prev.description,
      notes: 'notes' in b ? text(b.notes, 'Notes', 2000) : prev.notes,
      active: 'active' in b ? bool(b.active, 'Active') : prev.active,
      only_for: 'only_for' in b ? await onlyFor(c, req.auth.userId, b.only_for) : prev.only_for,
      shelved: 'shelved' in b ? (b.shelved == null ? null : bool(b.shelved, 'Off the main list')) : prev.shelved,
    }
    if (!next.name) throw new HttpError(400, 'Name is required.')
    if (prev.active && !next.active) {
      const { rows: [r] } = await c.query('select count(*)::int as n from customer_rota where user_id = $1 and product_id = $2 and (valid_to is null or valid_to >= current_date)', [req.auth.userId, pid])
      if (r.n) throw new HttpError(409, `${prev.name} is still on ${r.n} standing order${r.n === 1 ? '' : 's'}. End ${r.n === 1 ? 'it' : 'them'} first (Customers, Standing orders), or it would keep being ordered.`)
    }
    await c.query('update products set name=$3, description=$4, notes=$5, active=$6, only_for=$7, shelved=$8 where id=$1 and user_id=$2',
      [pid, req.auth.userId, next.name, next.description, next.notes, next.active, next.only_for, next.shelved])
    await writeLines(c, req.auth.userId, pid, b)
    await writePrices(c, req.auth.userId, pid, b)
  })
  const [item] = await load(req.db, req.auth.userId, pid)
  res.json({ ok: true, item })
})

router.delete('/products/:id', async (req, res) => {
  const { rowCount } = await req.db.query('delete from products where id = $1 and user_id = $2', [idOf(req.params.id), req.auth.userId])
  if (!rowCount) throw new HttpError(404, 'Not found.')
  res.json({ ok: true })
})

// What would this customer be charged for this product on a date? { price, source: 'customer' | 'default' | null }.
router.get('/products/:id/price', async (req, res) => {
  const pid = idOf(req.params.id)
  const customer = optId(req.query.customer_id, 'customer')
  const on = req.query.date ? date(req.query.date, 'date') : todayIso()
  const { rows: [p] } = await req.db.query('select id from products where id = $1 and user_id = $2', [pid, req.auth.userId])
  if (!p) throw new HttpError(404, 'Not found.')
  const { rows: [r] } = await req.db.query(
    `select unit_price::float8 as price, customer_id from product_prices
      where user_id = $1 and product_id = $2 and (customer_id = $3::bigint or customer_id is null)
        and valid_from <= $4::date and (valid_to is null or valid_to >= $4::date)
      order by (customer_id is not null) desc, valid_from desc, id desc limit 1`, [req.auth.userId, pid, customer, on])
  res.json({ ok: true, product_id: pid, customer_id: customer, date: on, price: r?.price ?? null, source: r ? (r.customer_id ? 'customer' : 'default') : null })
})

// The raw dated price rows, for price history and future price changes. (The product form edits the current prices.)
crud(router, '/product-prices', {
  table: 'product_prices', order: 'product_id, customer_id, valid_from desc', filters: ['product_id', 'customer_id'],
  fields: {
    product_id: f.id('Product').req, customer_id: f.id('Customer'),
    unit_price: f.num('Price', { max: 100000 }).req, valid_from: f.date('Valid from'), valid_to: f.date('Valid to'), notes: f.text('Notes', 1000),
  },
})
