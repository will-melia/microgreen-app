// Time off: a farm closure (customer_id null) or one customer away, first and last day included. The rules, in one place:
//   - a standing delivery nobody has touched simply drops out for those days (rota_due leaves it out, so ones made later stay out too);
//     orders already made are set aside, and come back by themselves when the break is removed or shortened
//   - customer pauses also hold open moved, edited and one-off orders. Farm closures leave these for review.
//   - delivered, invoiced and paid orders are left exactly as they are
//   - the weekly or fortnightly cycle runs on underneath, so deliveries resume in the right week
import { todayIso } from './dates.js'

export async function loadBreaks(db, userId) {
  const { rows } = await db.query(
    `select b.id, b.customer_id, c.name as customer_name, b.first_day::text as first_day, b.last_day::text as last_day, b.sowing, b.harvesting, b.delivering, b.unattended, b.note
       from breaks b left join customers c on c.id = b.customer_id and c.user_id = b.user_id
      where b.user_id = $1 order by b.first_day, b.id`, [userId])
  return rows
}

/** The break that covers a day for `what` ('sowing', 'harvesting' or 'delivering'); a customer's own break counts only for deliveries. */
export const breakOn = (breaks, what, day, customerId = null) =>
  breaks.find((b) => b[what] && day >= b.first_day && day <= b.last_day && (b.customer_id == null || b.customer_id === customerId))

export const stopsGrowing = (b, sow, cut) =>
  b.unattended && b.customer_id == null && sow <= b.last_day && cut >= b.first_day

/** SQL: is the order `o` on a day when its customer is not being delivered to? */
export const inBreak = (o, day = `${o}.delivery_date`) => `exists (select 1 from breaks b where b.user_id = ${o}.user_id and b.delivering
  and (b.customer_id is null or b.customer_id = ${o}.customer_id) and ${day} between b.first_day and b.last_day)`

/** Preserve explicit decisions, shop drops, cut greens and financial records. */
const canHold = (o) => `(not ${o}.shop_stock and ${o}.cut_crops is null
  and ${o}.invoice_ref is null and ${o}.break_choice is null
  and not exists (select 1 from order_payments p where p.order_id = ${o}.id and p.user_id = ${o}.user_id))`

/** Bring coming orders into line with the breaks there are now. Safe to run any time; with nothing to do it changes nothing. */
export async function reconcileBreaks(c, userId) {
  const today = todayIso()
  await c.query(
    `update orders o set held_status = o.status, status = 'cancelled'
      where o.user_id = $1 and o.status in ('draft','confirmed') and o.delivery_date >= $2::date and ${canHold('o')}
        and exists (select 1 from breaks b where b.user_id = o.user_id and b.delivering
          and o.delivery_date between b.first_day and b.last_day
          and (b.customer_id = o.customer_id or (b.customer_id is null and o.source = 'rota'
            and o.follows_rota is not false and o.delivery_date = o.rota_date)))`, [userId, today])
  // no longer inside any break: back on, unless the customer has been paused meanwhile (then the pause holds it instead)
  await c.query(
    `update orders o set paused_status = o.held_status, held_status = null
       from customers cu
      where o.user_id = $1 and cu.id = o.customer_id and cu.user_id = o.user_id and not cu.active and o.held_status is not null
        and o.delivery_date >= $2::date and not ${inBreak('o')}`, [userId, today])
  await c.query(
    `update orders o set status = o.held_status
      where o.user_id = $1 and o.status = 'cancelled' and o.held_status is not null and o.delivery_date >= $2::date and not ${inBreak('o')}`, [userId, today])
  await c.query(`update orders o set break_choice = null where o.user_id = $1 and o.break_choice in ('keep','review') and not ${inBreak('o')}`, [userId])
}

/**
 * Before a break is shortened or removed: a past order in it that you never said was going must not now be taken as delivered.
 */
export async function settlePast(c, userId, breakId) {
  await c.query(
    `update orders o set auto_deliver = false from breaks b
      where b.id = $2 and b.user_id = $1 and o.user_id = $1 and b.delivering and (b.customer_id is null or b.customer_id = o.customer_id)
        and o.delivery_date between b.first_day and b.last_day and o.delivery_date < $3::date and o.status = 'confirmed' and o.break_choice is distinct from 'keep'`,
    [userId, breakId, todayIso()])
}
