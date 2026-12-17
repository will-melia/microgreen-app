import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, date, id, int, num, text } from './input.js'
import { deliverOrder } from './automatic.js'
import { leaveDrop } from './shops.js'
import { closeUnusedBag, cropExists, discardTrays, harvestOf, harvestTrays, lockSowings, lossOf, lostOnOf, refreshStats, sowOne, sowingOf, sownOnOf, traysAccountedFor } from './grow.js'
import { keyOf, once } from './once.js'
import { addDays, todayIso } from './dates.js'
import { startingFigures } from './starters.js'
import { undoMove } from './moveorder.js'
import { captureSowing } from './planting-forecast/checks.js'
import { forecastSettings, readPredictions } from './planting-forecast/store.js'
import { loadSettings } from './settings.js'

// The one-press saves: everything on the screen goes in one go or none of it does, so there is never half a batch to untangle.
// Each takes the key the page made for it (once.js): sending it again answers "already saved", and POST /undo reverses exactly what it did.
// `expect_*` is what the page was showing: when another phone has changed it since, nothing is saved and the page says so.
export const router = Router()
router.use(scoped)

const list = (v, label, most) => {
  if (!Array.isArray(v) || !v.length || v.length > most) throw new HttpError(400, `${label} is empty or too long.`)
  return v
}
const trayWord = (n) => `${n} tray${n === 1 ? '' : 's'}`

// ---- sowing ------------------------------------------------------------------------------------
// { key, on?, rows: [{ crop_id, expect_sown?, groups: [{ trays, label?, seed_g_per_tray?, seed_batch_id?, medium?, notes? }], trial?: { title, variable, one_way? } }] }
// A trial needs two ways to compare, unless `one_way` says it is a test of just this (the assistant: "I am testing amaranth").

/** Seed per tray and compost the crop has none of yet are kept from this sowing, when all of it says the same. Returns what was filled. */
async function fillGuide(c, uid, cropId, groups) {
  const same = (key) => (new Set(groups.map((g) => g[key])).size === 1 ? groups[0][key] ?? null : null)
  const { rows: [had] } = await c.query('select seed_g_per_tray, medium from planting_guide where user_id=$1 and crop_id=$2 for update', [uid, cropId])
  const seed = had?.seed_g_per_tray == null ? same('seed') : null
  const medium = had?.medium == null ? same('medium') : null
  if (seed == null && medium == null) return null
  await c.query(
    `insert into planting_guide (user_id, crop_id, seed_g_per_tray, medium) values ($1,$2,$3,$4)
     on conflict (user_id, crop_id) do update set seed_g_per_tray = coalesce(planting_guide.seed_g_per_tray, excluded.seed_g_per_tray),
       medium = coalesce(planting_guide.medium, excluded.medium), updated_at = now()`, [uid, cropId, seed, medium])
  return { crop_id: cropId, seed, medium }
}
router.post('/sow', async (req, res) => {
  const b = body(req)
  const uid = req.auth.userId
  const sownOn = sownOnOf(b.on)
  const rows = list(b.rows, 'The list of sowings', 60).map((r) => ({
    cropId: id(r?.crop_id, 'crop'),
    expect: r.expect_sown == null ? null : int(r.expect_sown, 'Trays already sown', { min: 0, max: 1000000 }),
    groups: list(r.groups, 'A sowing', 13).map((g) => ({ ...sowingOf(g ?? {}), label: text(g?.label, 'Group name', 80) ?? 'Usual' })),
    trial: r.trial ? { title: text(r.trial.title, 'Trial name', 120) || 'Trial', variable: text(r.trial.variable, 'What you changed', 200) || 'Sowing', oneWay: r.trial.one_way === true } : null,
  }))
  const key = keyOf(b.key)
  const out = await req.db.tx((c) => once(c, uid, key, 'sow', async () => {
    await c.query("select pg_advisory_xact_lock(hashtext('sow:' || $1))", [uid])
    for (const r of rows) {
      await cropExists(c, r.cropId)
      if (r.expect == null) continue
      const { rows: [had] } = await c.query(
        `select coalesce(sum(trays), 0)::int as n, (select name from crops where id = $2) as name from plantings where user_id = $1 and crop_id = $2 and sown_on = $3`,
        [uid, r.cropId, sownOn])
      if (had.n !== r.expect) {
        throw new HttpError(409, `${had.name}: ${trayWord(had.n)} are written down for that day now, not the ${r.expect} this screen was showing (another phone, or an earlier try). Nothing was saved. Check the numbers and press again.`)
      }
    }
    if (sownOn === todayIso()) {
      const settings = await loadSettings(c, uid)
      if (settings.forecast_enabled) {
        const forecast = await forecastSettings(c, uid, settings)
        const status = await readPredictions(c, uid, forecast, sownOn, sownOn, addDays(sownOn, 41))
        await captureSowing(c, uid, sownOn, forecast, status, undefined, { lock: true })
      }
    }
    const done = [], trials = [], filled = [], grown = []
    for (const r of rows) {
      const arms = []
      const kept = await fillGuide(c, uid, r.cropId, r.groups)          // before the sowing, so its cost knows the seed
      if (kept) filled.push(kept)
      for (const g of r.groups) {
        const x = await sowOne(c, uid, r.cropId, sownOn, g)
        done.push({ id: x.id, added: g.trays, seed_batch_id: x.seed_batch_id })
        arms.push({ variant: g.label, trays: g.trays, planting: x.id })
      }
      // sowing a crop puts it on the list of crops you grow (the Crops page)
      const { rowCount: added } = await c.query('insert into growing_crops (user_id, crop_id) values ($1,$2) on conflict do nothing', [uid, r.cropId])
      if (added) {
        grown.push(r.cropId)
        await startingFigures(c, uid, r.cropId)                          // after the sowing: never changes what was just written down
      }
      if (!r.trial || (arms.length < 2 && !r.trial.oneWay)) continue
      const { rows: [t] } = await c.query(
        "insert into experiments (user_id, title, variable, crop_id, status, started_on) values ($1,$2,$3,$4,'running',$5) returning id",
        [uid, r.trial.title, r.trial.variable, r.cropId, sownOn])
      for (const a of arms) await c.query('insert into experiment_trays (user_id, experiment_id, variant, planting_id, trays) values ($1,$2,$3,$4,$5)', [uid, t.id, a.variant, a.planting, a.trays])
      trials.push(t.id)
    }
    return { done, trials, filled, grown, trays: done.reduce((a, d) => a + d.added, 0) }
  }))
  res.status(out.repeated ? 200 : 201).json({ ok: true, ...out })
})

