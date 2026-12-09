import { useEffect, useState } from 'react'
import Crops from './Crops.jsx'
import Gate from './Gate.jsx'
import Grow from './Grow.jsx'

function Home() {
  const [status, setStatus] = useState(null)

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then(setStatus)
      .catch((e) => setStatus({ ok: false, error: e.message }))
  }, [])

  return (
    <main style={{ fontFamily: 'system-ui', maxWidth: 960, margin: '3rem auto', padding: '0 1rem' }}>
      <h1>Microgreen App</h1>
      <h2>Database</h2>
      {!status && <p>Connecting…</p>}
      {status?.ok && <p>✅ Server and database are up.</p>}
      {status && !status.ok && <p>❌ {status.error}</p>}
      <Crops />
      <h2>My growing</h2>
      <Grow />
    </main>
  )
}

export default function App() {
  return <Gate><Home /></Gate>
}
