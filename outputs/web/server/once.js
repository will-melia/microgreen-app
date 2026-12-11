// Saves that are safe to send twice. The page sends a key with a one-press save; what it did is kept under that key in the same transaction,
// so a second press, or a retry after the reply was lost, answers with the first result and changes nothing.
import { HttpError } from './auth/validate.js'

const KEEP_DAYS = 30

export function keyOf(v) {
  if (v == null || v === '') return null
  if (typeof v !== 'string' || !/^[\w-]{8,80}$/.test(v)) throw new HttpError(400, 'Invalid key.')
  return v
}

/** Run fn() once for this key. fn returns a plain object; { repeated: true } is added when it had already been done. */
export async function once(c, userId, key, kind, fn) {
  if (!key) return fn()
  await c.query("select pg_advisory_xact_lock(hashtext('once:' || $1 || ':' || $2))", [userId, key])
  const { rows: [had] } = await c.query('select kind, answer, undone_at from saved_requests where user_id = $1 and key = $2', [userId, key])
  if (had) {
    if (had.kind !== kind) throw new HttpError(409, 'That key was used for something else.')
    if (had.undone_at) throw new HttpError(409, 'That was saved and then undone. Check the list and try again.')
    return { ...had.answer, repeated: true }
  }
  const answer = await fn()
  await c.query('insert into saved_requests (user_id, key, kind, answer) values ($1, $2, $3, $4)', [userId, key, kind, JSON.stringify(answer)])
  await c.query(`delete from saved_requests where user_id = $1 and created_at < now() - interval '${KEEP_DAYS} days'`, [userId])
  return answer
}