async function undoSow(c, uid, { done, trials, filled = [], grown = [] }) {
  if (grown.length) await c.query('delete from growing_crops where user_id = $1 and crop_id = any($2::int[])', [uid, grown])
  for (const f of filled) {                                             // only what is still as this sowing left it
    await c.query(
      `update planting_guide set seed_g_per_tray = case when seed_g_per_tray = $3::numeric then null else seed_g_per_tray end,
         medium = case when medium = $4::text then null else medium end where user_id=$1 and crop_id=$2`, [uid, f.crop_id, f.seed, f.medium])
    await c.query(
      `delete from planting_guide where user_id=$1 and crop_id=$2 and num_nonnulls(seed_g_per_tray, soak_hours, blackout_days,
         days_to_harvest, medium, notes, est_yield_g_per_tray, sow_day) = 0`, [uid, f.crop_id])
  }
  if (trials.length) await c.query('delete from experiments where user_id = $1 and id = any($2::bigint[])', [uid, trials])
  // newest first. A sowing that joined an earlier one goes back to what it was; a new one goes altogether (and its bag closes again)
  for (const d of [...done].reverse()) {
    const { rows: [p] } = await c.query('select id, trays, crop_id, seed_batch_id from plantings where id = $1 and user_id = $2 for update', [d.id, uid])
    if (!p) continue
    const left = p.trays - d.added
    await c.query('delete from harvests where planting_id = $1 and user_id = $2 and automatic', [p.id, uid])
    if (await traysAccountedFor(c, uid, p.id) > Math.max(left, 0)) {
      throw new HttpError(409, 'Some of those trays have been harvested or thrown away since, so this cannot be undone. Change them under Trays.')
    }
    if (left > 0) await c.query('update plantings set trays = $3 where id = $1 and user_id = $2', [p.id, uid, left])
    else {
      await c.query('update experiment_trays set planting_id = null where planting_id = $1 and user_id = $2', [p.id, uid])
      await c.query('delete from plantings where id = $1 and user_id = $2', [p.id, uid])
      await closeUnusedBag(c, uid, p.seed_batch_id)
    }
    await refreshStats(c, uid, p.crop_id)
  }
}

// ---- what happened to some trays: harvested, thrown away, or both ------------------------------
/** A running trial with every one of its trays thrown away, and nothing weighed or cut, has nothing left to compare: stop it. */
async function stopLostTrials(c, uid, pids, on, reason) {
  const why = reason === 'other' ? 'Every tray was lost.' : `Every tray was lost to ${reason.replaceAll('_', ' ')}.`
  const { rows } = await c.query(
    `update experiments e set status = 'abandoned', ended_on = greatest(e.started_on, $3::date), conclusion = coalesce(e.conclusion, $4), updated_at = now()
      where e.user_id = $1 and e.status = 'running'
        and exists (select 1 from experiment_trays t where t.experiment_id = e.id and t.planting_id = any($2::bigint[]))
        and not exists (
          select 1 from experiment_trays t left join plantings p on p.id = t.planting_id and p.user_id = t.user_id
           where t.experiment_id = e.id and (p.id is null or t.yield_g is not null
             or p.trays > coalesce((select sum(d.trays) from discards d where d.planting_id = p.id), 0)))
      returning e.id, e.title, (e.conclusion = $4) as ours`, [uid, pids, on, why])
  return rows.map((t) => ({ ...t, why }))
}

