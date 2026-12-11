// Confirmed delivery facts, applied from a data file (scripts/apply_delivery_notes.js): the real day of an imported sale, what was in it, a dated
// order, a delivery moved for once, a route paused over a holiday. Nothing about any farm lives here; every name, day and quantity comes from the file.
//
// Safe to run again. Each step looks at what is there first, and answers one of
//   changed  done now          already  was done before          kept  somebody has changed it in the app since, so theirs stays          problem  could not be matched
// Money, invoices and accounting dates are never touched.
import { addDays, dueDeliveries, makeRotaOrder, todayIso } from './rota.js'
import { logLineCost } from './snapshots.js'

const UNIT = 'each'
const OPEN = `o.status in ('draft','confirmed') and o.invoice_ref is null and not exists (select 1 from order_payments p where p.order_id = o.id and p.user_id = o.user_id)`

class Skip extends Error {}

async function one(c, table, userId, name) {
  const { rows } = await c.query(`select id, name from ${table} where user_id = $1 and lower(name) = lower($2)${table === 'products' ? ' and not one_off' : ''}`, [userId, name])
  if (rows.length !== 1) throw new Skip(rows.length ? `more than one ${table.slice(0, -1)} is called "${name}"` : `there is no ${table.slice(0, -1)} called "${name}"`)
  return rows[0]
}

const words = (items) => items.map((i) => `${i.qty} × ${i.product}`).join(', ')

async function addItems(c, userId, orderId, customerId, items, day, { price, delivered = false } = {}) {
  let priced = true
  for (const i of items) {
    const p = await one(c, 'products', userId, i.product)
    let each = price ?? i.price
    if (each == null) {
      const { rows: [r] } = await c.query('select price_for_product($1, $2, $3)::float8 as p', [customerId, p.id, day])
      each = r.p
    }
    if (each == null) priced = false
    const { rows: [l] } = await c.query(
      'insert into order_lines (user_id, order_id, product_id, qty_ordered, qty_delivered, unit, unit_price) values ($1,$2,$3,$4,$5,$6,$7) returning id',
      [userId, orderId, p.id, i.qty, delivered ? i.qty : null, UNIT, each ?? 0])
    await logLineCost(c, userId, l.id)
  }
  return priced
}

/** Remember where each imported sale came from, and that its day is the day it was booked, not a day anybody saw it delivered. */
async function adoptImports(c, userId, { match, prefix, booked_only: bookedOnly }) {
  const { rows } = await c.query(
    `update orders set import_ref = $2 || substring(notes from $3), booked_on = delivery_date, date_verified = false
      where user_id = $1 and import_ref is null and notes ~ $3 and strpos(notes, $4) > 0 returning id`, [userId, prefix, match, bookedOnly])
  return rows.length ? [{ result: 'changed', text: `${rows.length} imported sales marked "date from the accounts, delivery day not checked"` }] : [{ result: 'already', text: 'imported sales are already marked' }]
}

/** The real delivery day and contents of an imported sale. */
async function delivery(c, userId, n) {
  const who = await one(c, 'customers', userId, n.customer)
  const { rows: [o] } = await c.query(
    'select id, customer_id, delivery_date::text as day, booked_on::text as booked_on, date_verified, is_estimate from orders where user_id = $1 and import_ref = $2 for update', [userId, n.ref])
  if (!o) throw new Skip(`no imported sale ${n.ref} (${n.customer})`)
  if (o.customer_id !== who.id) throw new Skip(`imported sale ${n.ref} is not ${n.customer}'s`)
  const did = [], kept = []
  const { rows: lines } = await c.query(
    `select p.name, l.qty_ordered as qty from order_lines l left join products p on p.id = l.product_id and p.user_id = l.user_id
      where l.user_id = $1 and l.order_id = $2 and l.unit <> 'receipt'`, [userId, o.id])
  if (!lines.length && n.items?.length) {
    await addItems(c, userId, o.id, who.id, n.items, n.date, { price: 0, delivered: !n.estimate })      // the money stays on the imported total
    did.push(`items ${words(n.items)}`)
    if (n.estimate) await c.query('update orders set is_estimate = true where id = $1 and user_id = $2', [o.id, userId])
  } else if (n.items?.length) {
    const same = lines.length === n.items.length && n.items.every((i) => lines.some((l) => l.name?.toLowerCase() === i.product.toLowerCase() && l.qty === i.qty))
    if (!same) kept.push('it already lists different items')
  }
  if (o.day !== n.date) {
    if (o.day === o.booked_on && !o.date_verified) {
      await c.query('update orders set delivery_date = $3, order_date = least(order_date, $3::date) where id = $1 and user_id = $2', [o.id, userId, n.date])
      await c.query('update orders set moved_from = null where id = $1 and user_id = $2', [o.id, userId])      // a correction of the record, not a change of plan
      did.push(`delivered ${n.date}, still booked ${o.booked_on}`)
    } else kept.push(`its delivery day was set to ${o.day} in the app`)
  } else if (!o.date_verified && !n.estimate && !o.is_estimate) {
    await c.query('update orders set date_verified = true where id = $1 and user_id = $2', [o.id, userId])
    did.push(`delivery on ${n.date} confirmed`)
  }
  const label = `${n.customer} ${n.date}${n.estimate ? ' (estimate)' : ''}`
  const out = []
  if (did.length) out.push({ result: 'changed', text: `${label}: ${did.join('; ')}` })
  if (kept.length) out.push({ result: 'kept', text: `${label}: ${kept.join('; ')}` })
  return out.length ? out : [{ result: 'already', text: label }]
}

