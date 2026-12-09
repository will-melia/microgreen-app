import { useEffect, useRef, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import Costs from './Costs.jsx'
import Crops from './Crops.jsx'
import Customers from './Customers.jsx'
import Dashboard from './Dashboard.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import FarmProfile from './FarmProfile.jsx'
import FarmWeek from './FarmWeek.jsx'
import Forecast from './Forecast.jsx'
import Gate from './Gate.jsx'
import Grow from './Grow.jsx'
import Orders from './Orders.jsx'
import Packing from './Packing.jsx'
import Paper from './Paper.jsx'
import Products from './Products.jsx'
import Sales from './Sales.jsx'
import SeedBatches from './SeedBatches.jsx'
import Settings from './Settings.jsx'
import TrayLog from './TrayLog.jsx'
import { api } from './auth.jsx'
import { preloadAll, useResource } from './data.jsx'
import { PageHead } from './ui.jsx'
import './App.css'
import './Pages.css'

// Every page is bundled up front (no lazy loading) and every page's data is preloaded after sign-in (data.jsx), so moving between
// pages is a client-side route change that shows its content immediately: no page reload, no spinner, no waiting.
const PAGES = [
  ['/', 'Home', true],
  ['/tray-log', 'Tray log'],
  ['/orders', 'Orders'],
  ['/packing', 'Packing'],
  ['/sales', 'Sales'],
  ['/forecast', 'Forecast'],
  ['/seed-batches', 'Seed batches'],
  ['/customers', 'Customers'],
  ['/products', 'Products'],
  ['/costs', 'Costs'],
  ['/crops', 'Crops'],
  ['/growing', 'Planting guide'],
]

function ScrollTop() {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])
  return null
}

const Legacy = ({ title, sub, children }) => (
  <div className="dash"><PageHead title={title} sub={sub} /><section className="card grow-card">{children}</section></div>
)

const initials = (name) => (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

// Avatar button in the top bar. Opens a small menu holding Farm profile and Sign out.
function AccountMenu({ user, signOut }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)
  const navigate = useNavigate()
  const onProfile = useLocation().pathname === '/farm-profile'
  useEffect(() => {
    if (!open) return
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('.avatar')?.focus() } }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div className="avatar-wrap" ref={box}>
      <button className={`plain avatar${onProfile ? ' on' : ''}`} aria-label="Account menu" aria-haspopup="menu" aria-expanded={open} title={user.displayName} onClick={() => setOpen(!open)}>
        {initials(user.displayName)}
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-who">{user.displayName}</div>
          <button className="plain menu-item" role="menuitem" onClick={() => { setOpen(false); navigate('/farm-profile') }}>Farm profile</button>
          <button className="plain menu-item" role="menuitem" onClick={() => { setOpen(false); signOut() }}>Sign out</button>
        </div>
      )}
    </div>
  )
}

function Shell({ user, signOut, reloadUser }) {
  const profile = useResource('/api/onboarding', () => api('/api/onboarding')).data
  const farm = profile?.farm
  const navigate = useNavigate()
  const { pathname } = useLocation()
  // A new account has no farm details yet: take it to its profile page once, instead of a setup wizard.
  useEffect(() => { if (profile && !profile.farm && pathname === '/') navigate('/farm-profile', { replace: true }) }, [profile, pathname, navigate])
  useEffect(() => { preloadAll() }, [])

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-in">
          <div className="brand"><span className="brand-mark" aria-hidden="true" />{farm?.name || 'Microgreen App'}</div>
          <div className="account">
            <NavLink to="/farm-week" className="plain textbtn">Farm week</NavLink>
            <NavLink to="/settings" className="plain textbtn">Settings</NavLink>
            <AccountMenu user={user} signOut={signOut} />
          </div>
          <nav aria-label="Main">
            {PAGES.map(([to, label, end]) => (
              <NavLink key={to} to={to} end={end} className={({ isActive }) => `plain navlink${isActive ? ' on' : ''}`}>{label}</NavLink>
            ))}
          </nav>
        </div>
      </header>
      <main className="page">
        <ScrollTop />
        <ErrorBoundary key={pathname}>
        <Routes>
          <Route path="/" element={<Dashboard user={user} />} />
          <Route path="/tray-log" element={<TrayLog />} />
          <Route path="/orders" element={<Orders />} />
          <Route path="/orders/:id/invoice" element={<Paper kind="invoice" />} />
          <Route path="/orders/:id/delivery-note" element={<Paper kind="note" />} />
          <Route path="/packing" element={<Packing />} />
          <Route path="/sales" element={<Sales />} />
          <Route path="/forecast" element={<Forecast />} />
          <Route path="/seed-batches" element={<SeedBatches />} />
          <Route path="/customers" element={<Customers />} />
          <Route path="/products" element={<Legacy title="Products" sub="What you sell, and what goes in one unit."><Products /></Legacy>} />
          <Route path="/costs" element={<Costs />} />
          <Route path="/crops" element={<Legacy title="Crops" sub="The shared catalogue plus your own crops."><Crops /></Legacy>} />
          <Route path="/growing" element={<Legacy title="Planting guide" sub="Your sowing notes per crop, and your logged yields."><Grow /></Legacy>} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/farm-week" element={<FarmWeek />} />
          <Route path="/farm-profile" element={<FarmProfile onSaved={reloadUser} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </ErrorBoundary>
      </main>
    </div>
  )
}

export default function App() {
  return <Gate>{(ctx) => <Shell {...ctx} />}</Gate>
}
