import { useEffect } from 'react'
import { AuthProvider, useAuth } from './auth.jsx'
import { clearData, resetPreload } from './data.jsx'
import AuthScreens from './AuthScreens.jsx'

function Inner({ children }) {
  const { user, offline, signOut: rawSignOut, reloadUser } = useAuth()
  // forget every cached number when nobody is signed in, so the next person never sees the last person's data (data.jsx)
  useEffect(() => { if (user === null) { clearData(); resetPreload() } }, [user])
  const signOut = async () => {
    await rawSignOut(); clearData(); resetPreload()
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('agent-chat-')) sessionStorage.removeItem(k)      // the assistant's chats go too
  }
  if (user === undefined) return <div className="door" role="status" aria-label="Loading">{offline && <div className="door-in"><h2>Can't reach your farm right now</h2><p>Trying again by itself every few seconds.</p></div>}</div>
  if (!user) return <AuthScreens />
  return typeof children === 'function' ? children({ user, signOut, reloadUser }) : children
}

/** Renders children only for signed-in users. Children may be a function receiving { user, signOut, reloadUser }. */
export default function Gate({ children }) {
  return <AuthProvider><Inner>{children}</Inner></AuthProvider>
}
