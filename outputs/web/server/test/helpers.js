// Shared test setup. Importing this file points the app at the *_test database (never the real one), migrates it, and gives
// each test file users, signed tokens, an HTTP client against a real server, and `as(user)` to query as that user under
// row-level security (exactly how the API does).
import 'dotenv/config'
import assert from 'node:assert/strict'

process.env.NODE_ENV = 'test'
process.env.AGENT_EVAL_LOG = process.env.TEST_EVAL_LOG ?? ''          // test questions never go into the real eval log
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://willmelia@localhost:5432/microgreen_test'
assert.match(process.env.DATABASE_URL, /_test$/, 'refusing to run tests against a non-test database')

export const { pool, asUser } = await import('../db.js')
assert.match(pool.options.connectionString ?? '', /_test$/, 'db.js was loaded before helpers.js: import helpers first, or the tests would use the real database')
const { migrate } = await import('../db/migrate.js')
const { createApp } = await import('../app.js')
const { signAccessToken } = await import('../auth/tokens.js')

const tag = `t${Date.now()}${Math.floor(Math.random() * 1e4)}`
const made = []
let server, base

export async function setup() {
  await migrate()
  server = createApp().listen(0, '127.0.0.1')   // the address the tests call: otherwise another program's port can be picked
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${server.address().port}`
}

export async function teardown() {
  if (made.length) await pool.query('delete from users where id = any($1)', [made])
  await pool.query("delete from crops where user_id is null and slug like 'test-%'")
  server?.close()
  await pool.end()
}

/** A test user. Paid by default; { plan: 'free' } for one whose subscription has ended (no access), { plan: 'trial' } for a new one. */
export async function mkUser(name = 'u', { plan = 'paid' } = {}) {
  const { rows: [u] } = await pool.query(
    "insert into users (email, display_name, role) values ($1,$2,'member') returning *", [`${tag}-${name}-${made.length}@example.test`, `Test ${name}`])
  made.push(u.id)
  if (plan !== 'trial') await pool.query('insert into subscriptions (user_id, plan, paid_until) values ($1,$2,null)', [u.id, plan])
  return { id: u.id, token: await signAccessToken(u) }
}

/** A shared catalogue crop for tests (cleaned up in teardown). */
export async function mkCatalogueCrop(slug, extra = {}) {
  const s = `test-${slug}`
  await pool.query(
    `insert into crops (slug, name, crop_group, category, is_mix) values ($1,$2,$3,$4,$5)
     on conflict (slug) where user_id is null do nothing`,
    [s, extra.name ?? `Test ${slug}`, extra.group ?? 'Test', extra.category ?? 'brassica', extra.is_mix ?? false])
  return (await pool.query('select id from crops where slug = $1 and user_id is null', [s])).rows[0].id
}

/** Query as a user, with row-level security on: as(u).q(sql, params) -> rows */
export const as = (u) => ({
  q: async (sql, params) => (await asUser(u.id, (c) => c.query(sql, params))).rows,
  tx: (fn) => asUser(u.id, fn),
})

/** The test server's address, for a request whose answer is not JSON. */
export const url = () => base

export const call = (u, method, path, body) => fetch(base + path, {
  method, headers: { 'content-type': 'application/json', ...(u ? { authorization: `Bearer ${u.token}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}).then(async (r) => ({ status: r.status, ...(await r.json()) }))

export const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(Number(a) - b) < eps, `${a} != ${b}`)