// { key, planting_ids, on?, expect_remaining?, harvest?: { trays, yield_g?, weighed_trays?, tray_weights?, notes? }, losses?: [{ trays, reason, notes? }],
//   snips?: [{ planting_id, grams }] }  grams cut from a tray that stays (db/09_part_cuts.sql)
// The harvest comes off the oldest sowing first (as always); what is lost comes off what is left, in the order the sowings were sent.
router.post('/trays/outcome', async (req, res) => {
  const b = body(req)
  const uid = req.auth.userId
  const pids = [...new Set(list(b.planting_ids, 'The list of sowings', 200).map((x) => id(x, 'planting')))]
  const losses = b.losses == null || (Array.isArray(b.losses) && !b.losses.length) ? [] : list(b.losses, 'The losses', 10).map((l) => lossOf(l ?? {}))
  const harvest = b.harvest ? harvestOf({ ...b.harvest, planting_ids: pids, harvested_on: b.on }) : null
  const snips = b.snips == null || (Array.isArray(b.snips) && !b.snips.length) ? [] : list(b.snips, 'The snips', 200).map((s) => ({ pid: id(s?.planting_id, 'planting'), grams: num(s?.grams, 'Grams cut', { max: 100000 }) }))
  if (snips.some((s) => !(s.grams > 0) || !pids.includes(s.pid))) throw new HttpError(400, 'Say how many grams were cut.')
  if (!harvest && !losses.length && !snips.length) throw new HttpError(400, 'Say how many were harvested or thrown away.')
  const snippedOn = !snips.length ? null : b.on ? date(b.on, 'Cut on') : todayIso()
  if (snippedOn > todayIso()) throw new HttpError(400, 'Cut on cannot be in the future.')
  const lostOn = losses.length ? lostOnOf(b.on || todayIso()) : null
  const expect = b.expect_remaining == null ? null : int(b.expect_remaining, 'Trays left', { min: 0, max: 1000000 })
  const key = keyOf(b.key)
  const out = await req.db.tx((c) => once(c, uid, key, 'trays', async () => {
    // the app writes down past harvests by itself: not while a past day is being filled in
    if ((harvest?.harvestedOn ?? lostOn ?? snippedOn) < todayIso()) await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [uid])
    const ps = await lockSowings(c, uid, pids)
    const free = async (p) => p.trays - await traysAccountedFor(c, uid, p.id)
    const remaining = async () => { let n = 0; for (const p of ps) n += await free(p); return n }
    if (expect != null) {
      const now = await remaining()
      if (now !== expect) throw new HttpError(409, `${trayWord(now)} are left of these now, not ${expect} (another phone, or an earlier try). Nothing was saved. Check and press again.`)
    }
    const harvests = harvest ? await harvestTrays(c, uid, harvest) : []
    const discards = []
    for (const loss of losses) {
      let left = loss.trays
      for (const pid of pids) {
        if (left <= 0) break
        const take = pids.length === 1 ? left : Math.min(left, await free(ps.find((p) => p.id === pid)))
        if (take <= 0) continue
        discards.push(await discardTrays(c, uid, pid, lostOn, { ...loss, trays: take }))
        left -= take
      }
      if (left > 0) throw new HttpError(409, `There are not enough trays for that: ${trayWord(left)} too many. Nothing was saved.`)
    }
    // last, so a snip is from the tray left after the ones just taken
    const cuts = []
    for (const s of snips) {
      const p = ps.find((x) => x.id === s.pid)
      if (snippedOn < p.sown) throw new HttpError(400, 'Cut on cannot be before the sown date.')
      if (!(await free(p) > 0)) throw new HttpError(409, 'There is no tray left of that sowing to cut from. Nothing was saved.')
      const { rows: [row] } = await c.query('insert into part_cuts (user_id, planting_id, cut_on, grams) values ($1, $2, $3, $4) returning id', [uid, p.id, snippedOn, s.grams])
      cuts.push(row.id)
    }
    const stopped = losses.length ? await stopLostTrials(c, uid, pids, lostOn, losses[0].reason) : []
    return { harvests, discards, snips: cuts, stopped, crop_id: ps[0].crop_id, remaining: await remaining() }
  }))
  res.status(out.repeated ? 200 : 201).json({ ok: true, ...out })
})

