// Changing the days. For once: a sowing or harvest moves to another date (day_moves), a sowing's number of trays changes or it is left out
// (sow_changes). For good: one weekday becomes another (POST /week-days). Moving one delivery is just changing that order's delivery date.
import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, date, id, int, oneOf } from './input.js'
import { addDays, daysApart, isoDow, todayIso } from './dates.js'
import { loadSettings } from './settings.js'

export const router = Router()
router.use(scoped)

/** Map from_date -> to_date of one kind ('sow' or 'harvest'). */
export async function loadMoves(db, userId, kind, { ignoreUnattended = false } = {}) {
  const { rows } = await db.query('select from_date::text as f, to_date::text as t from day_moves where user_id = $1 and kind = $2', [userId, kind])
  const moves = new Map(rows.map((r) => [r.f, r.t]))
  if (kind === 'harvest') {                                       // a day you are not harvesting at all (a closure) is never a cutting day
    const { rows: closed } = await db.query('select first_day::text as a, last_day::text as b from breaks where user_id = $1 and harvesting and not ($2 and unattended)', [userId, ignoreUnattended])
    if (closed.length) moves.shut = (d) => closed.some((x) => d >= x.a && d <= x.b)
  }
  return moves
}

const FURTHEST = 14                                    // a one-off move is days, not months

// The moves that still matter: neither end is long gone.
router.get('/day-moves', async (req, res) => {
  const { rows } = await req.db.query(
    `select kind, from_date::text as "from", to_date::text as "to" from day_moves
      where user_id = $1 and greatest(from_date, to_date) >= $2::date order by from_date, kind`, [req.auth.userId, addDays(todayIso(), -3)])
  res.json({ ok: true, moves: rows })
})

// { kind: 'sow'|'harvest', moves: [{ from, to }] }. `from` is the usual day; to = from takes the move away again.
router.post('/day-moves', async (req, res) => {
  const b = body(req)
  const kind = oneOf(b.kind, ['sow', 'harvest'], 'What to move')
  if (!Array.isArray(b.moves) || !b.moves.length || b.moves.length > 30) throw new HttpError(400, 'Choose what to move.')
  const moves = b.moves.map((m) => ({ from: date(m?.from, 'From'), to: date(m?.to, 'To') }))
  const today = todayIso()
  for (const m of moves) {
    if (m.from === m.to) continue
    if (m.to < today) throw new HttpError(400, 'That day has passed. Choose today or later.')
    if (Math.abs(daysApart(m.from, m.to)) > FURTHEST) throw new HttpError(400, `A one-off move can be up to ${FURTHEST} days.`)
  }
  await req.db.tx(async (c) => {
    for (const m of moves) {
      if (m.from === m.to) await c.query('delete from day_moves where user_id = $1 and kind = $2 and from_date = $3', [req.auth.userId, kind, m.from])
      else await c.query(
        `insert into day_moves (user_id, kind, from_date, to_date) values ($1, $2, $3, $4)
         on conflict (user_id, kind, from_date) do update set to_date = excluded.to_date`, [req.auth.userId, kind, m.from, m.to])
    }
  })
  res.json({ ok: true })
})

// { changes: [{ crop_id, days: [the plan's usual days], trays }] }. trays = how many that sowing should come to altogether (0 = none);
// null = back to what the orders work out to.
router.post('/sow-changes', async (req, res) => {
  const list = body(req).changes
  if (!Array.isArray(list) || !list.length || list.length > 200) throw new HttpError(400, 'Nothing to change.')
  const changes = list.map((x) => {
    if (!Array.isArray(x?.days) || !x.days.length || x.days.length > 14) throw new HttpError(400, 'Which sowing day?')
    return { crop: id(x.crop_id, 'crop'), days: x.days.map((d) => date(d, 'Day')).sort(), trays: x.trays == null ? null : int(x.trays, 'Trays', { min: 0 }) }
  })
  await req.db.tx(async (c) => {
    for (const x of changes) {
      await c.query('delete from sow_changes where user_id = $1 and crop_id = $2 and day = any($3::date[])', [req.auth.userId, x.crop, x.days])
      if (x.trays == null) continue
      // one sowing can stand for several usual days (after a move): the number is kept on the first, the others add nothing
      for (const [i, d] of x.days.entries()) await c.query('insert into sow_changes (user_id, crop_id, day, trays) values ($1, $2, $3, $4)', [req.auth.userId, x.crop, d, i ? 0 : x.trays])
    }
  })
  res.json({ ok: true })
})

