// How the assistant reads the farm: through the app's own API, as the person asking, exactly as the pages do.
// So it sees what they would see (their farm only, under row-level security), with the same catch-up, the same
// "today" (the test day included) and the same numbers. Nothing here writes: only GET.

/** reader(req) -> get(path, query?) that resolves to the route's JSON, or throws an Error with the route's own plain-English message. */
export function reader(req) {
  // back to this same server, on the address and port the question came in on
  const a = req.socket.localAddress || '127.0.0.1'
  const ip = a.startsWith('::ffff:') ? a.slice(7) : a
  const base = `http://${ip.includes(':') ? `[${ip}]` : ip}:${req.socket.localPort}`
  const auth = req.get('authorization')
  const cache = new Map()                                     // one question can ask for the same thing twice
  return (path, query = {}) => {
    if (!path.startsWith('/api/')) throw new Error('not an API path')
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]))
    const url = `${base}${path}${qs.size ? `?${qs}` : ''}`
    if (!cache.has(url)) {
      cache.set(url, (async () => {
        const r = await fetch(url, { headers: { authorization: auth }, signal: AbortSignal.timeout(20_000) })
        const d = await r.json().catch(() => ({}))
        if (!r.ok || d.ok === false) throw new Error(d.error || `That could not be read (${r.status}).`)
        return d
      })())
    }
    return cache.get(url)
  }
}
