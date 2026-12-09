// Automatic harvest: a tray older than its crop's days to harvest (planting_guide) is written down as harvested, on the day it was due.
// It is marked automatic and has no weight (yield_g null), so it never touches yield averages. Crops with no days to harvest are never harvested automatically.
// It runs just before anything that shows trays is read, so there is no timer to keep alive.
const today = () => new Date().toISOString().slice(0, 10)

const DUE = `
  select p.id, (p.sown_on + g.days_to_harvest::int)::text as due_on, (p.trays - coalesce(h.t, 0) - coalesce(x.t, 0))::int as left
    from plantings p
    join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id and g.days_to_harvest is not null
    left join (select planting_id, sum(trays) as t from harvests where user_id = $1 group by 1) h on h.planting_id = p.id
    left join (select planting_id, sum(trays) as t from discards where user_id = $1 group by 1) x on x.planting_id = p.id
   where p.user_id = $1 and p.auto_harvest and p.sown_on + g.days_to_harvest::int < $2::date
     and p.trays - coalesce(h.t, 0) - coalesce(x.t, 0) > 0`

/** Harvest everything that is overdue. Returns how many plantings were touched. */
export async function autoHarvest(c, userId) {
  const { rows: found } = await c.query(DUE, [userId, today()])
  if (!found.length) return 0
  // two pages loading at once both get here: take the plantings one at a time, then look again at what is really left
  await c.query('select 1 from plantings where user_id = $1 and id = any($2::bigint[]) order by id for update', [userId, found.map((r) => r.id)])
  const { rows: due } = await c.query(`${DUE} and p.id = any($3::bigint[])`, [userId, today(), found.map((r) => r.id)])
  for (const p of due) {
    const { rowCount } = await c.query('update harvests set trays = trays + $3 where planting_id = $1 and user_id = $2 and automatic', [p.id, userId, p.left])
    if (!rowCount) await c.query('insert into harvests (user_id, planting_id, harvested_on, trays, yield_g, automatic) values ($1, $2, $3, $4, null, true)', [userId, p.id, p.due_on, p.left])
  }
  return due.length
}

/** Express step for routes that show trays: bring the automatic harvests up to date first. */
export async function harvestDue(req, _res, next) {
  await req.db.tx((c) => autoHarvest(c, req.auth.userId))
  next()
}
