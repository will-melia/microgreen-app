import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, date, id, int, num, optId, text } from './input.js'
import { logPlantingCost } from './snapshots.js'

// Every route here runs through req.db: as this user, under row-level security (see db.js and db/10_security.sql), and each
// query also names user_id explicitly. Nothing accepts a user id from the client.
export const router = Router()
router.use(scoped)

const today = () => new Date().toISOString().slice(0, 10)

async function cropExists(client, cropId) {
  const { rowCount } = await client.query('select 1 from crops where id=$1', [cropId])
  if (!rowCount) throw new HttpError(400, 'Unknown crop.')
}

/** A planting may only use this user's own seed batch; using a not-yet-started bag starts it (ignored bags stay ignored). */
async function claimBatch(client, userId, batchId) {
  if (batchId == null) return
  const { rows: [b] } = await client.query('select tracking from seed_batches where id=$1 and user_id=$2 for update', [batchId, userId])
  if (!b) throw new HttpError(400, 'Unknown seed batch.')
  if (b.tracking === 'waiting') await client.query("update seed_batches set tracking='tracking' where id=$1 and user_id=$2", [batchId, userId])
}

/** Trays of a planting already harvested or discarded (optionally ignoring one harvest being edited). */
async function traysAccountedFor(c, userId, plantingId, { exceptHarvest = null, exceptDiscard = null } = {}) {
  const { rows: [r] } = await c.query(
    `select coalesce((select sum(trays) from harvests where planting_id=$1 and user_id=$2 and ($3::bigint is null or id<>$3)), 0)
          + coalesce((select sum(trays) from discards where planting_id=$1 and user_id=$2 and ($4::bigint is null or id<>$4)), 0) as t`,
    [plantingId, userId, exceptHarvest, exceptDiscard])
  return Number(r.t)
}

/** Recompute the stored yield stats for one (user, crop) from that user's harvests. */
async function refreshStats(client, userId, cropId) {
  await client.query(
    `with s as (
       select count(*)::int as n, sum(h.trays)::int as trays, sum(h.yield_g) as g,
              avg(h.harvested_on - p.sown_on) as days,
              avg(p.seed_g_per_tray) as seed
         from harvests h join plantings p on p.id = h.planting_id and p.user_id = h.user_id
        where h.user_id = $1 and p.crop_id = $2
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
            g.seed_g_per_tray, g.soak_hours, g.blackout_days, g.days_to_harvest, g.medium, g.notes,
            (g.crop_id is not null) as has_entry,
            s.avg_seed_g_per_tray as logged_seed_g_per_tray,
            s.avg_days_to_harvest as logged_days_to_harvest,
            s.avg_yield_g_per_tray as logged_yield_g_per_tray
       from crops c
       left join planting_guide g on g.crop_id = c.id and g.user_id = $1
       left join user_crop_stats s on s.crop_id = c.id and s.user_id = $1
      order by c.crop_group, c.name`, [req.auth.userId])
  res.json({ ok: true, guide: rows })
})

router.put('/guide/:cropId', async (req, res) => {
  const cropId = id(req.params.cropId, 'crop')
  const b = body(req)
  const v = [
    num(b.seed_g_per_tray, 'Seed per tray (g)', { min: 0, max: 5000, exclusiveMin: true }),
    num(b.soak_hours, 'Soak hours', { max: 72 }),
    num(b.blackout_days, 'Blackout days', { max: 30 }),
    num(b.days_to_harvest, 'Days to harvest', { min: 0, max: 120, exclusiveMin: true }),
    text(b.medium, 'Medium', 100),
    text(b.notes, 'Notes', 2000),
  ]
  await cropExists(req.db, cropId)
  if (v.every((x) => x === null)) {                          // an empty entry is no entry
    await req.db.query('delete from planting_guide where user_id=$1 and crop_id=$2', [req.auth.userId, cropId])
    return res.json({ ok: true, deleted: true })
  }
  await req.db.query(
    `insert into planting_guide (user_id, crop_id, seed_g_per_tray, soak_hours, blackout_days, days_to_harvest, medium, notes)
     values ($1,$2,$3,$4,$5,$6,$7,$8)
     on conflict (user_id, crop_id) do update set
       seed_g_per_tray=$3, soak_hours=$4, blackout_days=$5, days_to_harvest=$6, medium=$7, notes=$8, updated_at=now()`,
    [req.auth.userId, cropId, ...v])
  res.json({ ok: true })
})

