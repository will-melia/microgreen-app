// Acceptance of the terms, privacy notice and data processing agreement. Mounted at /api/legal.
import { Router } from 'express'
import { pool } from './db.js'
import { noStore, requireAuth } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { LEGAL_VERSION } from '../shared/legal.js'

export const router = Router()
router.use(noStore, requireAuth)

/** true / false for an active account, null when there is no such account. The people who run the app are never asked. */
async function accepted(userId) {
  const { rows: [r] } = await pool.query(
    `select u.role in ('owner', 'admin') or exists (select 1 from legal_acceptances a where a.user_id = u.id and a.version = $2) as accepted
       from users u where u.id = $1 and u.status = 'active'`, [userId, LEGAL_VERSION])
  return r ? r.accepted : null
}

/** Has this user accepted the current terms? */
export const hasAccepted = async (userId) => (await accepted(userId)) === true

router.get('/acceptance', async (req, res) => {
  const yes = await accepted(req.auth.userId)
  if (yes === null) throw new HttpError(401, 'Invalid or expired token.')
  res.json({ ok: true, version: LEGAL_VERSION, accepted: yes })
})

router.post('/acceptance', async (req, res) => {
  if (req.body?.accept !== true) throw new HttpError(400, 'Tick the box to accept the terms.')
  if (await accepted(req.auth.userId) === null) throw new HttpError(401, 'Invalid or expired token.')
  // accepting the same version again keeps the first date
  await pool.query('insert into legal_acceptances (user_id, version) values ($1, $2) on conflict do nothing', [req.auth.userId, LEGAL_VERSION])
  res.json({ ok: true, version: LEGAL_VERSION, accepted: true })
})
