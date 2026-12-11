import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, id, int, num } from './input.js'
import { todayIso } from './dates.js'
import { upToDate } from './automatic.js'
import { logLineCost } from './snapshots.js'
import { keyOf, once } from './once.js'

// A visit to a sale-or-return shop, in one save: what was left last time, what sold, what came back, and what is being left today.
//   - what is left with a shop is a "drop": an order that is planned and packed like any other but never owed (orders.shop_stock)
//   - the count is "sold" per line; "collected" is always left minus sold, as on the shop's sheet. Not counted yet = blank, never zero
//   - what sold is billed on its own delivered order (orders.shop_bill_for), which is money only: nothing to grow, pack or deliver
// Counting the same drop again corrects the counts and that one bill. Imported stock records keep their own figures; only the count is added.
export const router = Router()
router.use(scoped)

const pence = (n) => Math.round(n * 100) / 100
const IMPORTED = `(not o.shop_stock and o.status = 'draft' and not o.is_estimate and o.source = 'ad_hoc' and o.delivery_date < $3::date
  and not exists (select 1 from order_lines x where x.order_id = o.id and x.user_id = o.user_id and x.unit_price > 0))`

async function shopOf(db, userId, customerId) {
  const { rows: [c] } = await db.query('select id, name, terms from customers where id = $1 and user_id = $2', [customerId, userId])
  if (!c) throw new HttpError(404, 'Customer not found.')
  return c
}

/** The price this shop is charged for a product: their own, else your usual one. `own` = a price kept for them. */
async function shopPrice(db, userId, customerId, productId, day) {
  if (productId == null) return { price: null, own: false }
  const { rows: [r] } = await db.query(
    // a day before the price was first typed in uses the price as it is now
    `select coalesce(price_for_product($1, $2, $3), price_for_product($1, $2, $5))::float8 as price,
            exists (select 1 from product_prices where user_id = $4 and product_id = $2 and customer_id = $1) as own`, [customerId, productId, day, userId, todayIso()])
  return r
}

const billOf = async (db, userId, dropId) => (await db.query(
  `select o.id, o.invoice_ref, o.delivery_date::text as date, t.total::float8 as total, t.amount_paid::float8 as paid
     from orders o join order_totals t on t.order_id = o.id and t.user_id = o.user_id
    where o.user_id = $1 and o.shop_bill_for = $2 and o.status <> 'cancelled' order by o.id limit 1`, [userId, dropId])).rows[0] ?? null

// The shop's last drops, newest first, with their counts, and what each size is charged at.
router.get('/shops/:id', upToDate, async (req, res) => {
  const uid = req.auth.userId, cid = id(req.params.id, 'customer'), today = todayIso()
  const shop = await shopOf(req.db, uid, cid)
  const { rows: orders } = await req.db.query(
    `select o.id, o.delivery_date::text as date, o.shop_stock, o.shop_left, o.notes, o.status
       from orders o where o.user_id = $1 and o.customer_id = $2 and o.status <> 'cancelled' and (o.shop_stock or ${IMPORTED})
      order by o.delivery_date desc, o.id desc limit 30`, [uid, cid, today])
  const { rows: lines } = await req.db.query(
    `select l.order_id, l.id, l.product_id, coalesce(p.name, c.name) as name, l.unit, l.qty_ordered, l.qty_delivered, l.shop_sold, l.unit_price::float8 as unit_price, l.notes
       from order_lines l left join products p on p.id = l.product_id and p.user_id = l.user_id left join crops c on c.id = l.crop_id
      where l.user_id = $1 and l.order_id = any($2::bigint[]) and l.unit <> 'receipt' order by coalesce(p.name, c.name), l.id`, [uid, orders.map((o) => o.id)])
  const prices = new Map()
  const priceOf = async (productId) => {
    if (!prices.has(productId)) prices.set(productId, await shopPrice(req.db, uid, cid, productId, today))
    return prices.get(productId)
  }
  const drops = []
  for (const o of orders) {
    const mine = []
    for (const l of lines.filter((x) => x.order_id === o.id)) {
      const left = l.qty_delivered ?? l.qty_ordered, p = await priceOf(l.product_id)
      mine.push({ id: l.id, product_id: l.product_id, name: l.name, left, sold: l.shop_sold, collected: l.shop_sold == null ? null : left - l.shop_sold,
        price: l.unit_price > 0 ? l.unit_price : p.price, own_price: l.unit_price > 0 || p.own, note: l.notes })
    }
    if (!mine.length) continue
    const bill = await billOf(req.db, uid, o.id)
    if (bill) {                                       // a correction keeps the prices already billed
      const { rows: billed } = await req.db.query('select product_id, unit_price::float8 as price from order_lines where order_id = $1 and user_id = $2', [bill.id, uid])
      for (const l of mine) { const b = billed.find((x) => x.product_id === l.product_id); if (b) Object.assign(l, { price: b.price, own_price: true }) }
    }
    const imported = !o.shop_stock || /^Historic shop stock record/.test(o.notes ?? '')
    drops.push({ id: o.id, date: o.date, imported, planned: o.shop_stock && !o.shop_left, notes: o.notes, lines: mine,
      open: mine.filter((l) => l.sold == null).length, bill })
  }
  res.json({ ok: true, shop, drops })
})

