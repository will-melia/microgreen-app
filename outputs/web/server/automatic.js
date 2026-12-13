// What the app does by itself, each by one plain rule. There is no timer: it runs just before anything that shows the result is read.
//
//   harvest    a tray past its crop's days to harvest was harvested on the day it was due (autoharvest.js)
//   orders     the next four weeks of standing orders are already orders (rota.js)
//   delivered  an order whose delivery day has passed was delivered in full, unless you said it was not
//   costs      a tray or order line that could not be costed is tried again once something its cost depends on has changed
import { autoHarvest } from './autoharvest.js'
import { keepRotaOrders, todayIso } from './rota.js'
import { logLineCost, logPlantingCost } from './snapshots.js'
import { inBreak, reconcileBreaks } from './breaks.js'

/** Mark an order delivered. Lines with nothing recorded yet count as delivered in full. */
export async function deliverOrder(c, userId, orderId) {
  const { rows: [o] } = await c.query('select follows_rota from orders where id = $1 and user_id = $2', [orderId, userId])
  await c.query('update order_lines set qty_delivered = qty_ordered where order_id = $1 and user_id = $2 and qty_delivered is null', [orderId, userId])
  await c.query("update orders set status = 'delivered' where id = $1 and user_id = $2", [orderId, userId])
  // a line that could not be priced when it was added gets another go now; lines that already have a cost are left alone
  // (an order the app made from a standing order was made weeks ahead, so all of it is costed as at the day it went out)
  const recost = o?.follows_rota === true
  const { rows: open } = await c.query('select id from order_lines where order_id = $1 and user_id = $2 and (unit_cost is null or $3)', [orderId, userId, recost])
  const memo = new Map()
  for (const l of open) await logLineCost(c, userId, l.id, { recost, memo })
}

async function deliverPast(c, userId) {
  const { rows } = await c.query(
    // an order on a day you were closed, or the customer away, is only taken as delivered when you said to keep it
    `select o.id from orders o where o.user_id = $1 and o.status = 'confirmed' and o.auto_deliver and o.delivery_date < $2::date
        and (o.break_choice = 'keep' or not ${inBreak('o')}) order by o.id for update`, [userId, todayIso()])
  let done = 0
  for (const o of rows) {
    // at the free trial's order limit the order simply waits: the page must still load (db/29_trial.sql)
    await c.query('savepoint deliver')
    try {
      await deliverOrder(c, userId, o.id)
      await c.query('release savepoint deliver')
      done++
    } catch (e) {
      if (e.code !== 'MG403') throw e
      await c.query('rollback to savepoint deliver')
    }
  }
  return done
}

const MOST_COSTS_AT_ONCE = 300                                                    // keeps one page load quick; the rest follow on the next
async function fillCosts(c, userId) {
  const stale = (t) => `(${t}.cost_logged_at is null or ${t}.cost_logged_at < s.inputs_changed_at)`
  const { rows: lines } = await c.query(
    `select l.id from order_lines l left join cost_settings s on s.user_id = l.user_id
      where l.user_id = $1 and l.unit_cost is null and ${stale('l')} order by l.id limit ${MOST_COSTS_AT_ONCE}`, [userId])
  const { rows: trays } = await c.query(
    `select p.id from plantings p left join cost_settings s on s.user_id = p.user_id
      where p.user_id = $1 and p.tray_cost is null and ${stale('p')} order by p.id limit ${MOST_COSTS_AT_ONCE}`, [userId])
  const memo = new Map()
  for (const l of lines) await logLineCost(c, userId, l.id, { basis: 'backfilled', memo })
  for (const p of trays) await logPlantingCost(c, userId, p.id, { basis: 'backfilled' })
  return lines.length + trays.length
}

/** Do everything that is due for one user. Safe to run as often as you like: with nothing due it only looks. */
export async function bringUpToDate(c, userId) {
  await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [userId])      // two pages loading at once: one does it, the other finds it done
  const harvested = await autoHarvest(c, userId), orders = await keepRotaOrders(c, userId)
  await reconcileBreaks(c, userId)
  return {
    harvested, orders,
    delivered: await deliverPast(c, userId), costed: await fillCosts(c, userId),
  }
}

// A page opens with a dozen requests at once, so they share one run. Anything saved ends the sharing: the next read looks again.
const running = new Map()
export function saving(req, res, next) {
  if (req.method !== 'GET') { running.clear(); res.on('finish', () => running.clear()) }
  next()
}

/** Express step for routes that show any of this. */
export async function upToDate(req, _res, next) {
  const id = req.auth.userId
  let run = running.get(id)
  if (!run) {
    run = req.db.tx((c) => bringUpToDate(c, id)).finally(() => { if (running.get(id) === run) running.delete(id) })
    running.set(id, run)
  }
  await run
  next()
}
