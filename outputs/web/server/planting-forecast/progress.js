import { EventEmitter } from 'node:events'
import { todayIso } from '../dates.js'

// Workers and the chat run in this API process. Track individual attempts so
// another tab checking the cache cannot replace a running model's progress.
const jobs = new Map()
const queued = new Set()
const changes = new EventEmitter()
const revisions = new Map()
const failedAttempts = new Map()
let sequence = 0

function changed(uid) {
  changes.emit(uid)
}

// The assistant holds the automatic run back while it is still making changes, so they are forecast together, once.
const held = new Set()
export const holdForecast = (uid) => { held.add(uid) }
export const releaseForecast = (uid) => { held.delete(uid) }
export const forecastHeld = (uid) => held.has(uid)

export function markQueued(uid, value) {
  if (value) {
    queued.add(uid)
    revisions.set(uid, ++sequence)
  } else queued.delete(uid)
  changed(uid)
}

export function startForecast(uid) {
  const attempts = jobs.get(uid) ?? new Set()
  const job = { phase: 'preparing', started_at: new Date().toISOString() }
  attempts.add(job)
  jobs.set(uid, attempts)
  changed(uid)
  return {
    update(fields) {
      Object.assign(job, fields)
      changed(uid)
    },
    finish(state) {
      // Infrastructure failures can interrupt the transaction before a failed
      // run can be recorded. Never describe an older saved answer as new.
      if (state === 'error') failedAttempts.set(uid, new Date().toISOString())
      else if (state !== 'updating') failedAttempts.delete(uid)
      attempts.delete(job)
      if (!attempts.size) jobs.delete(uid)
      changed(uid)
    },
  }
}

export function progressFor(uid) {
  const attempts = [...(jobs.get(uid) ?? [])]
  const job = attempts.find((j) => j.phase !== 'preparing') ?? attempts[0]
  if (job) return { ...job, follow_up_queued: queued.has(uid) }
  return queued.has(uid) ? { phase: 'queued' } : null
}

export const forecastRunning = (uid) => jobs.has(uid)
export const forecastUpdating = (uid) => Boolean(progressFor(uid))

// No evidence building, sowing snapshots or model calls on the polling path.
export async function forecastStatus(db, uid, today = todayIso()) {
  const { rows: [row] } = await db.query(`
    select coalesce((select forecast_enabled from user_settings where user_id=$1),false) as enabled,
      r.id as run_id, r.created_at as finished_at, r.through::text, r.failed,
      r.evidence->'run_stats' as last_run,
      (select created_at from planting_forecast_runs where user_id=$1 and not failed and as_of <= $2
        order by as_of desc, id desc limit 1) as last_updated
    from (values (1)) seed left join lateral
      (select id, created_at, through, failed, evidence from planting_forecast_runs
       where user_id=$1 and as_of <= $2 order by as_of desc, id desc limit 1) r on true`, [uid, today])
  // Tool results go through slim(), which serialises plain objects, not Date.
  row.finished_at = row.finished_at?.toISOString() ?? null
  row.last_updated = row.last_updated?.toISOString() ?? null
  const interrupted = failedAttempts.get(uid)
  if (interrupted && (!row.finished_at || row.finished_at < interrupted)) {
    row.failed = true
    row.finished_at = interrupted
    row.last_run = null
    row.interrupted = true
  }
  const progress = progressFor(uid)
  const state = !row.enabled ? 'off' : row.failed ? 'unavailable' : row.run_id ? 'ready' : 'pending'
  return { ...row, state, progress, updating: !!progress, revision: revisions.get(uid) ?? 0 }
}

function activity(p) {
  if (p.phase === 'queued') return 'Forecast queued'
  if (p.phase === 'checking') return 'Checking forecast against the latest records'
  if (p.phase === 'saving') return 'Saving predictions'
  if (p.phase === 'predicting') return `Forecast · ${p.completed} of ${p.total} customers checked${p.failed ? ` · ${p.failed} failed` : ''}`
  return 'Preparing forecast'
}

// Stream changes and a keepalive during long individual predictions. Stop
// listening on disconnect, without cancelling work shared with other pages.
export function waitForForecast(uid, tag = () => {}, signal) {
  releaseForecast(uid)      // someone is waiting for the answer, so it cannot be held back any longer
  if (!forecastUpdating(uid) || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    function finish() {
      clearInterval(timer)
      changes.off(uid, notify)
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    function notify() {
      const p = progressFor(uid)
      if (!p) return finish()
      tag(activity(p))
    }
    const timer = setInterval(notify, 8000)
    changes.on(uid, notify)
    signal?.addEventListener('abort', finish, { once: true })
    notify()
  })
}