function countsOf(v) {
  if (v == null) return []
  if (!Array.isArray(v) || v.length > 100) throw new HttpError(400, 'The counts must be a list.')
  const n = (x, label) => (x == null || x === '' ? null : int(x, label, { min: 0, max: 100000 }))
  return v.map((l) => ({ id: id(l?.line_id, 'line'), left: n(l.left, 'Left last time'), sold: n(l.sold, 'Sold'), collected: n(l.collected, 'Collected'), price: num(l.price, 'Price', { max: 100000 }) }))
}

function freshOf(v, day) {
  if (v == null || !Array.isArray(v.lines) || !v.lines.length) return null
  if (v.lines.length > 100) throw new HttpError(400, 'Too many lines.')
  const on = v.date == null || v.date === '' ? day : date(v.date, 'Drop date')
  const left = v.left == null ? on <= todayIso() : bool(v.left, 'Left')
  if (left && on > todayIso()) throw new HttpError(400, 'A drop cannot be left on a day still to come.')
  return { on, left, lines: v.lines.map((l) => ({ product_id: id(l?.product_id, 'product'), qty: int(l.qty, 'Quantity', { min: 1, max: 100000 }), price: num(l.price, 'Price', { max: 100000 }) })) }
}

/** Write the counts on one drop and bring its bill into line. */
async function countDrop(c, uid, cid, dropId, day, counts, bill, changeInvoiced) {
  const { rows: [o] } = await c.query(
    `select o.id, o.delivery_date::text as date, o.shop_stock, o.shop_left, o.status, (o.shop_stock or ${IMPORTED}) as countable, o.notes
       from orders o where o.id = $4 and o.user_id = $1 and o.customer_id = $2 for update of o`, [uid, cid, todayIso(), dropId])
  if (!o || !o.countable || o.status === 'cancelled') throw new HttpError(404, 'That drop is not there any more. Choose it again.')
  if (o.date > day) throw new HttpError(400, 'That drop is after the day of this visit.')
  const imported = !o.shop_stock || /^Historic shop stock record/.test(o.notes ?? '')
  const { rows: lines } = await c.query(
    `select l.id, l.product_id, l.crop_id, l.unit, l.qty_ordered, l.qty_delivered, l.shop_sold, l.unit_price::float8 as unit_price, coalesce(p.name, cr.name) as name
       from order_lines l left join products p on p.id = l.product_id and p.user_id = l.user_id left join crops cr on cr.id = l.crop_id
      where l.order_id = $1 and l.user_id = $2 order by l.id for update of l`, [dropId, uid])
  const byId = new Map(lines.map((l) => [l.id, l]))
  for (const n of counts) {
    const l = byId.get(n.id)
    if (!l) throw new HttpError(404, 'One of the lines is not on that drop. Choose it again.')
    let left = l.qty_delivered ?? l.qty_ordered
    if (n.left != null && n.left !== left) {
      if (imported) throw new HttpError(409, `${l.name}: an imported record's own figures are not changed. Count against the ${left} it says were left.`)
      if (n.left < 1) throw new HttpError(400, `${l.name}: to say none was left, take that line off the drop.`)
      left = n.left
      await c.query('update order_lines set qty_ordered = $3, qty_delivered = $3 where id = $1 and user_id = $2', [l.id, uid, left])
    }
    if (n.sold != null && n.collected != null && n.sold + n.collected !== left) throw new HttpError(400, `${l.name}: ${n.sold} sold and ${n.collected} collected do not make the ${left} that were left.`)
    const sold = n.sold ?? (n.collected == null ? null : left - n.collected)
    if (sold != null && (sold > left || sold < 0)) throw new HttpError(400, `${l.name}: only ${left} were left there.`)
    Object.assign(l, { shop_sold: sold, qty_delivered: left, price: n.price })
    await c.query('update order_lines set shop_sold = $3, qty_delivered = coalesce(qty_delivered, $4) where id = $1 and user_id = $2', [l.id, uid, sold, left])
  }
  await c.query('update orders set shop_stock = true, shop_left = true where id = $1 and user_id = $2', [dropId, uid])

  const had = await billOf(c, uid, dropId)
  if (!had && !bill) return { drop_id: dropId, bill: null, open: lines.filter((l) => l.shop_sold == null).length }
  const owed = []
  for (const l of lines) {
    if (!(l.shop_sold > 0)) continue
    const before = had ? (await c.query('select unit_price::float8 as p from order_lines where order_id = $1 and user_id = $2 and product_id is not distinct from $3 and crop_id is not distinct from $4 limit 1', [had.id, uid, l.product_id, l.crop_id])).rows[0]?.p : null
    const price = l.price ?? before ?? (l.unit_price > 0 ? l.unit_price : (await shopPrice(c, uid, cid, l.product_id, o.date)).price)
    if (price == null) throw new HttpError(400, `${l.name}: type the price the shop pays for it.`)
    owed.push({ ...l, price })
  }
  const total = pence(owed.reduce((a, l) => a + l.shop_sold * l.price, 0))
  const shape = (rows) => rows.map((r) => `${r.product_id}|${r.crop_id}|${r.qty}|${pence(r.price)}`).sort().join()
  const now = had ? (await c.query('select product_id, crop_id, qty_ordered as qty, unit_price::float8 as price from order_lines where order_id = $1 and user_id = $2', [had.id, uid])).rows : []
  const same = had && shape(now) === shape(owed.map((l) => ({ ...l, qty: l.shop_sold })))
  let billId = had?.id ?? null
  if (!same) {
    if (had && had.paid > total + 0.004) throw new HttpError(409, `${had.paid.toFixed(2)} has been paid on this visit's bill, more than the new ${total.toFixed(2)}. Remove or change the payment first.`)
    if (had?.invoice_ref && !changeInvoiced) throw new HttpError(409, `Invoice ${had.invoice_ref} was made for this visit at ${had.total.toFixed(2)}; it would become ${total.toFixed(2)}. Tick "change the invoiced bill" to go ahead.`)
    if (had && !owed.length) {
      if (had.invoice_ref || had.paid > 0) throw new HttpError(409, 'This visit is already invoiced or paid, so its bill cannot be taken away. Change it from the order.')
      await c.query('delete from orders where id = $1 and user_id = $2', [had.id, uid])
      billId = null
    } else if (owed.length) {
      if (!had) {
        ({ rows: [{ id: billId }] } = await c.query(
          `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, shop_bill_for, auto_deliver, notes)
           values ($1,$2,$3,$3,'ad_hoc','delivered',$4,false,$5) returning id`, [uid, cid, day, dropId, `Sold from the stock left ${o.date}`]))
      } else await c.query('delete from order_lines where order_id = $1 and user_id = $2', [billId, uid])
      for (const l of owed) {
        const { rows: [n] } = await c.query(
          'insert into order_lines (user_id, order_id, product_id, crop_id, qty_ordered, qty_delivered, unit, unit_price) values ($1,$2,$3,$4,$5,$5,$6,$7) returning id',
          [uid, billId, l.product_id, l.crop_id, l.shop_sold, l.unit, l.price])
        await logLineCost(c, uid, n.id)
      }
    }
  }
  return { drop_id: dropId, bill: billId ? { id: billId, total } : null, open: lines.filter((l) => l.shop_sold == null).length }
}

