export class ApiRefusal extends Error {}

export function callApi(req) {
  const address = req.socket.localAddress || '127.0.0.1'
  const ip = address.startsWith('::ffff:') ? address.slice(7) : address
  const base = `http://${ip.includes(':') ? `[${ip}]` : ip}:${req.socket.localPort}`
  const authorization = req.get('authorization')
  return async (method, path, { query = {}, body } = {}) => {
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || !/^\/api\/[a-z\d/-]+$/i.test(path) || path.includes('//')) {
      throw new Error('That is not an app route.')
    }
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''))
    const json = body === undefined ? undefined : JSON.stringify(body)
    if (json && Buffer.byteLength(json) > 20 * 1024) throw new ApiRefusal('That batch is too large. Split it into smaller batches.')
    const response = await fetch(`${base}${path}${qs.size ? `?${qs}` : ''}`, {
      method, headers: { authorization, ...(json ? { 'content-type': 'application/json' } : {}) }, body: json,
      redirect: 'error', signal: AbortSignal.timeout(20_000),
    })
    const result = await response.json()
    if (!response.ok || result.ok === false) {
      const message = result.error || `The app could not do that (${response.status}).`
      if (response.status < 500) throw new ApiRefusal(message)
      throw new Error(message)
    }
    return result
  }
}
