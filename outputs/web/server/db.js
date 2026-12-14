import 'dotenv/config'
import pg from 'pg'

// bigint (ids, counts) comes back as a number, not a string; our ids stay far below 2^53
pg.types.setTypeParser(20, (v) => Number(v))

// "Today" in the database must mean today on the farm: a hosted database otherwise runs on UTC.
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, options: `-c timezone=${process.env.FARM_TIMEZONE || 'Europe/London'}` })

/** Run fn(client) inside a transaction; commits on return, rolls back on throw. Runs as the owner role (no row-level security). */
export async function tx(fn) {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const out = await fn(client)
    await client.query('commit')
    return out
  } catch (e) {
    await client.query('rollback').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/**
 * Run fn(client) in a transaction as the low-privilege `microgreen_app` role with app.user_id = userId.
 * Row-level security then hides every other user's rows and refuses writes for anyone else (see db/10_security.sql).
 * Both settings are transaction-local, so a pooled connection never carries one user's identity into the next request.
 */
export function asUser(userId, fn) {
  if (typeof userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(userId)) throw new Error('asUser needs a user id')
  return tx(async (c) => {
    await c.query("select set_config('role', 'microgreen_app', true), set_config('app.user_id', $1, true)", [userId])
    return fn(c)
  })
}

/** { query, tx } bound to one user, for route handlers: `req.db.query(sql, params)`. */
export function userDb(userId) {
  return {
    userId,
    query: (sql, params) => asUser(userId, (c) => c.query(sql, params)),
    tx: (fn) => asUser(userId, fn),
  }
}
