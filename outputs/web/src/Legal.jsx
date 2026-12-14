// The legal pages (/legal/...), open to anyone, and the gate that asks a signed-in person to accept the terms.
import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { api, useAuth } from './auth.jsx'
import { APP_NAME } from '../shared/app.js'
import Cookies from './legal/Cookies.jsx'
import DataProcessing from './legal/DataProcessing.jsx'
import Privacy from './legal/Privacy.jsx'
import TermsOfUse from './legal/TermsOfUse.jsx'
import { UPDATED, Who } from './legal/parts.jsx'
import './Legal.css'
import { at } from './base.js'

const PAGES = [
  { to: '/legal/terms', title: 'Terms of use', what: 'The rules, the price, the trial and cancelling.', Page: TermsOfUse },
  { to: '/legal/privacy', title: 'Privacy notice', what: 'What personal information we use, and your rights.', Page: Privacy },
  { to: '/legal/data-processing', title: 'Data processing agreement', what: 'How we look after your customers’ and staff’s information.', Page: DataProcessing },
  { to: '/legal/cookies', title: 'Cookies', what: 'What is stored in your browser.', Page: Cookies },
]

/** Everything under /legal. Needs a router, but nobody signed in. An unknown address shows the list. */
export function LegalPages() {
  const { pathname } = useLocation()
  const page = PAGES.find((p) => p.to === pathname.replace(/\/+$/, ''))
  const title = page?.title ?? 'Legal'

  useEffect(() => {
    const before = document.title
    document.title = `${title} · ${APP_NAME}`
    window.scrollTo(0, 0)
    return () => { document.title = before }
  }, [title])

  return (
    <div className="legal">
      <nav className="noprint" aria-label="Legal pages">
        <a href={at('/')} className="legal-home">{APP_NAME}</a>
        {PAGES.map((p) => <Link key={p.to} to={p.to} aria-current={p === page ? 'page' : undefined}>{p.title}</Link>)}
      </nav>
      <main>
        <header>
          <h1>{title}</h1>
          <p className="muted">{APP_NAME} · Last updated {UPDATED}</p>
        </header>
        {page ? <page.Page /> : (
          <>
            <ul className="legal-list">{PAGES.map((p) => <li key={p.to}><Link to={p.to}>{p.title}</Link><span>{p.what}</span></li>)}</ul>
            <Who />
          </>
        )}
        {page && <p className="noprint"><button type="button" className="btn" onClick={() => window.print()}>Print or save as PDF</button></p>}
      </main>
    </div>
  )
}

const Door = ({ children }) => <main className="door"><div className="door-in">{children}</div></main>
const NewTab = ({ to, children }) => <a href={at(to)} target="_blank" rel="noopener">{children}</a>

/** Shows the app once the signed-in person has accepted the current terms; until then, a short screen asking them to. */
export function TermsGate({ children }) {
  const { signOut } = useAuth()
  const [state, setState] = useState('checking')     // checking | ask | accepted | failed
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const check = useCallback(() => api('/api/legal/acceptance').catch(() => null)
    .then((d) => setState(d?.ok ? (d.accepted ? 'accepted' : 'ask') : 'failed')), [])
  useEffect(() => { check() }, [check])

  if (state === 'accepted') return children

  const out = <button type="button" className="textlink" onClick={() => signOut()}>Sign out</button>
  if (state === 'checking') return <Door><p role="status">Loading…</p></Door>
  if (state === 'failed') {
    return (
      <Door>
        <h2>We could not load your account</h2>
        <p role="alert">Check your connection, then try again.</p>
        <button type="button" className="btn primary full" onClick={() => { setState('checking'); check() }}>Try again</button>
        {out}
      </Door>
    )
  }

  const accept = async (e) => {
    e.preventDefault()
    setBusy(true); setError(null)
    const d = await api('/api/legal/acceptance', { method: 'POST', body: { accept: true } }).catch(() => null)
    setBusy(false)
    if (d?.ok) setState('accepted')
    else setError(d?.error || 'That did not save. Please try again.')
  }

  return (
    <Door>
      <h1>Before you carry on</h1>
      <p>Please read our terms. They were last updated on {UPDATED}.</p>
      <ul className="legal-gate-links">
        <li><NewTab to="/legal/terms">Terms of use</NewTab></li>
        <li><NewTab to="/legal/data-processing">Data processing agreement</NewTab></li>
        <li><NewTab to="/legal/privacy">Privacy notice</NewTab></li>
      </ul>
      <form className="form" onSubmit={accept}>
        <label className="legal-tick">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I agree to the terms of use and the data processing agreement for my business, and I have seen the privacy notice.</span>
        </label>
        {error && <p className="say bad" role="alert">{error}</p>}
        <button className="btn primary full" disabled={!agreed || busy}>Accept</button>
      </form>
      {out}
    </Door>
  )
}