// { key, date?, drop_id?, counts?: [{ line_id, sold?, collected?, left?, price? }], bill?: bool, change_invoiced?: bool,
//   fresh?: { date?, left?: bool, lines: [{ product_id, qty, price? }] } }
router.post('/shops/:id/visit', async (req, res) => {
  const uid = req.auth.userId, cid = id(req.params.id, 'customer')
  const b = body(req)
  const day = b.date == null || b.date === '' ? todayIso() : date(b.date, 'Visit date')
  if (day > todayIso()) throw new HttpError(400, 'A visit is written down once it has happened.')
  const dropId = b.drop_id == null ? null : id(b.drop_id, 'drop')
  const counts = countsOf(b.counts)
  const bill = b.bill == null ? true : bool(b.bill, 'Bill what sold')
  const changeInvoiced = b.change_invoiced == null ? false : bool(b.change_invoiced, 'Change the invoiced bill')
  const fresh = freshOf(b.fresh, day)
  if (dropId == null && !fresh) throw new HttpError(400, 'Count a drop, leave a fresh one, or both.')
  const key = keyOf(b.key)
  const out = await req.db.tx((c) => once(c, uid, key, 'visit', async () => {
    await shopOf(c, uid, cid)
    await c.query("select pg_advisory_xact_lock(hashtext('shop:' || $1 || ':' || $2))", [uid, cid])
    const counted = dropId == null ? { drop_id: null, bill: null, open: 0 } : await countDrop(c, uid, cid, dropId, day, counts, bill, changeInvoiced)
    let freshId = null
    if (fresh) {
      const { rows: twins } = await c.query(
        `select o.id, string_agg(l.product_id || 'x' || l.qty_ordered, ',' order by l.product_id) as what
           from orders o join order_lines l on l.order_id = o.id and l.user_id = o.user_id
          where o.user_id = $1 and o.customer_id = $2 and o.shop_stock and o.status <> 'cancelled' and o.delivery_date = $3 group by o.id`, [uid, cid, fresh.on])
      const what = [...fresh.lines].sort((x, y) => x.product_id - y.product_id).map((l) => `${l.product_id}x${l.qty}`).join(',')
      if (twins.some((t) => t.what === what)) throw new HttpError(409, 'A drop of exactly these is already written down for that day. Change that one instead of adding it twice.')
      const { rows: [o] } = await c.query(
        `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, shop_stock, shop_left, auto_deliver)
         values ($1,$2,$3,$4,'ad_hoc','draft',true,$5,false) returning id`, [uid, cid, day < fresh.on ? day : fresh.on, fresh.on, fresh.left])
      freshId = o.id
      for (const l of fresh.lines) {
        const { rowCount } = await c.query('select 1 from products where id = $1 and user_id = $2', [l.product_id, uid])
        if (!rowCount) throw new HttpError(400, 'Unknown product.')
        const price = l.price ?? (await shopPrice(c, uid, cid, l.product_id, fresh.on)).price ?? 0
        const { rows: [n] } = await c.query(
          "insert into order_lines (user_id, order_id, product_id, qty_ordered, qty_delivered, unit, unit_price) values ($1,$2,$3,$4,$5,'each',$6) returning id",
          [uid, o.id, l.product_id, l.qty, fresh.left ? l.qty : null, price])
        await logLineCost(c, uid, n.id)
      }
    }
    return { ...counted, fresh_id: freshId }
  }))
  res.status(out.repeated ? 200 : 201).json({ ok: true, ...out })
})

