import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, date, id, int, num, optId, text } from './input.js'
import { upToDate } from './automatic.js'
import { makeWay, notReadyYet } from './autoharvest.js'
import { cutWindow, cuttingDays } from './harvestplan.js'
import { loadSettings } from './settings.js'
import { loadMoves } from './days.js'
import { logPlantingCost } from './snapshots.js'
import { todayIso } from './dates.js'
import { keyOf, once } from './once.js'
import { OPEN_G } from './partcuts.js'

// Every route here runs through req.db: as this user, under row-level security (see db.js and db/10_security.sql), and each
// query also names user_id explicitly. Nothing accepts a user id from the client.
import { RECENT_YIELD, yieldSince } from './needs.js'

export const router = Router()
router.use(scoped)

const today = todayIso

export async function cropExists(client, cropId) {
  const { rowCount } = await client.query('select 1 from crops where id=$1', [cropId])
  if (!rowCount) throw new HttpError(400, 'Unknown crop.')
}

/** A planting may only use this user's own seed batch; using a not-yet-started bag starts it (ignored bags stay ignored). */
async function claimBatch(client, userId, batchId) {
  if (batchId == null) return false
  const { rows: [b] } = await client.query('select tracking from seed_batches where id=$1 and user_id=$2 for update', [batchId, userId])
  if (!b) throw new HttpError(400, 'Unknown seed batch.')
  if (b.tracking !== 'waiting') return false
  await client.query("update seed_batches set tracking='tracking' where id=$1 and user_id=$2", [batchId, userId])
  return true
}

/** The bag to sow from when nobody says which: the open one with seed left in it (oldest first), else the oldest unopened one. */
async function nextBag(client, userId, cropId) {
  const { rows } = await client.query(`${BATCH_SELECT} and b.crop_id = $2 and b.tracking <> 'ignored' order by b.purchased_on nulls last, b.id`, [userId, cropId])
  const bags = rows.map(deriveBatch)
  return (bags.find((b) => b.status === 'TRACKING') ?? bags.find((b) => b.status === 'WAITING TO START'))?.id ?? null
}

/** Trays of a planting already harvested or discarded (optionally ignoring one harvest being edited). */
export async function traysAccountedFor(c, userId, plantingId, { exceptHarvest = null, exceptDiscard = null } = {}) {
  const { rows: [r] } = await c.query(
    `select coalesce((select sum(trays) from harvests where planting_id=$1 and user_id=$2 and ($3::bigint is null or id<>$3)), 0)
          + coalesce((select sum(trays) from discards where planting_id=$1 and user_id=$2 and ($4::bigint is null or id<>$4)), 0) as t`,
    [plantingId, userId, exceptHarvest, exceptDiscard])
  return Number(r.t)
}

/**
 * Check `trays` more can be taken from a planting. Trays that were harvested automatically are only waiting for someone to say what
 * really happened, so a logged harvest or discard takes them over when nothing else is left: first the ones written down for the same day
 * (`on`), then the latest.
 */
async function claimTrays(c, userId, planting, trays, { on, ...except }) {
  const used = await traysAccountedFor(c, userId, planting.id, except)
  const { rows: autos } = await c.query(
    `select id, trays from harvests where planting_id=$1 and user_id=$2 and automatic and ($3::bigint is null or id<>$3)
      order by harvested_on = $4::date desc, harvested_on desc, id for update`, [planting.id, userId, except.exceptHarvest ?? null, on])
  const free = planting.trays - used, left = free + autos.reduce((a, h) => a + h.trays, 0)
  if (trays > left) throw new HttpError(409, `Only ${left} tray(s) of this planting are left to account for.`)
  let more = trays - free
  for (const auto of autos) {
    if (more <= 0) break
    if (auto.trays > more) await c.query('update harvests set trays=trays-$3 where id=$1 and user_id=$2', [auto.id, userId, more])
    else await c.query('delete from harvests where id=$1 and user_id=$2', [auto.id, userId])
    more -= auto.trays
  }
}

/** Recompute the stored yield stats for one (user, crop) from that user's weighed harvests. Only the trays that were on the scales count. */
export async function refreshStats(client, userId, cropId) {
  await client.query(
    `with s as (
       select count(*)::int as n, sum(coalesce(h.weighed_trays, h.trays))::int as trays, sum(h.yield_g) as g,
              avg(h.harvested_on - p.sown_on) as days,
              avg(p.seed_g_per_tray) as seed
         from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
        where h.user_id = $1 and p.crop_id = $2 and h.yield_g is not null
     ), del as (
       delete from user_crop_stats where user_id=$1 and crop_id=$2 and (select n from s) = 0
     )
     insert into user_crop_stats
       (user_id, crop_id, avg_yield_g_per_tray, avg_seed_g_per_tray, avg_days_to_harvest,
        harvest_count, total_trays, total_yield_g, updated_at)
     select $1, $2, g / trays, seed, days, n, trays, g, now() from s where n > 0
     on conflict (user_id, crop_id) do update set
       avg_yield_g_per_tray = excluded.avg_yield_g_per_tray,
       avg_seed_g_per_tray  = excluded.avg_seed_g_per_tray,
       avg_days_to_harvest  = excluded.avg_days_to_harvest,
       harvest_count = excluded.harvest_count, total_trays = excluded.total_trays,
       total_yield_g = excluded.total_yield_g, updated_at = now()`,
    [userId, cropId]
  )
}

// ---- planting guide ------------------------------------------------------------------------
// One row per crop in the catalogue, with this user's guide entry (if any) and their stored stats.
router.get('/guide', async (req, res) => {
  const { rows } = await req.db.query(
    `select c.id as crop_id, c.name, c.crop_group, c.category,
            g.seed_g_per_tray, g.soak_hours, g.blackout_days, g.days_to_harvest, g.medium, g.notes, g.est_yield_g_per_tray, g.sow_day,
            (g.crop_id is not null) as has_entry,
            exists (select 1 from growing_crops gc where gc.crop_id = c.id and gc.user_id = $1) as growing,
            s.avg_seed_g_per_tray as logged_seed_g_per_tray,
            s.avg_days_to_harvest as logged_days_to_harvest,
            coalesce(r.g, s.avg_yield_g_per_tray) as logged_yield_g_per_tray
       from crops c
       left join planting_guide g on g.crop_id = c.id and g.user_id = $1
       left join user_crop_stats s on s.crop_id = c.id and s.user_id = $1
       left join (${RECENT_YIELD}) r on r.crop_id = c.id
      order by c.crop_group, c.name`, [req.auth.userId, yieldSince()])
  res.json({ ok: true, guide: rows })
})

const GUIDE = {
  seed_g_per_tray: (v) => num(v, 'Seed per tray (g)', { min: 0, max: 5000, exclusiveMin: true }),
  soak_hours: (v) => num(v, 'Soak hours', { max: 72 }),
  blackout_days: (v) => num(v, 'Blackout days', { max: 30 }),
  days_to_harvest: (v) => num(v, 'Days to harvest', { min: 0, max: 120, exclusiveMin: true }),
  medium: (v) => text(v, 'Medium', 100),
  notes: (v) => text(v, 'Notes', 2000),
  est_yield_g_per_tray: (v) => num(v, 'Estimated yield per tray (g)', { min: 0, max: 100000, exclusiveMin: true }),
  sow_day: (v) => (v === '' || v == null ? null : int(v, 'Sowing day (1 Monday to 7 Sunday)', { min: 1, max: 7 })),
}
const GUIDE_KEYS = Object.keys(GUIDE)

