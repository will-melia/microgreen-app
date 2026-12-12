import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, id, optId, text } from './input.js'
import { addDays, todayIso } from './dates.js'
import { breakOn, loadBreaks, reconcileBreaks, settlePast, stopsGrowing, untouched } from './breaks.js'
import { dueDeliveries, keepRotaOrders } from './rota.js'
import { cuttingDays, cutWindow, onTheShelf } from './harvestplan.js'
import { forecast } from './reports.js'
import { upToDate } from './automatic.js'
import { loadSettings } from './settings.js'

// Adding, changing and removing time off, with a preview that is the real thing run and then thrown away, so it cannot say one thing and do another.
export const router = Router()
router.use(scoped)

const LONGEST = 120
// Growing time can be 120 days, with up to another two weeks each for working days and a moved sowing.
const forecastEnd = (b) => addDays(b.last_day, b.unattended ? 148 : 35)

function parse(b) {
  const customer_id = optId(b.customer_id, 'customer')
  const unattended = customer_id == null && b.unattended != null && bool(b.unattended, 'Unattended')
  const v = {
    customer_id, unattended, first_day: date(b.first_day, 'First day'), last_day: date(b.last_day, 'Last day'),
    sowing: unattended || (customer_id == null && b.sowing != null && bool(b.sowing, 'Sowing')),
    harvesting: unattended || (customer_id == null && b.harvesting != null && bool(b.harvesting, 'Harvesting')),
    delivering: customer_id != null || b.delivering == null || bool(b.delivering, 'Deliveries'), note: text(b.note, 'Note', 200),
  }
  if (v.last_day < v.first_day) throw new HttpError(400, 'The last day cannot be before the first.')
  if (addDays(v.first_day, LONGEST) < v.last_day) throw new HttpError(400, `A break can be up to ${LONGEST} days. For longer, pause the customer or end the standing order.`)
  if (v.last_day < todayIso()) throw new HttpError(400, 'Those days have passed.')
  if (!v.sowing && !v.harvesting && !v.delivering) throw new HttpError(400, 'Choose what is affected: sowing, harvesting or deliveries.')
  return v
}

const choicesOf = (v) => {
  if (v == null) return []
  if (typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 500) throw new HttpError(400, 'Invalid choices.')
  return Object.entries(v).map(([k, c]) => {
    if (!['keep', 'review', 'cancel'].includes(c)) throw new HttpError(400, 'Choose keep, review or cancel.')
    return [id(k, 'order'), c]
  })
}

/** Keep it (it is going), look at it later, or cancel it for good. Only for an order that really is inside a break. */
async function choose(c, userId, choices) {
  const breaks = choices.length ? await loadBreaks(c, userId) : []
  for (const [orderId, choice] of choices) {
    const { rows: [o] } = await c.query('select customer_id, delivery_date::text as day, status, break_choice from orders where id = $1 and user_id = $2 for update', [orderId, userId])
    if (!o || !breakOn(breaks, 'delivering', o.day, o.customer_id)) continue
    if (o.status === 'delivered') continue
    if (choice === 'cancel') await c.query("update orders set status = 'cancelled', follows_rota = false, held_status = null, break_choice = 'drop' where id = $1 and user_id = $2", [orderId, userId])
    else if (o.status === 'cancelled') {
      // one set aside or cancelled here, now wanted after all
      await c.query("update orders set status = 'confirmed', break_choice = $3, follows_rota = false where id = $1 and user_id = $2 and (held_status is not null or break_choice = 'drop')", [orderId, userId, choice])
    } else await c.query('update orders set break_choice = $3 where id = $1 and user_id = $2', [orderId, userId, choice])
  }
}

