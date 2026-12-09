import { useEffect } from 'react'
import { AuthProvider, useAuth } from './auth.jsx'
import { clearData, resetPreload } from './data.jsx'
import AuthScreens from './AuthScreens.jsx'

function Inner({ children }) {
  const { user, signOut: rawSignOut, reloadUser } = useAuth()
  // forget every cached number when nobody is signed in, so the next person never sees the last person's data (data.jsx)
  useEffect(() => { if (user === null) { clearData(); resetPreload() } }, [user])
  const signOut = async () => { await rawSignOut(); clearData(); resetPreload() }
  if (user === undefined) return <p style={{ fontFamily: 'system-ui', margin: '4rem auto', textAlign: 'center' }}>Loading…</p>
  if (!user) return <AuthScreens />
  return typeof children === 'function' ? children({ user, signOut, reloadUser }) : children
}

/** Renders children only for signed-in users. Children may be a function receiving { user, signOut, reloadUser }. */
export default function Gate({ children }) {
  return <AuthProvider><Inner>{children}</Inner></AuthProvider>
}