/** One dated order, for a delivery no standing order covers. */
async function order(c, userId, n) {
  const label = `${n.customer} ${n.date}: ${words(n.items)}${n.estimate ? ' (estimate)' : ''}`
  const { rows: [seen] } = await c.query('select id from orders where user_id = $1 and import_ref = $2', [userId, n.ref])
  if (seen) return [{ result: 'already', text: label }]
  const who = await one(c, 'customers', userId, n.customer)
  const { rows: [there] } = await c.query("select id from orders where user_id = $1 and customer_id = $2 and delivery_date = $3 and status <> 'cancelled'", [userId, who.id, n.date])
  if (there) return [{ result: 'kept', text: `${label}: they already have an order that day, so no second one was made` }]
  for (const i of n.items) {
    if (!i.create) continue
    await c.query('insert into products (user_id, name, only_for) values ($1,$2,$3) on conflict (user_id, name) where not one_off do nothing', [userId, i.product, who.id])
  }
  const today = todayIso()
  const { rows: [o] } = await c.query(
    `insert into orders (user_id, customer_id, order_date, delivery_date, source, status, is_estimate, auto_deliver, import_ref, notes)
     values ($1,$2,$3,$4,'ad_hoc','draft',$5,$6,$7,$8) returning id`,
    [userId, who.id, n.date < today ? n.date : today, n.date, !!n.estimate, !n.estimate && n.auto_deliver !== false, n.ref, n.note ?? null])
  const priced = await addItems(c, userId, o.id, who.id, n.items, n.date)
  if (!n.estimate && priced) await c.query("update orders set status = 'confirmed' where id = $1 and user_id = $2", [o.id, userId])
  return [{ result: 'changed', text: `${label}${priced ? '' : ': no price is set for it, so none was filled in'}` }]
}

/** One standing delivery on another day (or the same day with its quantity not yet confirmed). The standing order is left as it is. */
async function move(c, userId, n) {
  const who = await one(c, 'customers', userId, n.customer)
  const label = `${n.customer} ${n.from === n.to ? n.to : `${n.from} → ${n.to}`}${n.estimate ? ' (estimate)' : ''}`
  const find = async () => (await c.query(
    `select o.id, o.status, o.delivery_date::text as day, o.follows_rota, o.is_estimate, (${OPEN}) as open
       from orders o where o.user_id = $1 and o.customer_id = $2 and o.source = 'rota' and o.rota_date = $3 for update of o`, [userId, who.id, n.from])).rows[0]
  let o = await find()
  if (!o) {
    const due = (await dueDeliveries(c, n.from, n.from, who.id)).get(`${who.id}|${n.from}`)
    if (!due) throw new Skip(`${n.customer} has no standing delivery on ${n.from}`)
    await makeRotaOrder(c, userId, due)
    o = await find()
  }
  if (o.day === n.to && (n.from !== n.to || o.follows_rota === false)) return [{ result: 'already', text: label }]
  if (!o.open || o.follows_rota === false) return [{ result: 'kept', text: `${label}: it has been changed in the app (${o.status}, ${o.day})` }]
  await c.query('update orders set delivery_date = $3, follows_rota = false where id = $1 and user_id = $2', [o.id, userId, n.to])
  if (n.estimate) await c.query("update orders set status = 'draft', is_estimate = true, auto_deliver = false where id = $1 and user_id = $2", [o.id, userId])
  return [{ result: 'changed', text: label }]
}