// PUT replaces the whole entry; PATCH changes only the fields sent (Settings sends just the days to harvest).
async function saveGuide(req, res, partial) {
  const cropId = id(req.params.cropId, 'crop')
  const b = body(req)
  const uid = req.auth.userId
  const deleted = await req.db.tx(async (c) => {
    await cropExists(c, cropId)
    const { rows: [prev] } = await c.query('select * from planting_guide where user_id=$1 and crop_id=$2 for update', [uid, cropId])
    const v = GUIDE_KEYS.map((k) => (partial && !(k in b) ? prev?.[k] ?? null : GUIDE[k](b[k])))
    if (v.every((x) => x === null)) {                          // an empty entry is no entry
      await c.query('delete from planting_guide where user_id=$1 and crop_id=$2', [uid, cropId])
      return true
    }
    await c.query(
      `insert into planting_guide (user_id, crop_id, ${GUIDE_KEYS.join(', ')}) values ($1, $2, ${GUIDE_KEYS.map((_, i) => `$${i + 3}`).join(', ')})
       on conflict (user_id, crop_id) do update set ${GUIDE_KEYS.map((k, i) => `${k}=$${i + 3}`).join(', ')}, updated_at=now()`,
      [uid, cropId, ...v])
    // a longer growing time means trays harvested automatically too soon go back on the shelves (weighed harvests are never touched)
    await notReadyYet(c, uid, cropId)
    return false
  })
  res.json({ ok: true, ...(deleted ? { deleted } : {}) })
}
router.put('/guide/:cropId', (req, res) => saveGuide(req, res, false))
router.patch('/guide/:cropId', (req, res) => saveGuide(req, res, true))

router.delete('/guide/:cropId', async (req, res) => {
  await req.db.query('delete from planting_guide where user_id=$1 and crop_id=$2', [req.auth.userId, id(req.params.cropId, 'crop')])
  res.json({ ok: true })
})

// ---- planting log --------------------------------------------------------------------------
const PLANTING_SELECT = `
  select p.id, p.crop_id, c.name as crop_name, p.sown_on, p.trays, p.seed_g_per_tray, p.medium, p.notes,
         p.seed_batch_id, sb.batch_ref as seed_batch_ref, p.forecast_surplus,
         p.tray_cost::float8 as tray_cost, (p.tray_cost * p.trays)::float8 as total_cost, p.cost_logged_at, p.cost_snapshot->'missing' as cost_missing,
         coalesce(h.trays, 0)::int as trays_harvested, coalesce(h.unweighed, 0)::int as trays_unweighed, p.auto_harvest, p.held_from::text as held_from,
         coalesce(x.trays, 0)::int as trays_discarded,
         (p.trays - coalesce(h.trays, 0) - coalesce(x.trays, 0))::int as trays_remaining,
         case when g.days_to_harvest is not null then p.sown_on + (g.days_to_harvest::int) end as expected_harvest_on,
         p.sown_on::text as sown_text, (p.sown_on + g.days_to_harvest::int)::text as expected_text, coalesce(o.g, 0) as snipped_g
    from plantings p
    join crops c on c.id = p.crop_id
    left join (select planting_id, sum(trays) as trays, sum(trays) filter (where automatic) as unweighed from harvests where user_id = $1 group by planting_id) h
           on h.planting_id = p.id
    left join (select planting_id, sum(trays) as trays from discards where user_id = $1 group by planting_id) x
           on x.planting_id = p.id
    left join (${OPEN_G}) o on o.planting_id = p.id
    left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
    left join seed_batches sb on sb.id = p.seed_batch_id and sb.user_id = p.user_id
   where p.user_id = $1`

router.get('/plantings', upToDate, async (req, res) => {
  const { rows } = await req.db.query(`${PLANTING_SELECT} order by p.sown_on desc, p.id desc`, [req.auth.userId])
  // opens_on..final_on: the cutting days it can be harvested on (harvestplan.js); expected_harvest_on is the day it is fully grown
  const cut = cuttingDays(await loadSettings(req.db, req.auth.userId)), moves = await loadMoves(req.db, req.auth.userId, 'harvest')
  // calendar days go out as text: as timestamps they come back a day early whenever the clocks are forward
  res.json({ ok: true, plantings: rows.map(({ sown_text, expected_text, ...p }) => ({ ...p, sown_on: sown_text, expected_harvest_on: expected_text, ...(expected_text ? cutWindow(sown_text, expected_text, cut, moves) : { opens_on: null, final_on: null }) })) })
})

/** The parts of a sowing as sent. Left out altogether = filled in from the planting guide and the seed on the shelf; null = left blank. */
export function sowingOf(b) {
  const out = { trays: int(b.trays, 'Trays'), notes: text(b.notes, 'Notes', 2000), forecastSurplus: b.forecast_surplus === true }
  if ('seed_g_per_tray' in b) out.seed = num(b.seed_g_per_tray, 'Seed per tray (g)', { min: 0, max: 5000, exclusiveMin: true })
  if ('medium' in b) out.medium = text(b.medium, 'Medium', 100)
  if ('seed_batch_id' in b) out.batchId = optId(b.seed_batch_id, 'seed batch')
  return out
}

export function sownOnOf(v) {
  const sownOn = v == null || v === '' ? today() : date(v, 'Sown on')
  if (sownOn > today()) throw new HttpError(400, 'Sown on cannot be in the future. The plan keeps it until you have sown it.')
  return sownOn
}

