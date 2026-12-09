import { useState } from 'react'
import { AuthProvider, useAuth } from './auth.jsx'
import Onboarding from './Onboarding.jsx'
import AuthScreens from './AuthScreens.jsx'

function Inner({ children }) {
  const { user, signOut, reloadUser } = useAuth()
  const [editing, setEditing] = useState(false)
  if (user === undefined) return <p style={{ fontFamily: 'system-ui', margin: '4rem auto', textAlign: 'center' }}>Loading…</p>
  if (!user) return <AuthScreens />
  // TESTING: floating sign-out on every signed-in page (onboarding included). Remove when no longer needed.
  const testLogout = (
    <button onClick={signOut} style={{ position: 'fixed', top: 8, right: 8, zIndex: 1000, padding: '4px 10px', background: '#fff', border: '1px solid #999', borderRadius: 4, cursor: 'pointer' }}>
      Sign out
    </button>
  )
  if (!user.onboarded || editing) {
    return <>{testLogout}<Onboarding firstTime={!user.onboarded} onDone={async () => { await reloadUser(); setEditing(false) }} onCancel={() => setEditing(false)} /></>
  }
  return (
    <>
      <div style={{ fontFamily: 'system-ui', display: 'flex', justifyContent: 'flex-end', gap: '1rem', padding: '.5rem 100px .5rem 1rem' }}>
        <span>{user.displayName} ({user.role})</span>
        <button onClick={() => setEditing(true)}>Farm profile</button>
      </div>
      {testLogout}
      {children}
    </>
  )
}

/** Renders children only for signed-in users. */
export default function Gate({ children }) {
  return <AuthProvider><Inner>{children}</Inner></AuthProvider>
}
