// The test day: one account, named by TEST_CLOCK_EMAIL, can move the day the app thinks it is, to try weeks of farm life in minutes.
// Everyone else stays on the real day. Whatever falls due on the way really happens to that account (trays are harvested, orders
// delivered) and moving back does not undo it, so a backup is taken before leaving the real day (scripts/undo_test_day.sh).
//
// The app takes "today" from three places. The server: todayIso() (dates.js). The pages: isoToday() (src/lib.js, told by GET here).
// The database: current_date, swapped here for farm_today() = current_date + the days the signed-in account has moved.
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Router } from 'express'
import pg from 'pg'
import { addDays, testDays, todayIso } from './dates.js'
import { pool } from './db.js'
import { requireAuth } from './auth/middleware.js'
import { verifyAccessToken } from './auth/tokens.js'
import { HttpError } from './auth/validate.js'

const BACKUPS = fileURLToPath(new URL('../../../backups/', import.meta.url))
const swap = (sql) => sql.replace(/\bcurrent_date\b/gi, 'farm_today()')

const SETUP = `
  create table if not exists test_clock (user_id uuid primary key references users(id) on delete cascade, days integer not null);
  alter table test_clock enable row level security;
  drop policy if exists own_rows on test_clock;
  create policy own_rows on test_clock using (user_id = app_user());
  grant select on test_clock to microgreen_app;
  create or replace function farm_today() returns date language sql stable as
    'select current_date + coalesce((select days from test_clock where user_id = app_user()), 0)';`

// The views, column defaults, trigger functions and trigger conditions that were made with current_date.
// (A migration puts some of them back; starting the API swaps them again.)
async function swapSchema(c) {
  const rows = async (sql) => (await c.query(sql)).rows
  for (const v of await rows(`select c.oid::regclass::text as name, pg_get_viewdef(c.oid) as def, array_to_string(c.reloptions, ', ') as options
      from pg_class c where c.relkind = 'v' and c.relnamespace = 'public'::regnamespace and pg_get_viewdef(c.oid) ~* '\\mcurrent_date\\M'`)) {
    await c.query(`create or replace view ${v.name} ${v.options ? `with (${v.options})` : ''} as ${swap(v.def)}`)
  }
  for (const d of await rows(`select d.adrelid::regclass::text as tbl, quote_ident(a.attname) as col, pg_get_expr(d.adbin, d.adrelid) as def
      from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum join pg_class c on c.oid = d.adrelid
     where c.relnamespace = 'public'::regnamespace and pg_get_expr(d.adbin, d.adrelid) ~* '\\mcurrent_date\\M'`)) {
    await c.query(`alter table ${d.tbl} alter column ${d.col} set default ${swap(d.def)}`)
  }
  for (const f of await rows(`select pg_get_functiondef(oid) as def from pg_proc
     where pronamespace = 'public'::regnamespace and prokind = 'f' and proname <> 'farm_today' and prosrc ~* '\\mcurrent_date\\M'`)) {
    await c.query(swap(f.def))
  }
  for (const t of await rows(`select quote_ident(tgname) as name, tgrelid::regclass::text as tbl, pg_get_triggerdef(oid) as def from pg_trigger
     where not tgisinternal and pg_get_triggerdef(oid) ~* '\\mcurrent_date\\M'`)) {
    await c.query(`drop trigger ${t.name} on ${t.tbl}`)
    await c.query(swap(t.def))
  }
}

async function backUp() {
  await mkdir(BACKUPS, { recursive: true })
  const { rows: [{ db }] } = await pool.query('select current_database() as db')
  const file = `${BACKUPS}${db}-before-test-day-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`
  await promisify(execFile)('pg_dump', ['--format=custom', `--file=${file}`, process.env.DATABASE_URL])
}

export async function startTestClock(email) {
  // a connection of its own, so the SQL here that says current_date is left saying it
  const real = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await real.connect()
  try {
    await real.query('begin')
    await real.query(SETUP)
    await swapSchema(real)
    await real.query('commit')
  } finally {
    await real.end()
  }
  // every connection the app opens from here on asks for the account's own day
  pool.on('connect', (c) => {
    const query = c.query.bind(c)
    c.query = (q, ...rest) => query(typeof q === 'string' ? swap(q) : q, ...rest)
  })

  const daysOf = async (userId) => (await pool.query(
    `select coalesce(t.days, 0) as days from users u left join test_clock t on t.user_id = u.id
      where u.id = $1 and lower(u.email) = lower($2)`, [userId, email])).rows[0]?.days ?? null      // null: not the testing account

  /** Runs the rest of the testing account's request on its own day. Anyone else's goes straight on. */
  const onTestDay = async (req, _res, next) => {
    const token = /^Bearer (\S+)$/.exec(req.get('authorization') || '')?.[1]
    const userId = token ? await verifyAccessToken(token).then((p) => p.sub, () => null) : null     // a bad token is refused by the route itself
    const days = userId ? await daysOf(userId) : null
    if (days) testDays.run(days, next)
    else next()
  }

  const state = (days) => ({ ok: true, enabled: true, days, real_today: addDays(todayIso(), -(testDays.getStore() ?? 0)) })
  const router = Router()
  router.use(requireAuth)
  router.get('/', async (req, res) => {
    const days = await daysOf(req.auth.userId)
    res.json(days == null ? { ok: true, enabled: false } : state(days))
  })
  router.post('/', async (req, res) => {
    const was = await daysOf(req.auth.userId)
    if (was == null) throw new HttpError(403, 'This account cannot change the day.')
    const days = req.body?.days
    if (!Number.isInteger(days) || days < -365 || days > 730) throw new HttpError(400, 'days must be a whole number from -365 to 730.')
    if (was === 0 && days !== 0) await backUp()                                                    // no backup, no move
    await pool.query('insert into test_clock (user_id, days) values ($1,$2) on conflict (user_id) do update set days = excluded.days', [req.auth.userId, days])
    res.json(state(days))
  })
  return { router, onTestDay }
}