/** Everything a break touches, as things stand. */
async function report(c, userId, b, deliveryBreak = b, after = null) {
  const today = todayIso()
  const from = b.first_day < today ? today : b.first_day
  const only = b.customer_id
  const { rows: orders } = deliveryBreak.delivering ? await c.query(
    `select o.id, o.customer_id, cu.name as customer_name, o.delivery_date::text as date, o.status, o.held_status, o.break_choice, o.invoice_ref, o.source, o.follows_rota,
            o.rota_date::text as rota_date, o.missed_at, o.shop_stock, t.total::float8 as total, t.amount_paid::float8 as paid, ${untouched('o')} as plain
       from orders o join customers cu on cu.id = o.customer_id and cu.user_id = o.user_id join order_totals t on t.order_id = o.id and t.user_id = o.user_id
      where o.user_id = $1 and o.delivery_date between $2::date and $3::date and ($4::bigint is null or o.customer_id = $4)
        and (o.status <> 'cancelled' or o.held_status is not null or o.break_choice = 'drop')
      order by o.delivery_date, cu.name`, [userId, deliveryBreak.first_day, deliveryBreak.last_day, only]) : { rows: [] }
  const out = { dropped: [], decide: [], fixed: [] }
  for (const o of orders) {
    const one = { order_id: o.id, customer_id: o.customer_id, customer_name: o.customer_name, date: o.date, total: o.total }
    if (o.held_status) out.dropped.push(one)
    else if (o.status === 'delivered') out.fixed.push({ ...one, why: 'delivered' })
    else if (o.invoice_ref || o.paid > 0) out.fixed.push({ ...one, why: o.paid > 0 ? 'paid' : 'invoiced' })
    else out.decide.push({ ...one, choice: o.break_choice === 'drop' ? 'cancel' : o.break_choice ?? 'review',
      why: o.shop_stock ? 'shop drop' : o.source !== 'rota' ? 'one-off' : o.date !== o.rota_date ? 'moved by you' : 'changed by you' })
  }
  let trays = [], at_risk = []
  const first_back = addDays(b.last_day, 1)
  if (b.harvesting) {
    const shelf = (await onTheShelf(c, userId)).sowings
      .map((s) => ({ planting_id: s.planting_id, crop_id: s.crop_id, crop_name: s.crop_name, trays: s.left, sown_on: s.sown_on, opens_on: s.opens_on, final_on: s.final_on }))
      .sort((x, y) => x.opens_on.localeCompare(y.opens_on) || x.crop_name.localeCompare(y.crop_name))
    at_risk = shelf.filter((s) => s.sown_on <= today && stopsGrowing(b, s.sown_on, s.opens_on))
    trays = shelf.filter((s) => s.opens_on <= b.last_day && s.final_on >= b.first_day && !at_risk.includes(s))
  }
  if (b.unattended) {
    const cut = cuttingDays(await loadSettings(c, userId))
    const { rows: guide } = await c.query(
      `select g.crop_id, cr.name as crop_name, g.days_to_harvest
         from planting_guide g join crops cr on cr.id = g.crop_id where g.user_id = $1 order by cr.name`, [userId])
    const first_harvest = guide.map(({ crop_id, crop_name, days_to_harvest }) => ({ crop_id, crop_name,
      date: days_to_harvest == null ? null : cutWindow(first_back, addDays(first_back, Math.round(days_to_harvest)), cut).opens_on }))
    const { affectedDeliveries } = after ?? await forecast(c, userId, today, forecastEnd(b), { forBreak: b, includeUncovered: false })
    const { rows: names } = await c.query('select id, name from customers where user_id = $1', [userId])
    const nameOf = new Map(names.map((n) => [n.id, n.name])), deliveries = new Map()
    for (const { customer_id, date, crop_name } of affectedDeliveries) {
      const key = `${customer_id}|${date}`
      if (!deliveries.has(key)) deliveries.set(key, { customer_name: nameOf.get(customer_id), date, crop_names: new Set() })
      deliveries.get(key).crop_names.add(crop_name)
    }
    const cannot_grow = [...deliveries.values()].map((d) => ({ ...d, crop_names: [...d.crop_names].sort() }))
      .sort((x, y) => x.date.localeCompare(y.date) || x.customer_name.localeCompare(y.customer_name))
    Object.assign(out, { at_risk, cannot_grow, first_harvest })
  }
  // the first delivery after it, so it is plain which week things pick up
  let next_delivery = null
  if (deliveryBreak.delivering) {
    const due = await dueDeliveries(c, addDays(deliveryBreak.last_day, 1), addDays(deliveryBreak.last_day, 35), only)
    next_delivery = [...due.values()].map((d) => d.day).sort()[0] ?? null
  }
  return { ...out, trays, first_back, next_delivery, from }
}