router.delete('/guide/:cropId', async (req, res) => {
  await req.db.query('delete from planting_guide where user_id=$1 and crop_id=$2', [req.auth.userId, id(req.params.cropId, 'crop')])
  res.json({ ok: true })
})

// ---- planting log --------------------------------------------------------------------------
const PLANTING_SELECT = `
  select p.id, p.crop_id, c.name as crop_name, p.sown_on, p.trays, p.seed_g_per_tray, p.medium, p.notes,
         p.seed_batch_id, sb.batch_ref as seed_batch_ref,
         p.tray_cost::float8 as tray_cost, (p.tray_cost * p.trays)::float8 as total_cost, p.cost_logged_at, p.cost_snapshot,
         coalesce(h.trays, 0)::int as trays_harvested,
         coalesce(x.trays, 0)::int as trays_discarded,
         (p.trays - coalesce(h.trays, 0) - coalesce(x.trays, 0))::int as trays_remaining,
         case when g.days_to_harvest is not null then p.sown_on + (g.days_to_harvest::int) end as expected_harvest_on
    from plantings p
    join crops c on c.id = p.crop_id
    left join (select planting_id, sum(trays) as trays from harvests where user_id = $1 group by planting_id) h
           on h.planting_id = p.id
    left join (select planting_id, sum(trays) as trays from discards where user_id = $1 group by planting_id) x
           on x.planting_id = p.id
    left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
    left join seed_batches sb on sb.id = p.seed_batch_id and sb.user_id = p.user_id
   where p.user_id = $1`

router.get('/plantings', async (req, res) => {
  const { rows } = await req.db.query(`${PLANTING_SELECT} order by p.sown_on desc, p.id desc`, [req.auth.userId])
  res.json({ ok: true, plantings: rows })
})

