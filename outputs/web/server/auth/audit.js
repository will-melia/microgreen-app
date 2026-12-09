import { pool } from '../db.js'

/** Best-effort security event log. Never include passwords or tokens in meta. */
export async function audit(event, { req, userId = null, meta = null, client = pool } = {}) {
  try {
    await client.query(
      'insert into audit_log (user_id, event, ip, user_agent, meta) values ($1,$2,$3,$4,$5)',
      [userId, event, req?.ip ?? null, req?.get?.('user-agent')?.slice(0, 300) ?? null, meta]
    )
  } catch (e) {
    console.error('audit failed:', e.message)
  }
}
