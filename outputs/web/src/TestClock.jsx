// Learns the test day of the account that is testing (see server/testclock.js) before anything is drawn. The day slider has been taken out.
import { useEffect, useState } from 'react'
import { api } from './auth.jsx'
import { setTestDays } from './lib.js'

/** Wraps the app: learns this account's day before anything is drawn. */
export default function TestClock({ children }) {
  const [clock, setClock] = useState(null)
  useEffect(() => {
    let on = true
    api('/api/test-clock').catch(() => null).then((r) => {
      if (!on) return
      setTestDays(r?.enabled ? r.days : 0)
      setClock(r ?? {})
    })
    return () => { on = false }
  }, [])
  if (!clock) return <div className="door" role="status" aria-label="Loading" />
  return (
    <>
      {children}
      {/* the day slider (<Control>) is switched off; the chosen day, if any, still applies */}
    </>
  )
}