const swap = (list, from, to) => [...new Set(list.map((d) => (d === from ? to : d)))].sort((a, b) => a - b)

/**
 * "From now on, what happened on Thursdays happens on Wednesdays." { kind: 'sow'|'harvest'|'deliver', from, to } (1 = Monday).
 * Sowing also moves the crops that have that day as their own. Delivering also moves the standing orders and the orders made from them.
 */
router.post('/week-days', async (req, res) => {
  const b = body(req)
  const kind = oneOf(b.kind, ['sow', 'harvest', 'deliver'], 'What to change')
  const from = int(b.from, 'From day', { min: 1, max: 7 }), to = int(b.to, 'To day', { min: 1, max: 7 })
  if (from === to) throw new HttpError(400, 'Choose a different day.')
  const uid = req.auth.userId
  const out = await req.db.tx(async (c) => {
    const s = await loadSettings(c, uid)
    const save = (col, days) => c.query(
      `insert into user_settings (user_id, ${col}) values ($1, $2) on conflict (user_id) do update set ${col} = excluded.${col}`, [uid, days])
    if (kind === 'sow') {
      if (s.planting_days.includes(from)) await save('planting_days', swap(s.planting_days, from, to))
      const { rowCount: crops } = await c.query('update planting_guide set sow_day = $3 where user_id = $1 and sow_day = $2', [uid, from, to])
      return { crops }
    }
    if (kind === 'harvest') {
      const days = s.harvest_days.length ? s.harvest_days : s.delivery_days
      if (days.includes(from)) await save('harvest_days', swap(days, from, to))
      return {}
    }
    if (s.delivery_days.includes(from)) await save('delivery_days', swap(s.delivery_days, from, to))
    // This week stays as it is when only one of the two days has gone by: otherwise someone would get two deliveries, or none.
    // Today's own delivery stays where it is too.
    const today = todayIso(), now = isoDow(today)
    const start = from !== now && (from < now) === (to < now) ? today : addDays(today, 8 - now)
    const { rows } = await c.query(
      `select id, customer_id, valid_from::text as valid_from from customer_rota
        where user_id = $1 and weekday = $2 and (valid_to is null or valid_to >= $3::date) for update`, [uid, from, start])
    for (const r of rows) {
      if (r.valid_from >= start) { await c.query('update customer_rota set weekday = $3 where id = $1 and user_id = $2', [r.id, uid, to]); continue }
      await c.query(
        `insert into customer_rota (user_id, customer_id, crop_id, product_id, weekday, cycle, qty, unit, valid_from, valid_to, notes)
         select user_id, customer_id, crop_id, product_id, $3, cycle, qty, unit, $4::date, valid_to, notes from customer_rota where id = $1 and user_id = $2`,
        [r.id, uid, to, start])
      await c.query('update customer_rota set valid_to = $3::date - 1 where id = $1 and user_id = $2', [r.id, uid, start])
    }
    const who = [...new Set(rows.map((r) => r.customer_id))]
    // orders already made (and deliveries already skipped) move with their standing order, so none is made twice
    const where = (t) => `${t}.user_id = $1 and ${t}.customer_id = any($2::bigint[]) and ${t}.rota_date >= $3::date and extract(isodow from ${t}.rota_date) = $4`
    const { rowCount: orders } = await c.query(
      `update orders o set rota_date = o.rota_date + $5::int, delivery_date = case when o.delivery_date = o.rota_date then o.delivery_date + $5::int else o.delivery_date end
        where ${where('o')} and o.source = 'rota' and o.status <> 'delivered'
          and not exists (select 1 from orders x where x.user_id = $1 and x.source = 'rota' and x.customer_id = o.customer_id and x.rota_date = o.rota_date + $5::int)`,
      [uid, who, start, from, to - from])
    await c.query(
      `update rota_skips k set rota_date = k.rota_date + $5::int where ${where('k')}
          and not exists (select 1 from rota_skips x where x.user_id = $1 and x.customer_id = k.customer_id and x.rota_date = k.rota_date + $5::int)`,
      [uid, who, start, from, to - from])
    return { standing: who.length, orders, starts_on: start }
  })
  res.json({ ok: true, ...out })
})
