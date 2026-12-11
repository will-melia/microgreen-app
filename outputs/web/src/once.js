import { write } from './data.jsx'

// A one-press save that is safe to press again. Each save carries a key the server remembers (server/once.js). Until the server has answered,
// pressing the same thing again sends the same key, so a lost reply or a double press can never save it twice.
const waiting = new Map()          // what was asked -> its key, until it is known to be saved
const running = new Map()          // what is on its way right now
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * `what` is what you are doing (the same press gives the same text). `body` is what is sent: `what` plus what the screen was showing, which changes
 * after a refresh and so must not be part of the key. Resolves to the answer with its `key` (for Undo) and `repeated` when it had been saved already.
 */
export function saveOnce(path, what, body = what) {
  const sig = `${path}|${JSON.stringify(what)}`
  if (running.has(sig)) return running.get(sig)
  const key = waiting.get(sig) ?? newKey()
  waiting.set(sig, key)
  const p = write(path, { body: { ...body, key } })
    .then((r) => { waiting.delete(sig); return { ...r, key } })
    .finally(() => running.delete(sig))
  running.set(sig, p)
  return p
}

export const undoSave = (key) => write('/api/undo', { body: { key } })
