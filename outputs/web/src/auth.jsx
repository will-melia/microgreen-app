import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'

// The access token lives only in memory (never localStorage), so XSS can't read a long-lived credential.
// The refresh token is an HttpOnly cookie the page can't see; reload => POST /refresh restores the session.
let accessToken = null
let refreshing = null

async function post(path, body) {
  const r = await fetch(`/api/auth${path}`, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
  })
  return { status: r.status, data: await r.json().catch(() => ({ ok: false, error: 'Unexpected response.' })) }
}

function refreshOnce() {
  refreshing ??= post('/refresh').then(({ data }) => {
    accessToken = data.ok ? data.accessToken : null
    return data.ok ? data : null
  }).finally(() => { refreshing = null })
  return refreshing
}

/** fetch() with the Bearer token; transparently refreshes once on 401. Returns parsed JSON. */
export async function api(path, { method = 'GET', body } = {}) {
  const go = () => fetch(path, {
    method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  let r = await go()
  if (r.status === 401 && (await refreshOnce())) r = await go()
  return r.json().catch(() => ({ ok: false, error: 'Unexpected response.' }))
}

const Ctx = createContext(null)
export const useAuth = () => useContext(Ctx)

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1))
  const out = { invite: p.get('invite'), reset: p.get('reset'), verify: p.get('verify'), error: p.get('auth_error') }
  if (out.invite || out.reset || out.verify || out.error) history.replaceState(null, '', location.pathname + location.search)   // scrub token from the URL bar/history
  return out
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined)         // undefined = still checking, null = signed out
  const [link] = useState(readHash)
  const timer = useRef()

  const adopt = useCallback(function adopt(data) {
    accessToken = data?.accessToken ?? null
    setUser(data?.user ?? null)
    clearTimeout(timer.current)
    if (data?.ok) timer.current = setTimeout(() => refreshOnce().then(adopt), Math.max(30, data.expiresIn - 60) * 1000)
  }, [])

  useEffect(() => { refreshOnce().then(adopt) }, [adopt])

  const value = {
    user, link,
    async signIn(email, password) { const { data } = await post('/login', { email, password }); if (data.ok) adopt(data); return data },
    async acceptInvite(token, f) { const { data } = await post('/invites/accept', { token, ...f }); if (data.ok) adopt(data); return data },
    async reloadUser() { const d = await api('/api/auth/me'); if (d.ok) setUser(d.user) },
    register: (f) => post('/register', f).then((r) => r.data),
    async verifyEmail(token) { const { data } = await post('/register/verify', { token }); if (data.ok) adopt(data); return data },
    async signOut() { await post('/logout'); adopt(null) },
    forgot: (email) => post('/password/forgot', { email }).then((r) => r.data),
    reset: (token, password) => post('/password/reset', { token, password }).then((r) => r.data),
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
