// Bringing a farm's spreadsheets in: upload, let the assistant read them (with what it said streamed back), then load.
//   POST   /api/import            { files: [{ name, data: base64 }] }  -> { id, sheets }
//   GET    /api/import            the latest upload, so the page can be left and come back to
//   POST   /api/import/:id/read   { message? } -> NDJSON: { activity } ... then { done: { summary, report, ready } } or { error }
//   POST   /api/import/:id/load   save it -> { report }
//   DELETE /api/import/:id
import express, { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { config } from '../config.js'
import { noStore, requireAuth, scoped } from '../auth/middleware.js'
import { HttpError } from '../auth/validate.js'
import { id as idOf, text } from '../input.js'
import { readFiles } from './read.js'
import { runPlan } from './load.js'
import { readSheets } from './agent.js'

export const router = Router()
router.use('/import', noStore, scoped)

/** Files are far bigger than anything else the app is sent: only a signed-in person gets to send this much. */
export const uploadBody = [requireAuth, express.json({ limit: '15mb' })]

const limit = rateLimit({
  windowMs: 60 * 60_000, limit: 20, skip: () => !config.rateLimit,
  keyGenerator: (req) => req.auth?.userId ?? 'anon', validate: { keyGeneratorIpFallback: false },
  handler: (_req, res) => res.status(429).json({ ok: false, error: 'Too many uploads for now. Try again in an hour.' }),
})

const view = (r) => r && ({ id: r.id, files: r.files, status: r.status, summary: r.summary, report: r.report })

async function mine(req) {
  const { rows: [r] } = await req.db.query('select * from imports where id = $1 and user_id = $2', [idOf(req.params.id), req.auth.userId])
  if (!r) throw new HttpError(404, 'That upload is not here any more.')
  return r
}

router.get('/import', async (req, res) => {
  const { rows: [r] } = await req.db.query('select id, files, status, summary, report from imports where user_id = $1 order by id desc limit 1', [req.auth.userId])
  res.json({ ok: true, upload: view(r) ?? null })
})

router.post('/import', limit, async (req, res) => {
  const sheets = await readFiles(req.body?.files)
  const files = [...new Set(sheets.map((s) => s.file))]
  const r = await req.db.tx(async (c) => {
    await c.query("delete from imports where user_id = $1 and status <> 'loaded'", [req.auth.userId])          // one upload in hand at a time
    return (await c.query('insert into imports (user_id, files, sheets) values ($1,$2,$3) returning id', [req.auth.userId, files, JSON.stringify(sheets)])).rows[0]
  })
  res.status(201).json({ ok: true, id: r.id, sheets: sheets.map((s) => ({ name: s.name, file: s.file, rows: s.rows.length })) })
})

const busy = new Set()
async function alone(userId, fn) {
  if (busy.has(userId)) throw new HttpError(409, 'Still working on your upload. Give it a minute.')
  busy.add(userId)
  try { return await fn() } finally { busy.delete(userId) }
}

router.post('/import/:id/read', limit, async (req, res) => {
  const up = await mine(req)
  if (up.status === 'loaded' || !up.sheets) throw new HttpError(409, 'That upload has already been added. Upload the file again to re-read it.')
  const message = text(req.body?.message, 'Your note', 4000)
  await alone(req.auth.userId, async () => {
    const ctl = new AbortController()
    res.on('close', () => { if (!res.writableEnded) ctl.abort() })
    res.set({ 'content-type': 'application/x-ndjson; charset=utf-8', 'x-accel-buffering': 'no', 'cache-control': 'no-store, no-transform' })
    const emit = (event) => { if (!res.destroyed) res.write(JSON.stringify(event) + '\n') }
    const beat = setInterval(() => emit({}), 15_000)            // so nothing in between gives up on a quiet line
    try {
      const out = await readSheets({
        db: req.db, userId: req.auth.userId, sheets: up.sheets, signal: ctl.signal, message,
        previous: up.plan && { plan: up.plan, summary: up.summary, report: up.report }, tag: (activity) => emit({ activity }),
      })
      await req.db.query("update imports set plan = $3, report = $4, summary = $5, status = 'planned' where id = $1 and user_id = $2",
        [up.id, req.auth.userId, JSON.stringify(out.plan), JSON.stringify(out.report), out.summary])
      emit({ done: { summary: out.summary, report: out.report, ready: out.ready } })
    } catch (e) {
      if (!(e instanceof HttpError)) console.error('import:', e)
      emit({ error: e instanceof HttpError ? e.message : 'Something went wrong reading those sheets. Nothing was saved.' })
    } finally {
      clearInterval(beat)
      res.end()
    }
  })
})

router.post('/import/:id/load', async (req, res) => {
  await alone(req.auth.userId, async () => {
    const up = await mine(req)
    if (up.status === 'loaded') throw new HttpError(409, 'These are already added.')
    if (!up.plan || !up.sheets) throw new HttpError(409, 'Let me read the files first.')
    const report = await runPlan(req.db, req.auth.userId, up.plan, up.sheets, { commit: true })
    if (!report.loaded) throw new HttpError(409, 'Something in the files or your records has changed since the preview. Read them again. Nothing was saved.')
    // the cells have done their job: they are not kept
    await req.db.query("update imports set report = $3, sheets = null, status = 'loaded' where id = $1 and user_id = $2", [up.id, req.auth.userId, JSON.stringify(report)])
    res.json({ ok: true, report })
  })
})

router.delete('/import/:id', async (req, res) => {
  await req.db.query('delete from imports where id = $1 and user_id = $2', [idOf(req.params.id), req.auth.userId])
  res.json({ ok: true })
})