async function undoTrays(c, uid, { harvests, discards, snips = [], stopped = [], crop_id }) {
  for (const t of stopped) {
    await c.query(
      `update experiments set status = 'running', ended_on = null, conclusion = case when $3 and conclusion = $4 then null else conclusion end
        where user_id = $1 and id = $2 and status = 'abandoned'`, [uid, t.id, t.ours, t.why])
  }
  await c.query('delete from part_cuts where user_id = $1 and id = any($2::bigint[])', [uid, snips])
  await c.query('delete from discards where user_id = $1 and id = any($2::bigint[])', [uid, discards])
  await c.query('delete from harvests where user_id = $1 and id = any($2::bigint[])', [uid, harvests])
  await refreshStats(c, uid, crop_id)
}

// ---- delivering several orders -----------------------------------------------------------------
// { key, orders: [{ id, expect_qty? }] }  each in full. One already delivered (the other phone got there first) is left as it is.
router.post('/deliveries', async (req, res) => {
  const b = body(req)
  const uid = req.auth.userId
  const wanted = list(b.orders, 'The list of orders', 200).map((o) => ({ id: id(o?.id, 'order'), expect: o.expect_qty == null ? null : int(o.expect_qty, 'Quantity', { min: 0, max: 10000000 }) }))
    .sort((x, y) => x.id - y.id)
  const key = keyOf(b.key)
  const out = await req.db.tx((c) => once(c, uid, key, 'deliver', async () => {
    const delivered = [], already = []
    for (const w of wanted) {
      const { rows: [o] } = await c.query(
        `select o.status, o.shop_stock, o.shop_left, o.delivery_date::text as day, cu.name from orders o join customers cu on cu.id = o.customer_id and cu.user_id = o.user_id
          where o.id = $1 and o.user_id = $2 for update of o`, [w.id, uid])
      if (!o) throw new HttpError(409, 'One of these orders has been deleted since. Nothing was saved. Check the list and press again.')
      if (o.status === 'delivered' || o.shop_left) { already.push(o.name); continue }
      if (o.status !== 'confirmed' && !(o.shop_stock && o.status === 'draft')) throw new HttpError(409, `${o.name}: that order is ${o.status === 'draft' ? 'still a draft' : 'cancelled'} now. Nothing was saved. Check the list and press again.`)
      if (w.expect != null) {
        const { rows: [q] } = await c.query('select coalesce(sum(qty_ordered), 0)::int as n from order_lines where order_id = $1 and user_id = $2', [w.id, uid])
        if (q.n !== w.expect) throw new HttpError(409, `${o.name}: the order has changed since this screen loaded. Nothing was saved. Check it and press again.`)
      }
      if (o.shop_stock) await leaveDrop(c, uid, w.id, true)
      else await deliverOrder(c, uid, w.id)
      delivered.push(w.id)
    }
    return { delivered, already }
  }))
  res.json({ ok: true, ...out })
})

/** "Delivered" taken back: nothing recorded as delivered or returned, and a past day is not simply marked again. */
export async function undeliver(c, uid, orderId) {
  const { rows: [drop] } = await c.query('select 1 from orders where id = $1 and user_id = $2 and shop_stock and shop_left', [orderId, uid])
  if (drop) return leaveDrop(c, uid, orderId, false)
  const { rowCount } = await c.query("update orders set status = 'confirmed', auto_deliver = auto_deliver and delivery_date >= $3::date where id = $1 and user_id = $2 and status = 'delivered'", [orderId, uid, todayIso()])
  if (rowCount) await c.query('update order_lines set qty_delivered = null, qty_returned = 0 where order_id = $1 and user_id = $2', [orderId, uid])
}

// ---- undo --------------------------------------------------------------------------------------
const UNDO = {
  sow: undoSow,
  trays: undoTrays,
  move: undoMove,
  deliver: async (c, uid, { delivered }) => { for (const oid of delivered) await undeliver(c, uid, oid) },
}

router.post('/undo', async (req, res) => {
  const uid = req.auth.userId
  const key = keyOf(body(req).key)
  if (!key) throw new HttpError(400, 'Say what to undo.')
  await req.db.tx(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtext('once:' || $1 || ':' || $2))", [uid, key])
    const { rows: [had] } = await c.query('select kind, answer, undone_at from saved_requests where user_id = $1 and key = $2', [uid, key])
    if (!had) throw new HttpError(404, 'Nothing saved to undo.')
    if (had.undone_at) return
    await UNDO[had.kind](c, uid, had.answer)
    await c.query('update saved_requests set undone_at = now() where user_id = $1 and key = $2', [uid, key])
  })
  res.json({ ok: true })
})