/** Write down one sowing (inside a transaction). `g` is what sowingOf returned. */
export async function sowOne(c, userId, cropId, sownOn, g) {
  await c.query("select pg_advisory_xact_lock(hashtext('sow:' || $1))", [userId])      // a double press is two requests: one at a time
  const { trays, notes, forecastSurplus = false } = g
  const batchId = g.batchId !== undefined ? g.batchId : await nextBag(c, userId, cropId)
  let { seed, medium } = g
  if (seed === undefined || medium === undefined) {
    const { rows: [d] } = await c.query(
      `select (select seed_g_per_tray from seed_batches where id=$3 and user_id=$1)::float8 as bag, g.seed_g_per_tray::float8 as guide, g.medium
         from (select 1) one left join planting_guide g on g.user_id=$1 and g.crop_id=$2`, [userId, cropId, batchId])
    if (seed === undefined) seed = d.bag ?? d.guide
    if (medium === undefined) medium = d.medium
  }
  const started = await claimBatch(c, userId, batchId)
  // the same sowing logged again (every detail identical) is more trays of it, not another row
  const { rows: [same] } = await c.query(
    `select id, trays from plantings
      where user_id=$1 and crop_id=$2 and sown_on=$3 and trays + $4 <= 10000 and seed_g_per_tray is not distinct from $5::numeric
        and medium is not distinct from $6::text and notes is not distinct from $7::text and seed_batch_id is not distinct from $8::bigint
        and forecast_surplus = $9
      order by id limit 1 for update`,
    [userId, cropId, sownOn, trays, seed, medium, notes, batchId, forecastSurplus])
  if (same) {
    await c.query('update plantings set trays = trays + $3 where id=$1 and user_id=$2', [same.id, userId, trays])
    await logPlantingCost(c, userId, same.id, { basis: 'logged late' })               // only fills in a cost that was missing
    return { id: same.id, trays: same.trays + trays, merged: true, seed_batch_id: batchId, started_bag: started }
  }
  const { rows: [r] } = await c.query(
    `insert into plantings (user_id, crop_id, sown_on, trays, seed_g_per_tray, medium, notes, seed_batch_id, forecast_surplus)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [userId, cropId, sownOn, trays, seed, medium, notes, batchId, forecastSurplus])
  await logPlantingCost(c, userId, r.id)          // what a tray cost on the day it was sown, written down now
  return { id: r.id, trays, merged: false, seed_batch_id: batchId, started_bag: started }
}

router.post('/plantings', async (req, res) => {
  const b = body(req)
  const cropId = id(b.crop_id, 'crop')
  const sownOn = sownOnOf(b.sown_on)
  const g = sowingOf(b)
  await cropExists(req.db, cropId)
  const out = await req.db.tx((c) => sowOne(c, req.auth.userId, cropId, sownOn, g))
  res.status(out.merged ? 200 : 201).json({ ok: true, ...out })
})

/** A bag that nothing is sown from any more has not been opened after all. */
export async function closeUnusedBag(c, userId, batchId) {
  if (batchId == null) return
  await c.query(
    `update seed_batches b set tracking='waiting' where b.id=$1 and b.user_id=$2 and b.tracking='tracking' and b.used_before_g = 0 and b.start_used_on is null
        and not exists (select 1 from plantings p where p.seed_batch_id=b.id and p.user_id=b.user_id)`, [batchId, userId])
}

router.patch('/plantings/:id', async (req, res) => {
  const pid = id(req.params.id)
  const b = body(req)
  await req.db.tx(async (c) => {
    const { rows: [p] } = await c.query('select *, sown_on::text as sown_text from plantings where id=$1 and user_id=$2 for update', [pid, req.auth.userId])
    if (!p) throw new HttpError(404, 'Planting not found.')
    const next = {
      sown_on: 'sown_on' in b ? date(b.sown_on, 'Sown on') : p.sown_text,
      trays: 'trays' in b ? int(b.trays, 'Trays') : p.trays,
      seed: 'seed_g_per_tray' in b ? num(b.seed_g_per_tray, 'Seed per tray (g)', { min: 0, max: 5000, exclusiveMin: true }) : p.seed_g_per_tray,
      medium: 'medium' in b ? text(b.medium, 'Medium', 100) : p.medium,
      notes: 'notes' in b ? text(b.notes, 'Notes', 2000) : p.notes,
      batch: 'seed_batch_id' in b ? optId(b.seed_batch_id, 'seed batch') : p.seed_batch_id,
      auto: 'auto_harvest' in b ? bool(b.auto_harvest, 'Harvest automatically') : p.auto_harvest,
    }
    // automatic harvests follow from the date and tray count, so they are worked out again (autoharvest.js) when one of those is corrected
    if (next.sown_on !== p.sown_text || next.trays !== p.trays || next.auto !== p.auto_harvest) {
      for (const t of ['harvests', 'part_cuts']) await c.query(`delete from ${t} where planting_id=$1 and user_id=$2 and automatic`, [pid, req.auth.userId])
    }
    await claimBatch(c, req.auth.userId, next.batch)
    const { rows: [h] } = await c.query(
      `select coalesce(sum(trays),0)::int t, min(harvested_on)::text first from harvests where planting_id=$1 and user_id=$2`, [pid, req.auth.userId])
    const { rows: [x] } = await c.query('select coalesce(sum(trays),0)::int t from discards where planting_id=$1 and user_id=$2', [pid, req.auth.userId])
    if (next.trays < h.t + x.t) throw new HttpError(409, `${h.t} tray(s) are already harvested and ${x.t} discarded from this planting.`)
    if (h.first && next.sown_on > h.first) throw new HttpError(409, 'Sown date cannot be after a logged harvest.')
    if (next.sown_on > today()) throw new HttpError(400, 'Sown on cannot be in the future.')
    await c.query(
      'update plantings set sown_on=$3, trays=$4, seed_g_per_tray=$5, medium=$6, notes=$7, seed_batch_id=$8, auto_harvest=$9 where id=$1 and user_id=$2',
      [pid, req.auth.userId, next.sown_on, next.trays, next.seed, next.medium, next.notes, next.batch, next.auto])
    // correcting WHEN or HOW MUCH was sown changes what that planting cost; a price change never does
    if (next.sown_on !== p.sown_text || Number(next.seed ?? 0) !== Number(p.seed_g_per_tray ?? 0)) await logPlantingCost(c, req.auth.userId, pid, { recost: true, basis: 're-logged' })
    else await logPlantingCost(c, req.auth.userId, pid, { basis: 'logged late' })
    await refreshStats(c, req.auth.userId, p.crop_id)
  })
  res.json({ ok: true })
})

router.delete('/plantings/:id', async (req, res) => {
  const pid = id(req.params.id)
  await req.db.tx(async (c) => {
    await c.query('update experiment_trays set planting_id = null where planting_id=$1 and user_id=$2', [pid, req.auth.userId])
    const { rows: [p] } = await c.query('delete from plantings where id=$1 and user_id=$2 returning crop_id, seed_batch_id', [pid, req.auth.userId])
    if (!p) throw new HttpError(404, 'Planting not found.')   // harvests go with it (FK cascade)
    await closeUnusedBag(c, req.auth.userId, p.seed_batch_id)
    await refreshStats(c, req.auth.userId, p.crop_id)
  })
  res.json({ ok: true })
})

// ---- harvest log ---------------------------------------------------------------------------
// what had been snipped from the opened tray when this harvest finished it: part of that tray's weight
const SNIPPED_BEFORE = `(select coalesce(sum(pc.grams), 0)::float8 from part_cuts pc
   where pc.user_id = h.user_id and pc.planting_id = h.planting_id and pc.created_at < h.created_at
     and pc.created_at > coalesce(greatest(
       (select max(x.created_at) from harvests x where x.user_id = h.user_id and x.planting_id = h.planting_id and x.created_at < h.created_at),
       (select max(d.created_at) from discards d where d.user_id = h.user_id and d.planting_id = h.planting_id and d.created_at < h.created_at)), '-infinity'))`

const HARVEST_SELECT = `
  select h.id, h.planting_id, p.crop_id, c.name as crop_name, p.sown_on::text as sown_on, h.harvested_on::text as harvested_on,
         (h.harvested_on - p.sown_on) as days_to_harvest,
         h.trays, h.yield_g, case when h.yield_g is not null then coalesce(h.weighed_trays, h.trays) end as weighed_trays,
         h.tray_weights::float8[] as tray_weights,
         round(h.yield_g / coalesce(h.weighed_trays, h.trays), 1) as yield_g_per_tray, h.automatic, h.notes, ${SNIPPED_BEFORE} as snipped_g
    from harvests h
    join plantings p on p.id = h.planting_id and p.user_id = h.user_id
    join crops c on c.id = p.crop_id
   where h.user_id = $1`

router.get('/harvests', upToDate, async (req, res) => {
  const { rows } = await req.db.query(`${HARVEST_SELECT} order by h.harvested_on desc, h.id desc`, [req.auth.userId])
  res.json({ ok: true, harvests: rows })
})

/** How many of `trays` the weight is for, as stored: null = all of them. */
function weighedOf(v, trays, yieldG) {
  if (v == null || v === '') return null
  const n = int(v, 'Trays weighed')
  if (yieldG == null) throw new HttpError(400, 'Type the weight of the trays you weighed.')
  if (n > trays) throw new HttpError(400, `You cannot weigh ${n} trays out of ${trays} harvested.`)
  return n === trays ? null : n
}

const total = (ws) => Math.round(ws.reduce((a, b) => a + b, 0) * 1000) / 1000

/** The weight of each tray that was weighed, or null when none were weighed one by one. */
function trayWeightsOf(v, trays) {
  if (v == null) return null
  if (!Array.isArray(v) || !v.length) throw new HttpError(400, 'Type the weight of at least one tray.')
  if (v.length > trays) throw new HttpError(400, `You cannot weigh ${v.length} trays out of ${trays} harvested.`)
  return v.map((x) => {
    const g = num(x, 'Tray weight (g)')
    if (g == null) throw new HttpError(400, 'Leave out the trays you did not weigh.')
    return g
  })
}

// yield_g may be left out: the trays are harvested now and weighed later, or never (they do not count in yield averages).
// weighed_trays says how many of the trays yield_g is the weight of (1 of 10, 3 of 10); left out, it is the weight of all of them.
// tray_weights (instead of both) is one weight per tray weighed, for trays weighed one by one.
// planting_ids (instead of planting_id) harvests several sowings of one crop: trays are taken from the oldest first, and the weight is shared
// out by the trays that were weighed (counted from the first trays taken).
export function harvestOf(b) {
  const many = Array.isArray(b.planting_ids)
  if (many && (!b.planting_ids.length || b.planting_ids.length > 200)) throw new HttpError(400, 'Choose what to harvest.')
  const pids = many ? [...new Set(b.planting_ids.map((x) => id(x, 'planting')))] : [id(b.planting_id, 'planting')]
  const harvestedOn = b.harvested_on == null || b.harvested_on === '' ? today() : date(b.harvested_on, 'Harvested on')
  const trays = int(b.trays, 'Trays')
  const each = trayWeightsOf(b.tray_weights, trays)
  const yieldG = each ? total(each) : num(b.yield_g, 'Yield (g)', { max: 1e7 })
  const weighed = each ? each.length : weighedOf(b.weighed_trays, trays, yieldG) ?? trays
  const notes = text(b.notes, 'Notes', 2000)
  if (harvestedOn > today()) throw new HttpError(400, 'Harvested on cannot be in the future.')
  return { many, pids, harvestedOn, trays, each, yieldG, weighed, notes }
}

/** Lock the sowings being taken from, oldest first. */
export async function lockSowings(c, userId, pids) {
  const { rows: ps } = await c.query('select *, sown_on::text as sown from plantings where id=any($1::bigint[]) and user_id=$2 order by id for update', [pids, userId])
  if (ps.length !== pids.length) throw new HttpError(404, 'Planting not found.')
  if (ps.some((p) => p.crop_id !== ps[0].crop_id)) throw new HttpError(400, 'Those sowings are not the same crop.')
  return ps.sort((a, b) => a.sown.localeCompare(b.sown) || a.id - b.id)
}

/** Write down a harvest (inside a transaction). `h` is what harvestOf returned. Returns the new rows' ids. */
export async function harvestTrays(c, userId, { pids, harvestedOn, trays, each, yieldG, weighed, notes }) {
  // a day that has passed may have been written down by the app: not while it is doing that (automatic.js takes the same lock)
  if (harvestedOn < today()) await c.query("select pg_advisory_xact_lock(hashtext('automatic:' || $1))", [userId])
  const ps = await lockSowings(c, userId, pids)
  if (ps.some((p) => harvestedOn < p.sown)) throw new HttpError(400, 'Harvested on cannot be before the sown date.')
  if (harvestedOn < today()) await makeWay(c, userId, ps[0].crop_id, harvestedOn, pids)
  const ids = []
  let left = trays, toWeigh = yieldG == null ? 0 : weighed, weightLeft = yieldG
  for (const p of ps) {
    const take = ps.length === 1 ? trays : Math.min(left, p.trays - await traysAccountedFor(c, userId, p.id))
    if (take <= 0) continue
    const { rows: [opened] } = await c.query(`select g from (${OPEN_G}) o where planting_id = $2`, [userId, p.id])
    await claimTrays(c, userId, p, take, { on: harvestedOn })
    // the last part gets whatever is left of the weight, so the parts always add up to what was typed in
    const w = Math.min(take, toWeigh)
    const own = each && w > 0 ? each.slice(weighed - toWeigh, weighed - toWeigh + w) : null           // each tray's weight goes with its sowing
    const g = w === 0 ? null : own ? total(own) : w === toWeigh ? weightLeft : Math.round(yieldG * w / weighed * 10) / 10
    if (g != null) { weightLeft = Math.round((weightLeft - g) * 1000) / 1000; toWeigh -= w }
    // an opened tray that is weighed as it is finished: what was snipped from it before belongs to its weight
    const more = g != null ? opened?.g ?? 0 : 0
    if (more && own) own[0] += more
    const { rows: [h] } = await c.query(
      'insert into harvests (user_id, planting_id, harvested_on, trays, yield_g, weighed_trays, notes, tray_weights) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id',
      [userId, p.id, harvestedOn, take, g == null ? null : g + more, w > 0 && w < take ? w : null, notes, own])
    ids.push(h.id)
    left -= take
  }
  if (left > 0) throw new HttpError(409, `Only ${trays - left} tray(s) are left to harvest.`)
  await refreshStats(c, userId, ps[0].crop_id)
  return ids
}

router.post('/harvests', async (req, res) => {
  const h = harvestOf(body(req))
  const out = await req.db.tx((c) => harvestTrays(c, req.auth.userId, h))
  res.status(201).json({ ok: true, id: out[0], ...(h.many ? { ids: out } : {}) })
})

router.patch('/harvests/:id', async (req, res) => {
  const hid = id(req.params.id)
  const b = body(req)
  await req.db.tx(async (c) => {
    const { rows: [h] } = await c.query(`select h.*, h.harvested_on::text as on_text, ${SNIPPED_BEFORE} as snipped_g from harvests h where h.id=$1 and h.user_id=$2 for update`, [hid, req.auth.userId])
    if (!h) throw new HttpError(404, 'Harvest not found.')
    const { rows: [p] } = await c.query('select *, sown_on::text as sown_text from plantings where id=$1 and user_id=$2 for update', [h.planting_id, req.auth.userId])
    const next = {
      harvested_on: 'harvested_on' in b ? date(b.harvested_on, 'Harvested on') : h.on_text,
      trays: 'trays' in b ? int(b.trays, 'Trays') : h.trays,
      yield_g: 'yield_g' in b ? num(b.yield_g, 'Yield (g)') : h.yield_g == null ? null : Number(h.yield_g),
      notes: 'notes' in b ? text(b.notes, 'Notes', 2000) : h.notes,
    }
    // no weight = not weighed after all. A part weight stays a part weight unless you say otherwise.
    // Tray-by-tray weights stay unless a new weight is sent over them.
    const each = trayWeightsOf('tray_weights' in b ? b.tray_weights : 'yield_g' in b || 'weighed_trays' in b ? null : h.tray_weights?.map(Number), next.trays)
    if (each) next.yield_g = total(each)
    // weighed for the first time after cutting: what was snipped earlier belongs to it, as when it is weighed at the cut
    if (h.yield_g == null && next.yield_g != null && h.snipped_g > 0) {
      next.yield_g = Math.round((next.yield_g + h.snipped_g) * 1000) / 1000
      if (each) each[0] += h.snipped_g
    }
    next.weighed = next.yield_g === null ? null : weighedOf(each ? each.length : 'weighed_trays' in b ? b.weighed_trays : h.weighed_trays, next.trays, next.yield_g)
    if (h.automatic && next.yield_g === null && next.trays !== h.trays) throw new HttpError(400, 'Type the weight as well, or delete this row to put the trays back on the shelves.')
    if (next.harvested_on > today()) throw new HttpError(400, 'Harvested on cannot be in the future.')
    if (next.harvested_on < p.sown_text) throw new HttpError(400, 'Harvested on cannot be before the sown date.')
    await claimTrays(c, req.auth.userId, p, next.trays, { on: next.harvested_on, exceptHarvest: hid })
    await c.query('update harvests set harvested_on=$3, trays=$4, yield_g=$5, notes=$6, weighed_trays=$7, tray_weights=$8, automatic=automatic and $5::numeric is null where id=$1 and user_id=$2',
      [hid, req.auth.userId, next.harvested_on, next.trays, next.yield_g, next.notes, next.weighed, each])      // weighed = an ordinary harvest
    await refreshStats(c, req.auth.userId, p.crop_id)
  })
  res.json({ ok: true })
})

router.delete('/harvests/:id', async (req, res) => {
  const hid = id(req.params.id)
  await req.db.tx(async (c) => {
    const { rows: [d] } = await c.query(
      `delete from harvests h using plantings p
        where h.id=$1 and h.user_id=$2 and p.id=h.planting_id and p.user_id=h.user_id returning p.crop_id, p.id as planting_id, h.automatic`, [hid, req.auth.userId])
    if (!d) throw new HttpError(404, 'Harvest not found.')
    // saying an automatic harvest did not happen puts the trays back, and stops it simply happening again
    if (d.automatic) await c.query('update plantings set auto_harvest=false where id=$1 and user_id=$2', [d.planting_id, req.auth.userId])
    await refreshStats(c, req.auth.userId, d.crop_id)
  })
  res.json({ ok: true })
})

// ---- discards: trays that did not make it ---------------------------------------------------
const REASONS = ['mould', 'damping_off', 'pests', 'dried_out', 'poor_germination', 'contamination', 'overgrown', 'unsold', 'other']
const DISCARD_SELECT = `
  select d.id, d.planting_id, p.crop_id, c.name as crop_name, p.sown_on::text as sown_on, d.discarded_on::text as discarded_on,
         d.trays, d.reason, d.notes, d.check_note, d.checked_on::text as checked_on
    from discards d
    join plantings p on p.id = d.planting_id and p.user_id = d.user_id
    join crops c on c.id = p.crop_id
   where d.user_id = $1`

router.get('/discards', async (req, res) => {
  const { rows } = await req.db.query(`${DISCARD_SELECT} order by d.discarded_on desc, d.id desc`, [req.auth.userId])
  res.json({ ok: true, discards: rows })
})

export function lossOf(b) {
  const trays = int(b.trays, 'Trays')
  const reason = b.reason == null || b.reason === '' ? 'other' : b.reason
  if (!REASONS.includes(reason)) throw new HttpError(400, `Reason must be one of: ${REASONS.join(', ')}.`)
  return { trays, reason, notes: text(b.notes, 'Notes', 2000) }
}

export function lostOnOf(v) {
  const on = date(v ?? today(), 'Discarded on')
  if (on > today()) throw new HttpError(400, 'Discarded on cannot be in the future.')
  return on
}

/** Throw trays of one sowing away (inside a transaction). */
export async function discardTrays(c, userId, plantingId, on, { trays, reason, notes }) {
  const { rows: [p] } = await c.query('select id, sown_on::text as sown_on, trays from plantings where id=$1 and user_id=$2 for update', [plantingId, userId])
  if (!p) throw new HttpError(404, 'Planting not found.')
  if (on < p.sown_on) throw new HttpError(400, 'Discarded on cannot be before the sown date.')
  await claimTrays(c, userId, p, trays, { on })
  const { rows: [d] } = await c.query(
    'insert into discards (user_id, planting_id, discarded_on, trays, reason, notes) values ($1,$2,$3,$4,$5,$6) returning id',
    [userId, plantingId, on, trays, reason, notes])
  return d.id
}

router.post('/discards', async (req, res) => {
  const b = body(req)
  const pid = id(b.planting_id, 'planting')
  const on = lostOnOf(b.discarded_on)
  const loss = lossOf(b)
  const out = await req.db.tx((c) => discardTrays(c, req.auth.userId, pid, on, loss))
  res.status(201).json({ ok: true, id: out })
})

router.patch('/discards/:id', async (req, res) => {
  const did = id(req.params.id)
  const b = body(req)
  await req.db.tx(async (c) => {
    const { rows: [d] } = await c.query("select *, discarded_on::text as on_text from discards where id=$1 and user_id=$2 for update", [did, req.auth.userId])
    if (!d) throw new HttpError(404, 'Discard not found.')
    const { rows: [p] } = await c.query('select id, sown_on::text as sown_on, trays from plantings where id=$1 and user_id=$2 for update', [d.planting_id, req.auth.userId])
    const next = {
      on: 'discarded_on' in b ? date(b.discarded_on, 'Discarded on') : d.on_text,
      trays: 'trays' in b ? int(b.trays, 'Trays') : d.trays,
      reason: 'reason' in b ? b.reason : d.reason,
      notes: 'notes' in b ? text(b.notes, 'Notes', 2000) : d.notes,
    }
    if (!REASONS.includes(next.reason)) throw new HttpError(400, `Reason must be one of: ${REASONS.join(', ')}.`)
    if (next.on > today()) throw new HttpError(400, 'Discarded on cannot be in the future.')
    if (next.on < p.sown_on) throw new HttpError(400, 'Discarded on cannot be before the sown date.')
    await claimTrays(c, req.auth.userId, p, next.trays, { on: next.on, exceptDiscard: did })
    await c.query('update discards set discarded_on=$3, trays=$4, reason=$5, notes=$6 where id=$1 and user_id=$2',
      [did, req.auth.userId, next.on, next.trays, next.reason, next.notes])
  })
  res.json({ ok: true })
})

// "Yes, they were lost": the question about it is answered and stops being asked. The record itself is not changed.
router.post('/discards/:id/checked', async (req, res) => {
  const { rowCount } = await req.db.query('update discards set checked_on = $3 where id=$1 and user_id=$2', [id(req.params.id), req.auth.userId, today()])
  if (!rowCount) throw new HttpError(404, 'Discard not found.')
  res.json({ ok: true })
})

router.delete('/discards/:id', async (req, res) => {
  const { rowCount } = await req.db.query('delete from discards where id=$1 and user_id=$2', [id(req.params.id), req.auth.userId])
  if (!rowCount) throw new HttpError(404, 'Discard not found.')
  res.json({ ok: true })
})

// ---- yield (this user's stored stats) ------------------------------------------------------
router.get('/yield', async (req, res) => {
  const { rows } = await req.db.query(
    `select s.crop_id, c.name as crop_name, c.crop_group, s.avg_yield_g_per_tray, s.avg_seed_g_per_tray,
            s.avg_days_to_harvest, s.harvest_count, s.total_trays, s.total_yield_g, s.updated_at,
            r.g as recent_yield_g_per_tray, r.n as recent_harvest_count
       from user_crop_stats s join crops c on c.id = s.crop_id
       left join (${RECENT_YIELD}) r on r.crop_id = s.crop_id
      where s.user_id = $1 order by c.crop_group, c.name`, [req.auth.userId, yieldSince()])
  const totals = rows.reduce((a, r) => ({ trays: a.trays + r.total_trays, grams: a.grams + Number(r.total_yield_g), harvests: a.harvests + r.harvest_count }),
    { trays: 0, grams: 0, harvests: 0 })
  // trays that failed, against trays sown: yield averages only see the harvested ones, so this is the other half of the picture
  const { rows: loss } = await req.db.query(
    `select p.crop_id, c.name as crop_name, sum(p.trays)::int as trays_sown,
            coalesce(sum(x.t), 0)::int as trays_discarded,
            round(100.0 * coalesce(sum(x.t), 0) / nullif(sum(p.trays), 0), 1)::float8 as loss_pct
       from plantings p join crops c on c.id = p.crop_id
       left join (select planting_id, sum(trays) as t from discards where user_id = $1 group by planting_id) x on x.planting_id = p.id
      where p.user_id = $1 group by p.crop_id, c.name having coalesce(sum(x.t), 0) > 0 order by c.name`, [req.auth.userId])
  res.json({ ok: true, yield: rows, totals, losses: loss })
})

// ---- seed batch log ------------------------------------------------------------------------
// Used / left / trays-left are derived on every read from the plantings linked to the batch.
const BATCH_SELECT = `
  select b.id, b.batch_ref, b.crop_id, b.crop_name, b.variety, coalesce(b.supplier, pu.supplier) as supplier, b.product_url,
         coalesce(b.purchased_on, pu.purchased_on)::text as purchased_on, b.purchase_id,
         case when b.purchase_id is not null then pu.pack_size else b.bought_g end as bought_g,
         case when b.purchase_id is not null then pu.price_paid else b.cost end as cost, b.tracking, b.start_used_on::text, b.end_used_on::text,
         b.used_before_g, b.seed_g_per_tray, b.notes,
         coalesce(u.trays, 0)::int as trays_sown, coalesce(u.grams, 0) as logged_g,
         u.first_on::text, u.last_on::text,
         coalesce(b.seed_g_per_tray, pg.seed_g_per_tray, st.avg_seed_g_per_tray) as guide_rate,
         w.left_g as weighed_g, w.weighed_on::text, since.grams as since_g, wl.list as weighings
    from seed_batches b
    left join purchases pu on pu.id = b.purchase_id and pu.user_id = b.user_id
    left join lateral (
      select sum(p.trays) as trays,
             sum(p.trays * coalesce(p.seed_g_per_tray, b.seed_g_per_tray, g.seed_g_per_tray, s.avg_seed_g_per_tray, 0)) as grams,
             min(p.sown_on) as first_on, max(p.sown_on) as last_on
        from plantings p
        left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
        left join user_crop_stats s on s.crop_id = p.crop_id and s.user_id = p.user_id
       where p.seed_batch_id = b.id and p.user_id = b.user_id) u on true
    left join planting_guide pg on pg.crop_id = b.crop_id and pg.user_id = b.user_id
    left join user_crop_stats st on st.crop_id = b.crop_id and st.user_id = b.user_id
    -- the last time what was left was weighed, and the seed sown from the bag after that
    left join lateral (select left_g, weighed_on, day_g_at from seed_weighings x where x.seed_batch_id = b.id and x.user_id = b.user_id order by x.id desc limit 1) w on true
    left join lateral (
      select greatest(coalesce(sum(p.trays * coalesce(p.seed_g_per_tray, b.seed_g_per_tray, g.seed_g_per_tray, s.avg_seed_g_per_tray, 0)), 0) - coalesce(w.day_g_at, 0), 0) as grams
        from plantings p
        left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
        left join user_crop_stats s on s.crop_id = p.crop_id and s.user_id = p.user_id
       where p.seed_batch_id = b.id and p.user_id = b.user_id and p.sown_on >= w.weighed_on) since on true
    left join lateral (select json_agg(json_build_object('id', x.id, 'on', x.weighed_on, 'left_g', x.left_g, 'previous_g', x.previous_g, 'reason', x.reason) order by x.id desc) as list
        from seed_weighings x where x.seed_batch_id = b.id and x.user_id = b.user_id) wl on true
   where b.user_id = $1`

const iso = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null)

function deriveBatch(r) {
  const bought = r.bought_g == null ? null : Number(r.bought_g)
  const cost = r.cost == null ? null : Number(r.cost)
  const out = {
    id: r.id, batch_ref: r.batch_ref, crop_id: r.crop_id, crop_name: r.crop_name, variety: r.variety,
    supplier: r.supplier, product_url: r.product_url, purchased_on: iso(r.purchased_on),
    bought_g: bought, cost, cost_per_g: bought && cost != null ? cost / bought : null, purchase_id: r.purchase_id,
    tracking: r.tracking, used_before_g: Number(r.used_before_g), seed_g_per_tray: r.seed_g_per_tray == null ? null : Number(r.seed_g_per_tray), notes: r.notes,
    trays_sown: r.trays_sown, used_g: null, left_g: null, trays_left: null,
    start_used_on: null, end_used_on: null, status: 'IGNORED',
    start_override: iso(r.start_used_on), end_override: iso(r.end_used_on),
    weighed_on: iso(r.weighed_on), weighings: r.weighings ?? [],
  }
  if (r.tracking === 'ignored') return out
  const counting = r.tracking === 'tracking'
  out.used_g = counting ? Number(r.logged_g) + Number(r.used_before_g) : 0
  // once weighed, the bag counts down from the scales; what the recorded trays used is still shown as it was
  out.left_g = counting && r.weighed_g != null ? Math.max(Number(r.weighed_g) - Number(r.since_g), 0) : bought == null ? null : Math.max(bought - out.used_g, 0)
  out.status = !counting ? 'WAITING TO START' : out.left_g != null && out.left_g <= 0 ? 'FINISHED' : 'TRACKING'
  const rate = r.guide_rate != null ? Number(r.guide_rate)
    : Number(r.logged_g) > 0 && r.trays_sown > 0 ? Number(r.logged_g) / r.trays_sown : null
  out.trays_left = out.left_g != null && rate ? Math.floor(out.left_g / rate) : null
  out.start_used_on = counting ? iso(r.start_used_on) || iso(r.first_on) : iso(r.start_used_on)
  out.end_used_on = iso(r.end_used_on) || (out.status === 'FINISHED' ? [iso(r.last_on), iso(r.weighed_on)].filter(Boolean).sort().at(-1) ?? null : null)
  return out
}

function batchFields(b, prev = {}) {
  const has = (k) => k in b
  const pick = (k, fn) => (has(k) ? fn() : prev[k])
  const ref = pick('batch_ref', () => text(b.batch_ref, 'Batch ref', 100))
  const cropName = pick('crop_name', () => text(b.crop_name, 'Crop', 100))
  if (!ref) throw new HttpError(400, 'Batch ref is required.')
  if (!cropName) throw new HttpError(400, 'Crop is required.')
  const url = pick('product_url', () => text(b.product_url, 'Product link', 500))
  if (url && !/^https?:\/\/\S+$/i.test(url)) throw new HttpError(400, 'Product link must start with http:// or https://.')
  const tracking = pick('tracking', () => b.tracking)
  if (!['waiting', 'tracking', 'ignored'].includes(tracking)) throw new HttpError(400, 'Tracking must be waiting, tracking or ignored.')
  const optDate = (k, label) => pick(k, () => (b[k] === '' || b[k] == null ? null : date(b[k], label)))
  const f = {
    batch_ref: ref, crop_id: pick('crop_id', () => optId(b.crop_id, 'crop')), crop_name: cropName,
    variety: pick('variety', () => text(b.variety, 'Variety', 100)), supplier: pick('supplier', () => text(b.supplier, 'Supplier', 100)),
    product_url: url, purchased_on: optDate('purchased_on', 'Purchased on'),
    bought_g: pick('bought_g', () => num(b.bought_g, 'Bought (g)', { min: 0, max: 1e8, exclusiveMin: true })),
    cost: pick('cost', () => num(b.cost, 'Cost', { max: 1e6 })), tracking,
    purchase_id: pick('purchase_id', () => optId(b.purchase_id, 'purchase')),
    start_used_on: optDate('start_used_on', 'Start use date'), end_used_on: optDate('end_used_on', 'End use date'),
    seed_g_per_tray: pick('seed_g_per_tray', () => num(b.seed_g_per_tray, 'Seed per tray (g)', { max: 5000, exclusiveMin: true })),
    used_before_g: (pick('used_before_g', () => num(b.used_before_g, 'Used before logging (g)', { max: 1e8 })) ?? 0),
    notes: pick('notes', () => text(b.notes, 'Notes', 2000)),
  }
  if (f.start_used_on && f.end_used_on && f.end_used_on < f.start_used_on) throw new HttpError(400, 'End use date cannot be before the start use date.')
  return f
}
const BATCH_COLS = ['batch_ref', 'crop_id', 'crop_name', 'variety', 'supplier', 'product_url', 'purchased_on', 'bought_g',
  'cost', 'purchase_id', 'tracking', 'start_used_on', 'end_used_on', 'seed_g_per_tray', 'used_before_g', 'notes']

/** A batch linked to a cost-sheet purchase takes its size and price from that purchase (one source of truth). */
async function linkPurchase(db, f) {
  if (f.purchase_id == null) return
  const { rows: [p] } = await db.query(
    'select i.unit from purchases p join cost_items i on i.id = p.item_id and i.user_id = p.user_id where p.id = $1', [f.purchase_id])
  if (!p) throw new HttpError(400, 'Unknown purchase.')
  if (p.unit !== 'g') throw new HttpError(400, 'That purchase is not measured in grams, so it cannot be a seed bag.')
  f.bought_g = null
  f.cost = null
}

/**
 * Buying a bag of seed is also a purchase: record it under the crop's seed cost item (made if it does not exist) and link the two, so
 * the tray cost uses the price you paid. Also makes sure the crop's tray recipe includes seed, using the planting guide's grams.
 */
async function buySeed(c, userId, f) {
  if (f.purchase_id != null || f.bought_g == null || f.cost == null) return
  const on = f.purchased_on ?? today()
  const { rows: [crop] } = f.crop_id != null ? await c.query('select name from crops where id = $1', [f.crop_id]) : { rows: [] }
  const name = `${crop?.name ?? f.crop_name} seed`.slice(0, 120)
  let { rows: [item] } = f.crop_id == null ? { rows: [] } : await c.query(
    `select i.id from recipe_lines r join cost_items i on i.id = r.item_id and i.user_id = r.user_id
      where r.user_id = $1 and r.crop_id = $2 and i.category = 'seed' and i.unit = 'g' and not i.archived order by r.valid_from desc nulls last, r.id desc limit 1`, [userId, f.crop_id])
  const inRecipe = !!item
  if (!item) ({ rows: [item] } = await c.query("select id from cost_items where user_id = $1 and name = $2 and kind = 'consumable' and unit = 'g'", [userId, name]))
  if (!item) ({ rows: [item] } = await c.query("insert into cost_items (user_id, name, kind, unit, category) values ($1, $2, 'consumable', 'g', 'seed') returning id", [userId, name]))
  const { rows: [p] } = await c.query(
    'insert into purchases (user_id, item_id, supplier, purchased_on, price_paid, pack_size, notes) values ($1,$2,$3,$4,$5,$6,$7) returning id',
    [userId, item.id, f.supplier, on, f.cost, f.bought_g, `Seed batch ${f.batch_ref}`])
  if (f.crop_id != null && !inRecipe) await c.query('insert into recipe_lines (user_id, crop_id, item_id, from_planting_guide) values ($1,$2,$3,true)', [userId, f.crop_id, item.id])
  Object.assign(f, { purchase_id: p.id, bought_g: null, cost: null, purchased_on: on })
}

/** A linked batch shows its purchase's size, price and date, so correcting them on the batch corrects the purchase. */
async function syncPurchase(c, userId, b, f) {
  if (f.purchase_id == null) return
  const set = {}
  if ('bought_g' in b) { set.pack_size = num(b.bought_g, 'Bought (g)', { min: 0, max: 1e8, exclusiveMin: true }); if (set.pack_size === null) throw new HttpError(400, 'Bought (g) is needed: this bag is also in your purchases.') }
  if ('cost' in b) { set.price_paid = num(b.cost, 'Cost', { max: 1e6 }); if (set.price_paid === null) throw new HttpError(400, 'Cost is needed: this bag is also in your purchases.') }
  if (b.purchased_on) set.purchased_on = f.purchased_on
  if ('supplier' in b) set.supplier = f.supplier
  const cols = Object.keys(set)
  if (cols.length) await c.query(`update purchases set ${cols.map((k, i) => `${k} = $${i + 3}`).join(', ')} where id = $1 and user_id = $2`, [f.purchase_id, userId, ...cols.map((k) => set[k])])
}

const dupRef = (e) => { if (e.code === '23505') throw new HttpError(409, 'You already have a seed batch with that reference.'); throw e }

router.get('/seed-batches', async (req, res) => {
  const { rows } = await req.db.query(`${BATCH_SELECT} order by b.purchased_on desc nulls last, b.id desc`, [req.auth.userId])
  res.json({ ok: true, batches: rows.map(deriveBatch) })
})

router.post('/seed-batches', async (req, res) => {
  const b = body(req)
  const f = batchFields({ tracking: 'waiting', ...b })
  const r = await req.db.tx(async (c) => {
    if (f.crop_id != null) await cropExists(c, f.crop_id)
    await linkPurchase(c, f)
    if (b.record_purchase === true) await buySeed(c, req.auth.userId, f)
    return (await c.query(
      `insert into seed_batches (user_id, ${BATCH_COLS.join(', ')})
       values ($1, ${BATCH_COLS.map((_, i) => `$${i + 2}`).join(', ')}) returning id`,
      [req.auth.userId, ...BATCH_COLS.map((k) => f[k])]).catch(dupRef)).rows[0]
  })
  res.status(201).json({ ok: true, id: r.id })
})

router.patch('/seed-batches/:id', async (req, res) => {
  const bid = id(req.params.id)
  await req.db.tx(async (c) => {
    const { rows: [prev] } = await c.query(`select *, purchased_on::text as purchased_on, start_used_on::text as start_used_on, end_used_on::text as end_used_on
         from seed_batches where id=$1 and user_id=$2 for update`, [bid, req.auth.userId])
    if (!prev) throw new HttpError(404, 'Seed batch not found.')
    const b = body(req)
    const f = batchFields(b, prev)
    if (f.crop_id != null) await cropExists(c, f.crop_id)
    if (f.purchase_id != null && f.purchase_id === prev.purchase_id) await syncPurchase(c, req.auth.userId, b, f)
    await linkPurchase(c, f)
    if (b.record_purchase === true) await buySeed(c, req.auth.userId, f)
    await c.query(`update seed_batches set ${BATCH_COLS.map((k, i) => `${k}=$${i + 3}`).join(', ')} where id=$1 and user_id=$2`,
      [bid, req.auth.userId, ...BATCH_COLS.map((k) => f[k])]).catch(dupRef)
  })
  res.json({ ok: true })
})

// Bags logged before they were recorded as purchases have a price your costs never see. This records each one that has a size, a price and
// a date as a purchase (oldest first), exactly as ticking the box on the bag would.
router.post('/seed-batches/record-purchases', async (req, res) => {
  const uid = req.auth.userId
  const n = await req.db.tx(async (c) => {
    const { rows } = await c.query(
      `select id, batch_ref, crop_id, crop_name, supplier, bought_g, cost, purchased_on::text as purchased_on from seed_batches
        where user_id = $1 and purchase_id is null and bought_g is not null and cost is not null and purchased_on is not null
        order by seed_batches.purchased_on, id for update`, [uid])
    for (const b of rows) {
      const f = { ...b, bought_g: Number(b.bought_g), cost: Number(b.cost) }
      await buySeed(c, uid, f)
      await c.query('update seed_batches set purchase_id = $3, bought_g = null, cost = null where id = $1 and user_id = $2', [b.id, uid, f.purchase_id])
    }
    return rows.length
  })
  res.json({ ok: true, count: n })
})

// "Weighed what is left": { grams, reason?, key? }. The bag's size, its price and the trays already sown from it stay as they were.
router.post('/seed-batches/:id/weigh', async (req, res) => {
  const bid = id(req.params.id), uid = req.auth.userId
  const b = body(req)
  const grams = num(b.grams, 'Grams left', { max: 1e8 })
  if (grams == null) throw new HttpError(400, 'Type what the scales say. Zero is fine.')
  const reason = text(b.reason, 'Reason', 300)
  const key = keyOf(b.key)
  const out = await req.db.tx((c) => once(c, uid, key, 'weigh', async () => {
    const { rows: [bag] } = await c.query('select tracking from seed_batches where id = $1 and user_id = $2 for update', [bid, uid])
    if (!bag) throw new HttpError(404, 'Seed batch not found.')
    if (bag.tracking !== 'tracking') throw new HttpError(409, 'Only an open bag that is being counted can be weighed. Set it to open first.')
    const { rows: [now] } = await c.query(`${BATCH_SELECT} and b.id = $2`, [uid, bid])
    const previous = deriveBatch(now).left_g
    // sowings dated today and already written down are out of the bag the scales are weighing
    const { rows: [day] } = await c.query(
      `select coalesce(sum(p.trays * coalesce(p.seed_g_per_tray, b.seed_g_per_tray, g.seed_g_per_tray, s.avg_seed_g_per_tray, 0)), 0) as grams
         from plantings p join seed_batches b on b.id = p.seed_batch_id and b.user_id = p.user_id
         left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
         left join user_crop_stats s on s.crop_id = p.crop_id and s.user_id = p.user_id
        where p.user_id = $1 and p.seed_batch_id = $2 and p.sown_on = $3`, [uid, bid, today()])
    const { rows: [w] } = await c.query(
      'insert into seed_weighings (user_id, seed_batch_id, weighed_on, left_g, previous_g, day_g_at, reason) values ($1,$2,$3,$4,$5,$6,$7) returning id',
      [uid, bid, today(), grams, previous, day.grams, reason])
    return { weighing_id: w.id, previous_g: previous, left_g: grams }
  }))
  res.status(out.repeated ? 200 : 201).json({ ok: true, ...out })
})

// Take back the latest weighing (typed wrong): the bag goes back to what it was counting from before.
router.delete('/seed-batches/:id/weighings/:wid', async (req, res) => {
  const bid = id(req.params.id), wid = id(req.params.wid), uid = req.auth.userId
  await req.db.tx(async (c) => {
    const { rows: [last] } = await c.query('select id from seed_weighings where user_id = $1 and seed_batch_id = $2 order by id desc limit 1 for update', [uid, bid])
    if (!last || last.id !== wid) throw new HttpError(409, 'Only the latest weighing can be taken back.')
    await c.query('delete from seed_weighings where id = $1 and user_id = $2', [wid, uid])
  })
  res.json({ ok: true })
})

router.delete('/seed-batches/:id', async (req, res) => {
  const bid = id(req.params.id)
  await req.db.tx(async (c) => {
    await c.query('update plantings set seed_batch_id = null where seed_batch_id=$1 and user_id=$2', [bid, req.auth.userId])
    const { rows: [b] } = await c.query('delete from seed_batches where id=$1 and user_id=$2 returning purchase_id', [bid, req.auth.userId])
    if (!b) throw new HttpError(404, 'Seed batch not found.')
    // ?purchase=true also forgets that it was bought (it was added by mistake); otherwise the money spent stays in your costs
    if (req.query.purchase === 'true' && b.purchase_id != null) await c.query('delete from purchases where id=$1 and user_id=$2', [b.purchase_id, req.auth.userId])
  })
  res.json({ ok: true })
})
