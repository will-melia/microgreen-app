// Moving one delivery to today or later, from any day: one still to come, one that has gone by (the app marks those delivered by itself) or one
// that was missed. The harvest for it goes with it, because the harvest plan is worked out from the orders. The one thing that does not follow
// by itself is a harvest already written down for the old day: then you say whether those greens are kept, or the trays go back on the shelf.
import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, date, id as idOf, oneOf } from './input.js'
import { upToDate } from './automatic.js'
import { cropFacts, cropNeeds, traysFor } from './needs.js'
import { addDays, cutDayOf, cutWindow, cuttingDays, cutsAhead, movedCutDay, todayIso } from './harvestplan.js'
import { loadSettings } from './settings.js'
import { loadMoves } from './days.js'
import { inBreak } from './breaks.js'
import { refreshStats, traysAccountedFor } from './grow.js'
import { keyOf, once } from './once.js'

export const router = Router()
router.use(scoped)

async function movable(c, uid, oid, { lock = false } = {}) {
  const { rows: [o] } = await c.query(
    `select status, delivery_date::text as day, moved_from::text as moved_from, shop_stock, shop_left, shop_bill_for, missed_at::text as missed_at, missed_note,
            auto_deliver, booked_on::text as booked_on, date_verified, is_estimate, break_choice, follows_rota, cut_crops
       from orders where id = $1 and user_id = $2${lock ? ' for update' : ''}`, [oid, uid])
  if (!o) throw new HttpError(404, 'Order not found.')
  if (o.shop_bill_for != null) throw new HttpError(409, 'This is the bill for what sold at a shop: there is no delivery to move.')
  if (o.status === 'cancelled' && !o.missed_at) throw new HttpError(409, 'This order is cancelled. Put it back on first.')
  if (o.shop_stock) {
    const { rowCount } = await c.query('select 1 from order_lines where order_id = $1 and user_id = $2 and shop_sold is not null', [oid, uid])
    if (rowCount) throw new HttpError(409, 'This shop drop has been counted, so it did get there.')
  }
  return o
}

/** Trays of a harvest row that can go back on the shelf: weighed trays were certainly cut. */
const loose = (h) => (h.yield_g == null ? h.trays : h.trays - (h.weighed_trays ?? h.trays))

/**
 * What moving this order to `to` means for the harvest.
 *   cut_on      the harvest day it was for      harvest_on   the harvest day it will be for
 *   cut         crops already written down as cut on cut_on, only when the new day is a later harvest: [{ crop_id, crop_name, trays, back, rows }]
 *               trays = cut that day altogether, back = the whole trays that were only for this order
 */
async function harvestOfMove(c, uid, oid, o, to) {
  const settings = await loadSettings(c, uid), cut = cuttingDays(settings), ahead = cutsAhead(settings), moves = await loadMoves(c, uid, 'harvest')
  const cutOn = cutDayOf({ date: o.day, was: o.moved_from }, cut, ahead, moves), harvestOn = movedCutDay(to, cut, ahead, moves, todayIso())
  const out = { cut_on: cutOn, harvest_on: harvestOn, cut: [] }
  if (cutOn > todayIso() || harvestOn <= cutOn) return out

  const crops = await cropFacts(c, uid)
  const mine = new Map()
  for (const n of (await cropNeeds(c, uid, o.day, o.day, crops, { order: oid })).needs) mine.set(n.crop_id, (mine.get(n.crop_id) ?? 0) + n.grams)
  for (const done of o.cut_crops ?? []) mine.delete(done)                       // kept from an earlier move: nothing more to ask about those
  if (!mine.size) return out
  const { rows } = await c.query(
    `select h.id, h.planting_id, h.trays, h.weighed_trays, h.yield_g, h.automatic, p.crop_id, p.sown_on::text as sown_on
       from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
      where h.user_id = $1 and h.harvested_on = $2::date and p.crop_id = any($3::int[])
      order by p.sown_on desc, h.automatic desc, h.id desc`, [uid, cutOn, [...mine.keys()]])        // the freshest go back first: they keep longest
  if (!rows.length) return out
  // everything that harvest was for, to see which trays were needed for this order alone
  const all = new Map()
  for (const n of (await cropNeeds(c, uid, cutOn, addDays(cutOn, 21), crops)).needs) {
    if (cutDayOf(n, cut, ahead, moves) === cutOn) all.set(n.crop_id, (all.get(n.crop_id) ?? 0) + n.grams)
  }
  const counted = o.status !== 'cancelled'
  for (const [cropId, grams] of mine) {
    const here = rows.filter((h) => h.crop_id === cropId)
    if (!here.length) continue
    const trays = here.reduce((a, h) => a + h.trays, 0), g = crops.get(cropId)?.g_per_tray
    const others = Math.max(0, (all.get(cropId) ?? 0) - (counted ? grams : 0))
    // with no grams per tray known, only a harvest nobody else needed can be handed back
    const only = g ? Math.min(traysFor(others + grams, g) - traysFor(others, g), trays - traysFor(others, g)) : others > 0 ? 0 : trays
    const back = Math.max(0, Math.min(only, here.reduce((a, h) => a + loose(h), 0)))
    out.cut.push({ crop_id: cropId, crop_name: crops.get(cropId)?.name ?? `crop ${cropId}`, trays, back, rows: here })
  }
  return out
}