// A planned drop has been left with the shop (or, to take that back, has not). It stays unbilled until it is counted.
router.post('/orders/:id/left', async (req, res) => {
  const uid = req.auth.userId, oid = id(req.params.id, 'order')
  const left = body(req).left == null ? true : bool(body(req).left, 'Left')
  await req.db.tx((c) => leaveDrop(c, uid, oid, left))
  res.json({ ok: true })
})

export async function leaveDrop(c, uid, oid, left) {
  const { rows: [o] } = await c.query('select shop_stock, status from orders where id = $1 and user_id = $2 for update', [oid, uid])
  if (!o) throw new HttpError(404, 'Order not found.')
  if (!o.shop_stock || o.status !== 'draft') throw new HttpError(409, 'That is not stock waiting to be left with a shop.')
  if (!left) {
    const { rowCount } = await c.query('select 1 from order_lines where order_id = $1 and user_id = $2 and shop_sold is not null', [oid, uid])
    if (rowCount) throw new HttpError(409, 'It has been counted since.')
  }
  await c.query('update orders set shop_stock = true, shop_left = $3 where id = $1 and user_id = $2', [oid, uid, left])
  await c.query(`update order_lines set qty_delivered = case when $3 then coalesce(qty_delivered, qty_ordered) end where order_id = $1 and user_id = $2`, [oid, uid, left])
}