/** No standing deliveries on these days. Orders somebody changed, and one-off orders, stay. */
async function pause(c, userId, n) {
  const ids = async (names = []) => { const out = []; for (const x of names) out.push((await one(c, 'customers', userId, x)).id); return out }
  const only = n.only ? await ids(n.only) : null, except = await ids(n.except)
  const wanted = (id) => (only ? only.includes(id) : true) && !except.includes(id)
  const out = []
  for (let day = n.from; day <= (n.to ?? n.from); day = addDays(day, 1)) {
    const { rows } = await c.query(
      `select o.id, o.customer_id, k.name, o.follows_rota, (${OPEN}) as open from orders o join customers k on k.id = o.customer_id and k.user_id = o.user_id
        where o.user_id = $1 and o.source = 'rota' and o.rota_date = $2 and o.delivery_date = $2 and o.status <> 'cancelled' order by k.name for update of o`, [userId, day])
    for (const o of rows.filter((r) => wanted(r.customer_id))) {
      if (!o.open || o.follows_rota === false) { out.push({ result: 'kept', text: `${o.name} ${day}: changed in the app, so still on` }); continue }
      await c.query("update orders set status = 'cancelled', follows_rota = false, notes = coalesce(notes, $3) where id = $1 and user_id = $2", [o.id, userId, n.note ?? null])
      out.push({ result: 'changed', text: `${o.name} ${day}: standing delivery paused` })
    }
    const due = await dueDeliveries(c, day, day)
    for (const d of due.values()) {
      if (!wanted(d.customer_id)) continue
      const { rows: [has] } = await c.query("select 1 from orders where user_id = $1 and customer_id = $2 and source = 'rota' and rota_date = $3", [userId, d.customer_id, day])
      if (has) continue
      await c.query('insert into rota_skips (user_id, customer_id, rota_date) values ($1,$2,$3) on conflict do nothing', [userId, d.customer_id, day])
      out.push({ result: 'changed', text: `customer ${d.customer_id} ${day}: standing delivery will not be made` })
    }
  }
  return out.length ? out : [{ result: 'already', text: `no standing deliveries to pause ${n.from}${n.to ? ` to ${n.to}` : ''}` }]
}

/** Keep a product to one customer, or take an unused one off the main list. */
async function product(c, userId, n) {
  const p = await one(c, 'products', userId, n.name)
  const { rows: [now] } = await c.query('select only_for, shelved from products where id = $1 and user_id = $2 for update', [p.id, userId])
  if (n.only_for) {
    const who = await one(c, 'customers', userId, n.only_for)
    if (now.only_for === who.id) return [{ result: 'already', text: `${p.name}: only for ${who.name}` }]
    if (now.only_for != null || now.shelved != null) return [{ result: 'kept', text: `${p.name}: already set up in the app` }]
    await c.query('update products set only_for = $3 where id = $1 and user_id = $2', [p.id, userId, who.id])
    return [{ result: 'changed', text: `${p.name}: only for ${who.name}` }]
  }
  if (now.shelved != null) return [{ result: now.shelved ? 'already' : 'kept', text: `${p.name}: ${now.shelved ? 'off the main list' : 'kept on the main list in the app'}` }]
  const since = addDays(todayIso(), -(n.unused_days ?? 90))
  const { rows: [use] } = await c.query(
    `select (select count(*) from customer_rota where user_id = $1 and product_id = $2 and (valid_to is null or valid_to >= $3::date))::int as standing,
            (select count(*) from order_lines l join orders o on o.id = l.order_id and o.user_id = l.user_id
              where l.user_id = $1 and l.product_id = $2 and o.status <> 'cancelled' and o.delivery_date >= $4::date)::int as lately`, [userId, p.id, todayIso(), since])
  if (use.standing || use.lately) return [{ result: 'kept', text: `${p.name}: still in use (${use.standing} standing, ${use.lately} recent or coming), so left on the list` }]
  await c.query('update products set shelved = true where id = $1 and user_id = $2', [p.id, userId])
  return [{ result: 'changed', text: `${p.name}: off the main list` }]
}

/** Ask somebody to look at a loss that the farm's other records do not agree with. The loss itself stays as recorded. */
async function checkLoss(c, userId, n) {
  const { rows } = await c.query(
    `select d.id, d.check_note, d.checked_on, d.trays from discards d join plantings p on p.id = d.planting_id and p.user_id = d.user_id
      where d.user_id = $1 and (p.notes = $2 or p.notes like $2 || ' |%')`, [userId, n.sowing])
  if (!rows.length) throw new Skip(`no loss is recorded for sowing "${n.sowing}"`)
  const fresh = rows.filter((r) => r.check_note == null && r.checked_on == null)
  for (const r of fresh) await c.query('update discards set check_note = $3 where id = $1 and user_id = $2', [r.id, userId, n.note])
  return [{ result: fresh.length ? 'changed' : 'already', text: `${n.sowing}: loss of ${rows.reduce((a, r) => a + r.trays, 0)} trays flagged to check` }]
}

const STEPS = { adopt_imports: adoptImports, delivery, order, move, pause, product, check_loss: checkLoss }

/** Apply a list of notes ({ do, ... }) for one user, inside the caller's transaction. A step that cannot be matched changes nothing and is reported. */
export async function applyDeliveryNotes(c, userId, notes) {
  const out = []
  for (const n of notes) {
    const step = STEPS[n.do]
    if (!step) { out.push({ result: 'problem', text: `unknown step "${n.do}"` }); continue }
    await c.query('savepoint note')
    try {
      out.push(...await step(c, userId, n))
      await c.query('release savepoint note')
    } catch (e) {
      await c.query('rollback to savepoint note')
      if (!(e instanceof Skip)) throw e
      out.push({ result: 'problem', text: e.message })
    }
  }
  return out
}