const shown = ({ cut_on, harvest_on, cut }) => ({ cut_on, harvest_on, cut: cut.map(({ rows: _rows, ...x }) => x) })

function target(v, o) {
  const to = date(v, 'The new day')
  if (to < todayIso()) throw new HttpError(400, 'That day has passed. Choose today or later.')
  if (to === o.day && (o.status === 'confirmed' || o.status === 'draft') && !o.shop_left) throw new HttpError(400, 'It is already on that day.')
  return to
}

// What would happen, so the page knows whether there is a question to ask.
router.get('/orders/:id/move', upToDate, async (req, res) => {
  const oid = idOf(req.params.id, 'order'), uid = req.auth.userId
  const o = await movable(req.db, uid, oid)
  res.json({ ok: true, ...shown(await harvestOfMove(req.db, uid, oid, o, target(req.query.to, o))) })
})

/** Put `n` trays of these harvest rows back on the shelf. Returns the rows as they were, for Undo. */
async function putBack(c, uid, item, n) {
  const was = []
  for (const h of item.rows) {
    const take = Math.min(n, loose(h))
    if (take <= 0) continue
    const { rows: [row] } = await c.query('select to_jsonb(h) as r from harvests h where id = $1 and user_id = $2 for update', [h.id, uid])
    was.push(row.r)
    if (take === h.trays) await c.query('delete from harvests where id = $1 and user_id = $2', [h.id, uid])
    else await c.query('update harvests set trays = trays - $3, weighed_trays = case when weighed_trays >= trays - $3 then null else weighed_trays end where id = $1 and user_id = $2', [h.id, uid, take])
    n -= take
    if (n <= 0) break
  }
  return was
}

