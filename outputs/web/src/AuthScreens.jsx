import { useEffect, useState } from 'react'
import { useAuth } from './auth.jsx'

const box = { fontFamily: 'system-ui', maxWidth: 380, margin: '4rem auto', padding: '0 1rem', display: 'grid', gap: '.75rem' }
const ERRORS = {
  not_invited: 'That Google account has not been invited. Ask an owner for an invitation.',
  oauth_denied: 'Google sign-in was cancelled.',
  oauth_disabled: 'Google sign-in is not set up.',
}

function Field({ label, ...p }) {
  return <label style={{ display: 'grid', gap: 2 }}>{label}<input {...p} /></label>
}

// Password input with a show/hide toggle (also keeps browsers' password managers working).
function PasswordField({ label, ...p }) {
  const [show, setShow] = useState(false)
  return (
    <label style={{ display: 'grid', gap: 2 }}>{label}
      <span style={{ display: 'flex', gap: 6 }}>
        <input {...p} type={show ? 'text' : 'password'} style={{ flex: 1, minWidth: 0 }} />
        <button type="button" onClick={() => setShow(!show)} aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'}>
          {show ? 'Hide' : 'Show'}
        </button>
      </span>
    </label>
  )
}

export default function AuthScreens() {
  const auth = useAuth()
  const [mode, setMode] = useState(auth.link.invite ? 'invite' : auth.link.reset ? 'reset' : 'signin')
  const [msg, setMsg] = useState(auth.link.verify ? { ok: 'Confirming your email…' } : auth.link.error ? { err: ERRORS[auth.link.error] || 'Sign-in failed. Please try again.' } : null)
  const [busy, setBusy] = useState(false)
  const [cfg, setCfg] = useState({ google: false, registration: false })
  useEffect(() => { fetch('/api/auth/oauth/providers').then((r) => r.json()).then((d) => d.ok && setCfg(d)).catch(() => {}) }, [])
  // Landing from the emailed confirmation link: finish sign-up automatically.
  useEffect(() => {
    if (!auth.link.verify) return
    auth.verifyEmail(auth.link.verify).then((r) => { if (!r.ok) setMsg({ err: r.error }) })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const run = async (fn) => {
    setBusy(true); setMsg(null)
    try { const r = await fn(); if (r && !r.ok) setMsg({ err: r.error }); return r } finally { setBusy(false) }
  }
  const submit = (fn) => (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)); run(() => fn(f)) }

  return (
    <main style={box}>
      <h1>Microgreen App</h1>
      {msg?.err && <p role="alert" style={{ color: '#b00020' }}>{msg.err}</p>}
      {msg?.ok && <p role="status">{msg.ok}</p>}

      {mode === 'signin' && (
        <form noValidate onSubmit={submit((f) => auth.signIn(f.email, f.password))} style={{ display: 'grid', gap: '.75rem' }}>
          <Field label="Email" name="email" type="email" autoComplete="username" required />
          <PasswordField label="Password" name="password" autoComplete="current-password" required />
          <button disabled={busy}>Sign in</button>
          {cfg.google && <a href="/api/auth/oauth/google/start">Sign in with Google</a>}
          {cfg.registration && <a href="#" onClick={(e) => { e.preventDefault(); setMode('register'); setMsg(null) }}>Create an account</a>}
          <a href="#" onClick={(e) => { e.preventDefault(); setMode('forgot'); setMsg(null) }}>Forgot password?</a>
        </form>
      )}

      {mode === 'register' && (
        <form noValidate onSubmit={submit(async (f) => {
          const r = await auth.register({ email: f.email, displayName: f.name, phone: f.phone, password: f.password })
          if (r.ok) { setMode('sent'); setMsg({ ok: r.message }); return null }
          return r
        })} style={{ display: 'grid', gap: '.75rem' }}>
          <h2>Create an account</h2>
          <Field label="Your name" name="name" maxLength={80} required autoComplete="name" />
          <Field label="Email" name="email" type="email" autoComplete="username" required />
          <Field label="Mobile (optional, e.g. 07700 900123)" name="phone" type="tel" autoComplete="tel" />
          <PasswordField label="Password (12+ characters)" name="password" minLength={12} autoComplete="new-password" required />
          <button disabled={busy}>Create account</button>
          {cfg.google && <a href="/api/auth/oauth/google/start">Sign up with Google</a>}
          <a href="#" onClick={(e) => { e.preventDefault(); setMode('signin'); setMsg(null) }}>Already have an account? Sign in</a>
        </form>
      )}

      {mode === 'sent' && <a href="#" onClick={(e) => { e.preventDefault(); setMode('signin'); setMsg(null) }}>Back to sign in</a>}

      {mode === 'forgot' && (
        <form noValidate onSubmit={submit(async (f) => { const r = await auth.forgot(f.email); setMsg({ ok: r.message || 'Check your email.' }); return null })} style={{ display: 'grid', gap: '.75rem' }}>
          <Field label="Email" name="email" type="email" required />
          <button disabled={busy}>Send reset link</button>
          <a href="#" onClick={(e) => { e.preventDefault(); setMode('signin') }}>Back to sign in</a>
        </form>
      )}

      {mode === 'invite' && (
        <form noValidate onSubmit={submit((f) => auth.acceptInvite(auth.link.invite, { displayName: f.name, phone: f.phone, password: f.password }))} style={{ display: 'grid', gap: '.75rem' }}>
          <p>You have been invited. Set up your account.</p>
          <Field label="Your name" name="name" maxLength={80} required autoComplete="name" />
          <Field label="Mobile (optional, e.g. 07700 900123)" name="phone" type="tel" autoComplete="tel" />
          <PasswordField label="Password (12+ characters)" name="password" minLength={12} autoComplete="new-password" required />
          <button disabled={busy}>Create account</button>
        </form>
      )}

      {mode === 'reset' && (
        <form noValidate onSubmit={submit(async (f) => {
          const r = await auth.reset(auth.link.reset, f.password)
          if (r.ok) { setMode('signin'); setMsg({ ok: 'Password updated. Please sign in.' }); return null }
          return r
        })} style={{ display: 'grid', gap: '.75rem' }}>
          <PasswordField label="New password (12+ characters)" name="password" minLength={12} autoComplete="new-password" required />
          <button disabled={busy}>Set password</button>
        </form>
      )}
    </main>
  )
}