/** The forecast asks several things at once; one connection answers them in turn. */
function inTurn(c) {
  let last = Promise.resolve()
  return { query: (...a) => (last = last.catch(() => {}).then(() => c.query(...a))) }
}

/** Save (or change) a break and say what that did. `before` is looked at first, to say what dropped out. */
async function apply(c, userId, v, breakId, choices, extension) {
  await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [userId])
  await keepRotaOrders(c, userId)                       // the next weeks exist as orders, so there is something real to show
  if (breakId != null) {
    const { rowCount } = await c.query('select 1 from breaks where id = $1 and user_id = $2 for update', [breakId, userId])
    if (!rowCount) throw new HttpError(404, 'That break has been removed.')
    await settlePast(c, userId, breakId)
    await c.query('delete from breaks where id = $1 and user_id = $2', [breakId, userId])
    await reconcileBreaks(c, userId)
  }
  if (v.customer_id != null) {
    const { rowCount } = await c.query('select 1 from customers where id = $1 and user_id = $2', [v.customer_id, userId])
    if (!rowCount) throw new HttpError(404, 'Customer not found.')
  }
  const clash = (await loadBreaks(c, userId)).find((x) => x.customer_id === v.customer_id && x.first_day <= (extension ?? v).last_day && x.last_day >= v.first_day)
  if (clash) throw new HttpError(409, `That overlaps a break you already have (${clash.first_day} to ${clash.last_day}). Change that one instead.`)
  const today = todayIso()
  const horizon = forecastEnd(v)
  const sowingBefore = (await forecast(inTurn(c), userId, today, horizon, { includeUncovered: false })).items
  const deliveryBreak = extension ? { ...extension, first_day: v.delivering ? v.first_day : extension.first_day } : v
  const deliveryFrom = deliveryBreak.first_day < today ? today : deliveryBreak.first_day
  const dueBefore = deliveryBreak.delivering ? await dueDeliveries(c, deliveryFrom, deliveryBreak.last_day, v.customer_id) : new Map()
  const insert = async (b) => (await c.query(
    `insert into breaks (user_id, customer_id, first_day, last_day, sowing, harvesting, delivering, unattended, note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [userId, b.customer_id, b.first_day, b.last_day, b.sowing, b.harvesting, b.delivering, b.unattended, b.note])).rows[0].id
  const saved = await insert(v)
  if (breakId != null) await c.query('update breaks set id = $3 where id = $1 and user_id = $2', [saved, userId, breakId])
  if (extension) await insert(extension)
  await reconcileBreaks(c, userId)
  await choose(c, userId, choices)
  const after = await forecast(inTurn(c), userId, today, horizon, { forBreak: v.unattended ? v : null, includeUncovered: false })
  const out = await report(c, userId, v, deliveryBreak, after)
  const { rows: made } = await c.query("select customer_id, rota_date::text as day from orders where user_id = $1 and source = 'rota' and rota_date between $2::date and $3::date", [userId, deliveryFrom, deliveryBreak.last_day])
  const have = new Set(made.map((o) => `${o.customer_id}|${o.day}`))
  const { rows: names } = await c.query('select id, name from customers where user_id = $1', [userId])
  const nameOf = new Map(names.map((n) => [n.id, n.name]))
  out.not_made = [...dueBefore.values()].filter((d) => !have.has(d.key)).map((d) => ({ customer_id: d.customer_id, customer_name: nameOf.get(d.customer_id), date: d.day }))
    .sort((x, y) => x.date.localeCompare(y.date) || x.customer_name.localeCompare(y.customer_name))

  const blocked = new Set(after.cannot_grow.map((i) => `${i.crop_id}|${i.sow_by}`))
  const left = new Map()
  for (const i of after.items) left.set(`${i.crop_id}|${i.sow_by}`, (left.get(`${i.crop_id}|${i.sow_by}`) ?? 0) + (i.trays_to_sow ?? 0))
  out.sowing_dropped = sowingBefore.filter((i) => i.trays_to_sow > 0 && !blocked.has(`${i.crop_id}|${i.sow_by}`)).map((i) => ({ crop_id: i.crop_id, crop_name: i.crop_name, sow_by: i.sow_by, trays: i.trays_to_sow - (left.get(`${i.crop_id}|${i.sow_by}`) ?? 0) }))
    .filter((i) => i.trays > 0)
  out.sowing_during = v.sowing ? after.items.filter((i) => i.trays_to_sow > 0 && i.sow_by >= v.first_day && i.sow_by <= v.last_day).map((i) => ({ crop_id: i.crop_id, crop_name: i.crop_name, sow_by: i.sow_by, trays: i.trays_to_sow })) : []
  return { id: breakId ?? saved, ...out }
}

// Stable across a preview rollback, which may have generated orders using sequence values.
export function holidayOrderImpact(report) {
  const key = (row) => `${row.customer_id}:${row.date}`
  return {
    held: (report.dropped ?? []).map(key).sort(),
    cancelled: (report.decide ?? []).filter((row) => row.choice === 'cancel').map(key).sort(),
    skipped: (report.not_made ?? []).map(key).sort(),
  }
}

class Preview extends Error { constructor(out) { super('preview'); this.out = out } }
const mutate = (req, breakId) => {
  const b = body(req)
  const v = parse(b), choices = choicesOf(b.choices)
  const firstBack = addDays(v.last_day, 1)
  const resume = v.unattended && b.deliveries_start_again ? date(b.deliveries_start_again, 'Deliveries start again') : firstBack
  if (resume < firstBack) throw new HttpError(400, 'Deliveries must start again after the last day off.')
  const extension = resume > firstBack ? parse({ first_day: firstBack, last_day: addDays(resume, -1) }) : null
  return (preview) => req.db.tx(async (c) => {
    const out = await apply(c, req.auth.userId, v, breakId, choices, extension)
    if (preview) throw new Preview(out)               // the transaction is rolled back: nothing was changed
    if (b.expected_order_impact !== undefined && JSON.stringify(holidayOrderImpact(out)) !== b.expected_order_impact) {
      throw new HttpError(409, 'The orders affected by that holiday have changed. Check the new preview before saving.')
    }
    return out
  }).catch((e) => { if (e instanceof Preview) return e.out; throw e })
}

router.get('/breaks', upToDate, async (req, res) => {
  const uid = req.auth.userId, today = todayIso()
  const breaks = (await loadBreaks(req.db, uid)).filter((b) => b.last_day >= addDays(today, -30))
  const items = []
  for (const b of breaks) items.push({ ...b, ...(await report(req.db, uid, b)) })
  res.json({ ok: true, today, items })
})

router.post('/breaks/preview', async (req, res) => {
  const breakId = body(req).id == null ? null : id(body(req).id, 'break')
  res.json({ ok: true, ...(await mutate(req, breakId)(true)) })
})
router.post('/breaks', async (req, res) => { res.status(201).json({ ok: true, ...(await mutate(req, null)(false)) }) })
router.put('/breaks/:id', async (req, res) => { res.json({ ok: true, ...(await mutate(req, id(req.params.id, 'break'))(false)) }) })

router.delete('/breaks/:id', async (req, res) => {
  const bid = id(req.params.id, 'break'), uid = req.auth.userId
  const restored = await req.db.tx(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [uid])
    const { rowCount } = await c.query('select 1 from breaks where id = $1 and user_id = $2 for update', [bid, uid])
    if (!rowCount) throw new HttpError(404, 'That break has been removed.')
    await settlePast(c, uid, bid)
    const held = async () => (await c.query('select count(*)::int as n from orders where user_id = $1 and held_status is not null', [uid])).rows[0].n
    const before = await held()
    await c.query('delete from breaks where id = $1 and user_id = $2', [bid, uid])
    await reconcileBreaks(c, uid)
    const n = before - await held()
    await keepRotaOrders(c, uid)
    return n
  })
  res.json({ ok: true, restored })
})

// What you decide about orders inside a break: { choices: { <order id>: 'keep' | 'review' | 'cancel' } }
router.post('/breaks/choices', async (req, res) => {
  const choices = choicesOf(body(req).choices)
  await req.db.tx((c) => choose(c, req.auth.userId, choices))
  res.json({ ok: true })
})