// { to, greens?: 'keep' | 'back', key }. `greens` is needed when the harvest for the old day is already written down.
router.post('/orders/:id/move', upToDate, async (req, res) => {
  const oid = idOf(req.params.id, 'order'), uid = req.auth.userId
  const b = body(req)
  const greens = b.greens == null ? null : oneOf(b.greens, ['keep', 'back'], 'What to do with the greens')
  const key = keyOf(b.key)
  const out = await req.db.tx(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [uid])         // the app is not writing harvests down while they change
    return once(c, uid, key, 'move', async () => {
      const o = await movable(c, uid, oid, { lock: true })
      const to = target(b.to, o)
      const h = await harvestOfMove(c, uid, oid, o, to)
      if (h.cut.length && !greens) throw new HttpError(409, 'Greens for this delivery are written down as cut. Say whether to keep them or put them back.')
      const { rows: lines } = await c.query('select id, qty_delivered, qty_returned from order_lines where order_id = $1 and user_id = $2', [oid, uid])
      const harvests = [], autoOff = []
      let back = 0, cutCrops = o.cut_crops ?? []
      if (greens === 'keep') cutCrops = [...new Set([...cutCrops, ...h.cut.map((x) => x.crop_id)])]
      if (greens === 'back') {
        const { rows: g } = await c.query('select crop_id, days_to_harvest::int as days from planting_guide where user_id = $1 and days_to_harvest is not null', [uid])
        const settings = await loadSettings(c, uid), moves = await loadMoves(c, uid, 'harvest')
        for (const item of h.cut) {
          if (!item.back) continue
          const was = await putBack(c, uid, item, item.back)
          harvests.push(...was)
          back += item.back
          // a sowing past its last day before the new harvest would simply be written down as cut again, so that stops for it
          const days = g.find((x) => x.crop_id === item.crop_id)?.days
          for (const pid of new Set(was.map((r) => r.planting_id))) {
            const sownOn = item.rows.find((r) => r.planting_id === pid).sown_on
            if (days != null && cutWindow(sownOn, addDays(sownOn, days), cuttingDays(settings), moves).final_on >= h.harvest_on) continue
            const { rowCount } = await c.query('update plantings set auto_harvest = false where id = $1 and user_id = $2 and auto_harvest', [pid, uid])
            if (rowCount) autoOff.push(pid)
          }
          await refreshStats(c, uid, item.crop_id)
        }
      }
      const gone = o.status === 'delivered' || o.shop_left
      const status = o.status === 'delivered' || o.status === 'cancelled' ? (o.shop_stock ? 'draft' : 'confirmed') : o.status
      await c.query(
        `update orders set delivery_date = $3, status = $4, shop_left = false, auto_deliver = true, date_verified = true, booked_on = null, cut_crops = $5
          where id = $1 and user_id = $2`, [oid, uid, to, status, cutCrops.length ? cutCrops : null])
      // choosing a day you are closed, or they are away, is saying it is going
      await c.query(`update orders o set break_choice = case when ${inBreak('o')} then 'keep' end where o.id = $1 and o.user_id = $2`, [oid, uid])
      if (gone) await c.query('update order_lines set qty_delivered = null, qty_returned = 0 where order_id = $1 and user_id = $2', [oid, uid])
      return { order_id: oid, to, harvest_on: h.harvest_on, back, was: o, lines, harvests, auto_off: autoOff }
    })
  })
  res.json({ ok: true, to: out.to, harvest_on: out.harvest_on, back: out.back, repeated: out.repeated })
})

/** Undo of a move (POST /undo, saves.js): the order, what was recorded on its lines, and any trays put back, all as they were. */
export async function undoMove(c, uid, { order_id: oid, to, was, lines, harvests, auto_off: autoOff }) {
  await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [uid])
  const now = await movable(c, uid, oid, { lock: true })
  if (now.day !== to || now.status === 'delivered') throw new HttpError(409, 'That order has changed since, so this cannot be undone.')
  for (const r of harvests) {
    await c.query('delete from harvests where id = $1 and user_id = $2', [r.id, uid])
    const { rows: [p] } = await c.query('select trays, crop_id from plantings where id = $1 and user_id = $2 for update', [r.planting_id, uid])
    if (!p || await traysAccountedFor(c, uid, r.planting_id) + r.trays > p.trays) throw new HttpError(409, 'Some of those trays have been harvested or thrown away since, so this cannot be undone.')
    await c.query('insert into harvests select * from jsonb_populate_record(null::harvests, $1::jsonb)', [JSON.stringify(r)])
    await refreshStats(c, uid, p.crop_id)
  }
  if (autoOff.length) await c.query('update plantings set auto_harvest = true where user_id = $1 and id = any($2::bigint[])', [uid, autoOff])
  await c.query(
    `update orders set delivery_date = $3, status = $4, shop_left = $5, booked_on = $6, break_choice = $7, follows_rota = $8, cut_crops = $9, missed_at = $10, missed_note = $11
      where id = $1 and user_id = $2`,
    [oid, uid, was.day, was.status, was.shop_left, was.booked_on, was.break_choice, was.follows_rota, was.cut_crops, was.missed_at, was.missed_note])
  // afterwards, because changing the day or the state sets these by itself
  await c.query('update orders set moved_from = $3, date_verified = $4, is_estimate = $5, auto_deliver = $6 where id = $1 and user_id = $2', [oid, uid, was.moved_from, was.date_verified, was.is_estimate, was.auto_deliver])
  for (const l of lines) await c.query('update order_lines set qty_delivered = $3, qty_returned = $4 where id = $1 and user_id = $2', [l.id, uid, l.qty_delivered, l.qty_returned])
}