router.post('/plantings', async (req, res) => {
  const b = body(req)
  const cropId = id(b.crop_id, 'crop')
  const sownOn = date(b.sown_on, 'Sown on')
  const trays = int(b.trays, 'Trays')
  const seed = num(b.seed_g_per_tray, 'Seed per tray (g)', { min: 0, max: 5000, exclusiveMin: true })
  const medium = text(b.medium, 'Medium', 100)
  const notes = text(b.notes, 'Notes', 2000)
  const batchId = optId(b.seed_batch_id, 'seed batch')
  await cropExists(req.db, cropId)
  const out = await req.db.tx(async (c) => {
    await claimBatch(c, req.auth.userId, batchId)
    const { rows: [r] } = await c.query(
      `insert into plantings (user_id, crop_id, sown_on, trays, seed_g_per_tray, medium, notes, seed_batch_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [req.auth.userId, cropId, sownOn, trays, seed, medium, notes, batchId])
    await logPlantingCost(c, req.auth.userId, r.id)          // what a tray cost on the day it was sown, written down now
    return r.id
  })
  res.status(201).json({ ok: true, id: out })
})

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
    }
    await claimBatch(c, req.auth.userId, next.batch)
    const { rows: [h] } = await c.query(
      `select coalesce(sum(trays),0)::int t, min(harvested_on)::text first from harvests where planting_id=$1 and user_id=$2`, [pid, req.auth.userId])
    const { rows: [x] } = await c.query('select coalesce(sum(trays),0)::int t from discards where planting_id=$1 and user_id=$2', [pid, req.auth.userId])
    if (next.trays < h.t + x.t) throw new HttpError(409, `${h.t} tray(s) are already harvested and ${x.t} discarded from this planting.`)
    if (h.first && next.sown_on > h.first) throw new HttpError(409, 'Sown date cannot be after a logged harvest.')
    if (next.sown_on > today()) throw new HttpError(400, 'Sown on cannot be in the future.')
    await c.query(
      'update plantings set sown_on=$3, trays=$4, seed_g_per_tray=$5, medium=$6, notes=$7, seed_batch_id=$8 where id=$1 and user_id=$2',
      [pid, req.auth.userId, next.sown_on, next.trays, next.seed, next.medium, next.notes, next.batch])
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
    const { rows: [p] } = await c.query('delete from plantings where id=$1 and user_id=$2 returning crop_id', [pid, req.auth.userId])
    if (!p) throw new HttpError(404, 'Planting not found.')   // harvests go with it (FK cascade)
    await refreshStats(c, req.auth.userId, p.crop_id)
  })
  res.json({ ok: true })
})

// ---- harvest log ---------------------------------------------------------------------------
const HARVEST_SELECT = `
  select h.id, h.planting_id, p.crop_id, c.name as crop_name, p.sown_on, h.harvested_on,
         (h.harvested_on - p.sown_on) as days_to_harvest,
         h.trays, h.yield_g, round(h.yield_g / h.trays, 1) as yield_g_per_tray, h.notes
    from harvests h
    join plantings p on p.id = h.planting_id and p.user_id = h.user_id
    join crops c on c.id = p.crop_id
   where h.user_id = $1`

router.get('/harvests', async (req, res) => {
  const { rows } = await req.db.query(`${HARVEST_SELECT} order by h.harvested_on desc, h.id desc`, [req.auth.userId])
  res.json({ ok: true, harvests: rows })
})

router.post('/harvests', async (req, res) => {
  const b = body(req)
  const pid = id(b.planting_id, 'planting')
  const harvestedOn = date(b.harvested_on, 'Harvested on')
  const trays = int(b.trays, 'Trays')
  const yieldG = num(b.yield_g, 'Yield (g)', { max: 1e7 })
  if (yieldG === null) throw new HttpError(400, 'Yield (g) is required.')
  const notes = text(b.notes, 'Notes', 2000)
  if (harvestedOn > today()) throw new HttpError(400, 'Harvested on cannot be in the future.')
  const out = await req.db.tx(async (c) => {
    const { rows: [p] } = await c.query('select * from plantings where id=$1 and user_id=$2 for update', [pid, req.auth.userId])
    if (!p) throw new HttpError(404, 'Planting not found.')
    if (harvestedOn < p.sown_on.toISOString().slice(0, 10)) throw new HttpError(400, 'Harvested on cannot be before the sown date.')
    const t = await traysAccountedFor(c, req.auth.userId, pid)
    if (t + trays > p.trays) throw new HttpError(409, `Only ${p.trays - t} tray(s) of this planting are left to harvest.`)
    const { rows: [h] } = await c.query(
      'insert into harvests (user_id, planting_id, harvested_on, trays, yield_g, notes) values ($1,$2,$3,$4,$5,$6) returning id',
      [req.auth.userId, pid, harvestedOn, trays, yieldG, notes])
    await refreshStats(c, req.auth.userId, p.crop_id)
    return h.id
  })
  res.status(201).json({ ok: true, id: out })
})

router.patch('/harvests/:id', async (req, res) => {
  const hid = id(req.params.id)
  const b = body(req)
  await req.db.tx(async (c) => {
    const { rows: [h] } = await c.query('select * from harvests where id=$1 and user_id=$2 for update', [hid, req.auth.userId])
    if (!h) throw new HttpError(404, 'Harvest not found.')
    const { rows: [p] } = await c.query('select * from plantings where id=$1 and user_id=$2 for update', [h.planting_id, req.auth.userId])
    const next = {
      harvested_on: 'harvested_on' in b ? date(b.harvested_on, 'Harvested on') : h.harvested_on.toISOString().slice(0, 10),
      trays: 'trays' in b ? int(b.trays, 'Trays') : h.trays,
      yield_g: 'yield_g' in b ? num(b.yield_g, 'Yield (g)') : Number(h.yield_g),
      notes: 'notes' in b ? text(b.notes, 'Notes', 2000) : h.notes,
    }
    if (next.yield_g === null) throw new HttpError(400, 'Yield (g) is required.')
    if (next.harvested_on > today()) throw new HttpError(400, 'Harvested on cannot be in the future.')
    if (next.harvested_on < p.sown_on.toISOString().slice(0, 10)) throw new HttpError(400, 'Harvested on cannot be before the sown date.')
    const t = await traysAccountedFor(c, req.auth.userId, p.id, { exceptHarvest: hid })
    if (t + next.trays > p.trays) throw new HttpError(409, `Only ${p.trays - t} tray(s) of this planting are available.`)
    await c.query('update harvests set harvested_on=$3, trays=$4, yield_g=$5, notes=$6 where id=$1 and user_id=$2',
      [hid, req.auth.userId, next.harvested_on, next.trays, next.yield_g, next.notes])
    await refreshStats(c, req.auth.userId, p.crop_id)
  })
  res.json({ ok: true })
})

router.delete('/harvests/:id', async (req, res) => {
  const hid = id(req.params.id)
  await req.db.tx(async (c) => {
    const { rows: [d] } = await c.query(
      `delete from harvests h using plantings p
        where h.id=$1 and h.user_id=$2 and p.id=h.planting_id and p.user_id=h.user_id returning p.crop_id`, [hid, req.auth.userId])
    if (!d) throw new HttpError(404, 'Harvest not found.')
    await refreshStats(c, req.auth.userId, d.crop_id)
  })
  res.json({ ok: true })
})

// ---- discards: trays that did not make it ---------------------------------------------------
const REASONS = ['mould', 'damping_off', 'pests', 'dried_out', 'poor_germination', 'contamination', 'overgrown', 'unsold', 'other']
const DISCARD_SELECT = `
  select d.id, d.planting_id, p.crop_id, c.name as crop_name, p.sown_on::text as sown_on, d.discarded_on::text as discarded_on,
         d.trays, d.reason, d.notes
    from discards d
    join plantings p on p.id = d.planting_id and p.user_id = d.user_id
    join crops c on c.id = p.crop_id
   where d.user_id = $1`

router.get('/discards', async (req, res) => {
  const { rows } = await req.db.query(`${DISCARD_SELECT} order by d.discarded_on desc, d.id desc`, [req.auth.userId])
  res.json({ ok: true, discards: rows })
})

router.post('/discards', async (req, res) => {
  const b = body(req)
  const pid = id(b.planting_id, 'planting')
  const on = date(b.discarded_on ?? today(), 'Discarded on')
  const trays = int(b.trays, 'Trays')
  const reason = b.reason == null || b.reason === '' ? 'other' : b.reason
  if (!REASONS.includes(reason)) throw new HttpError(400, `Reason must be one of: ${REASONS.join(', ')}.`)
  const notes = text(b.notes, 'Notes', 2000)
  if (on > today()) throw new HttpError(400, 'Discarded on cannot be in the future.')
  const out = await req.db.tx(async (c) => {
    const { rows: [p] } = await c.query("select sown_on::text as sown_on, trays from plantings where id=$1 and user_id=$2 for update", [pid, req.auth.userId])
    if (!p) throw new HttpError(404, 'Planting not found.')
    if (on < p.sown_on) throw new HttpError(400, 'Discarded on cannot be before the sown date.')
    const used = await traysAccountedFor(c, req.auth.userId, pid)
    if (used + trays > p.trays) throw new HttpError(409, `Only ${p.trays - used} tray(s) of this planting are left to account for.`)
    const { rows: [d] } = await c.query(
      'insert into discards (user_id, planting_id, discarded_on, trays, reason, notes) values ($1,$2,$3,$4,$5,$6) returning id',
      [req.auth.userId, pid, on, trays, reason, notes])
    return d.id
  })
  res.status(201).json({ ok: true, id: out })
})

router.patch('/discards/:id', async (req, res) => {
  const did = id(req.params.id)
  const b = body(req)
  await req.db.tx(async (c) => {
    const { rows: [d] } = await c.query("select *, discarded_on::text as on_text from discards where id=$1 and user_id=$2 for update", [did, req.auth.userId])
    if (!d) throw new HttpError(404, 'Discard not found.')
    const { rows: [p] } = await c.query('select sown_on::text as sown_on, trays from plantings where id=$1 and user_id=$2 for update', [d.planting_id, req.auth.userId])
    const next = {
      on: 'discarded_on' in b ? date(b.discarded_on, 'Discarded on') : d.on_text,
      trays: 'trays' in b ? int(b.trays, 'Trays') : d.trays,
      reason: 'reason' in b ? b.reason : d.reason,
      notes: 'notes' in b ? text(b.notes, 'Notes', 2000) : d.notes,
    }
    if (!REASONS.includes(next.reason)) throw new HttpError(400, `Reason must be one of: ${REASONS.join(', ')}.`)
    if (next.on > today()) throw new HttpError(400, 'Discarded on cannot be in the future.')
    if (next.on < p.sown_on) throw new HttpError(400, 'Discarded on cannot be before the sown date.')
    const used = await traysAccountedFor(c, req.auth.userId, d.planting_id, { exceptDiscard: did })
    if (used + next.trays > p.trays) throw new HttpError(409, `Only ${p.trays - used} tray(s) of this planting are available.`)
    await c.query('update discards set discarded_on=$3, trays=$4, reason=$5, notes=$6 where id=$1 and user_id=$2',
      [did, req.auth.userId, next.on, next.trays, next.reason, next.notes])
  })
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
            s.avg_days_to_harvest, s.harvest_count, s.total_trays, s.total_yield_g, s.updated_at
       from user_crop_stats s join crops c on c.id = s.crop_id
      where s.user_id = $1 order by c.crop_group, c.name`, [req.auth.userId])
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
         coalesce(b.seed_g_per_tray, pg.seed_g_per_tray, st.avg_seed_g_per_tray) as guide_rate
    from seed_batches b
    left join purchases pu on pu.id = b.purchase_id and pu.user_id = b.user_id
    left join lateral (
      select sum(p.trays) as trays,
             sum(p.trays * coalesce(p.seed_g_per_tray, g.seed_g_per_tray, 0)) as grams,
             min(p.sown_on) as first_on, max(p.sown_on) as last_on
        from plantings p
        left join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id
       where p.seed_batch_id = b.id and p.user_id = b.user_id) u on true
    left join planting_guide pg on pg.crop_id = b.crop_id and pg.user_id = b.user_id
    left join user_crop_stats st on st.crop_id = b.crop_id and st.user_id = b.user_id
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
  }
  if (r.tracking === 'ignored') return out
  const counting = r.tracking === 'tracking'
  out.used_g = counting ? Number(r.logged_g) + Number(r.used_before_g) : 0
  out.left_g = bought == null ? null : Math.max(bought - out.used_g, 0)
  out.status = !counting ? 'WAITING TO START' : out.left_g != null && out.left_g <= 0 ? 'FINISHED' : 'TRACKING'
  const rate = r.guide_rate != null ? Number(r.guide_rate)
    : Number(r.logged_g) > 0 && r.trays_sown > 0 ? Number(r.logged_g) / r.trays_sown : null
  out.trays_left = out.left_g != null && rate ? Math.floor(out.left_g / rate) : null
  out.start_used_on = counting ? iso(r.start_used_on) || iso(r.first_on) : iso(r.start_used_on)
  out.end_used_on = iso(r.end_used_on) || (out.status === 'FINISHED' ? iso(r.last_on) : null)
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

router.delete('/seed-batches/:id', async (req, res) => {
  const bid = id(req.params.id)
  await req.db.tx(async (c) => {
    await c.query('update plantings set seed_batch_id = null where seed_batch_id=$1 and user_id=$2', [bid, req.auth.userId])
    const { rowCount } = await c.query('delete from seed_batches where id=$1 and user_id=$2', [bid, req.auth.userId])
    if (!rowCount) throw new HttpError(404, 'Seed batch not found.')
  })
  res.json({ ok: true })
})
