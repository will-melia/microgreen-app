import { useEffect, useState } from 'react'
import { ProductArt } from './art/art.jsx'
import { useAuth } from './auth.jsx'
import { APP_NAME } from '../shared/app.js'
import { Err } from './kit.jsx'
import { at } from './base.js'

const ERRORS = {
  not_invited: 'That Google account has not been invited. Ask an owner for an invitation.',
  oauth_denied: 'Google sign-in was cancelled.',
  oauth_disabled: 'Google sign-in is not set up.',
}

// Opens in a new tab, so nothing typed into the form (or the invitation link) is lost.
const Doc = ({ to, children }) => <a href={at(`/legal/${to}`)} target="_blank" rel="noopener">{children}</a>

function Agree() {
  return <p className="muted"><small>By creating an account you agree to our <Doc to="terms">Terms of use</Doc> and <Doc to="data-processing">Data processing agreement</Doc>. Our <Doc to="privacy">Privacy notice</Doc> explains how we use your information.</small></p>
}

function Field({ label, ...p }) {
  return <label className="field"><span>{label}</span><input type="text" {...p} /></label>
}

// Password input with a show/hide toggle (also keeps browsers' password managers working).
function PasswordField({ label, ...p }) {
  const [show, setShow] = useState(false)
  return (
    <label className="field"><span>{label}</span>
      <span className="with-suffix"><input {...p} type={show ? 'text' : 'password'} /><button type="button" className="peek" onClick={() => setShow(!show)} aria-pressed={show} aria-label={show ? 'Hide password' : 'Show password'}>{show ? 'Hide' : 'Show'}</button></span>
    </label>
  )
}

export default function AuthScreens() {
  const auth = useAuth()
  const [mode, setMode] = useState(auth.link.invite ? 'invite' : auth.link.reset ? 'reset' : 'signin')
  const [msg, setMsg] = useState(auth.link.verify ? { ok: 'Confirming your email…' } : auth.link.error ? { err: ERRORS[auth.link.error] || 'Sign-in failed. Please try again.' } : null)
  const [busy, setBusy] = useState(false)
  const [cfg, setCfg] = useState({ google: false, registration: false, emailSignup: true })
  useEffect(() => { fetch(at('/api/auth/oauth/providers')).then((r) => r.json()).then((d) => d.ok && setCfg(d)).catch(() => {}) }, [])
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
    <main className="door"><div className="door-in">
      <header><ProductArt size={72} /><h1>{APP_NAME}</h1></header>
      <p className="beta"><span className="tag">Beta · early version</span></p>
      <Err msg={msg?.err} />
      {msg?.ok && <p className="say" role="status">{msg.ok}</p>}

      {mode === 'signin' && (
        <form noValidate onSubmit={submit((f) => auth.signIn(f.email, f.password))} className="form">
          <Field label="Email" name="email" type="email" autoComplete="username" required />
          <PasswordField label="Password" name="password" autoComplete="current-password" required />
          <button className="btn primary full" disabled={busy}>Sign in</button>
          {cfg.google && <a className="btn full" href={at('/api/auth/oauth/google/start')}>Sign in with Google</a>}
          {cfg.registration && cfg.emailSignup && <button type="button" className="textlink" onClick={() => { setMode('register'); setMsg(null) }}>Create an account</button>}
          {cfg.registration && !cfg.emailSignup && cfg.google && <>
            <p className="muted"><small>New here? Sign in with Google to start a free account.</small></p>
            <Agree />
          </>}
          {cfg.emailSignup && <button type="button" className="textlink" onClick={() => { setMode('forgot'); setMsg(null) }}>Forgot password?</button>}
        </form>
      )}

      {mode === 'register' && (
        <form noValidate onSubmit={submit(async (f) => {
          const r = await auth.register({ email: f.email, displayName: f.name, phone: f.phone, password: f.password })
          if (r.ok) { setMode('sent'); setMsg({ ok: r.message }); return null }
          return r
        })} className="form">
          <h2>Create an account</h2>
          <Field label="Your name" name="name" maxLength={80} required autoComplete="name" />
          <Field label="Email" name="email" type="email" autoComplete="username" required />
          <Field label="Mobile (optional, e.g. 07700 900123)" name="phone" type="tel" autoComplete="tel" />
          <PasswordField label="Password (12+ characters)" name="password" minLength={12} autoComplete="new-password" required />
          <Agree />
          <button className="btn primary full" disabled={busy}>Create account</button>
          {cfg.google && <a className="btn full" href={at('/api/auth/oauth/google/start')}>Sign up with Google</a>}
          <button type="button" className="textlink" onClick={() => { setMode('signin'); setMsg(null) }}>Already have an account? Sign in</button>
        </form>
      )}

      {mode === 'sent' && <button type="button" className="textlink" onClick={() => { setMode('signin'); setMsg(null) }}>Back to sign in</button>}

      {mode === 'forgot' && (
        <form noValidate onSubmit={submit(async (f) => { const r = await auth.forgot(f.email); setMsg({ ok: r.message || 'Check your email.' }); return null })} className="form">
          <Field label="Email" name="email" type="email" required />
          <button className="btn primary full" disabled={busy}>Send reset link</button>
          <button type="button" className="textlink" onClick={() => { setMode('signin') }}>Back to sign in</button>
        </form>
      )}

      {mode === 'invite' && (
        <form noValidate onSubmit={submit((f) => auth.acceptInvite(auth.link.invite, { displayName: f.name, phone: f.phone, password: f.password }))} className="form">
          <p>You have been invited. Set up your account.</p>
          <Field label="Your name" name="name" maxLength={80} required autoComplete="name" />
          <Field label="Mobile (optional, e.g. 07700 900123)" name="phone" type="tel" autoComplete="tel" />
          <PasswordField label="Password (12+ characters)" name="password" minLength={12} autoComplete="new-password" required />
          <Agree />
          <button className="btn primary full" disabled={busy}>Create account</button>
        </form>
      )}

      {mode === 'reset' && (
        <form noValidate onSubmit={submit(async (f) => {
          const r = await auth.reset(auth.link.reset, f.password)
          if (r.ok) { setMode('signin'); setMsg({ ok: 'Password updated. Please sign in.' }); return null }
          return r
        })} className="form">
          <PasswordField label="New password (12+ characters)" name="password" minLength={12} autoComplete="new-password" required />
          <button className="btn primary full" disabled={busy}>Set password</button>
        </form>
      )}

      <footer className="links"><small><a href={at('/legal/terms')}>Terms</a></small><small><a href={at('/legal/privacy')}>Privacy</a></small></footer>
    </div></main>
  )
}
