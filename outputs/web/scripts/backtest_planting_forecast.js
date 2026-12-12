// DATABASE_URL must point to the chosen farm database. Only selects are executed.
// node scripts/backtest_planting_forecast.js <farm-email> <from> <to> [model ...]
import { asUser, pool } from '../server/db.js'
import { date } from '../server/input.js'
import { replay } from '../server/planting-forecast/replay.js'

try {
  const [, , email, start, end, ...models] = process.argv
  if (!email) throw new Error('Give the farm email, from and to dates, and any candidate model IDs.')
  const from = date(start, 'From'), to = date(end, 'To')
  if (from > to) throw new Error('From must be on or before To.')
  const { rows: [user] } = await pool.query('select id from users where lower(email)=lower($1)', [email])
  if (!user) throw new Error('No farm matched that account.')
  const db = { query: (sql, args) => asUser(user.id, (c) => c.query(sql, args)) }
  console.log(JSON.stringify(await replay(db, user.id, { from, to, models }), null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
