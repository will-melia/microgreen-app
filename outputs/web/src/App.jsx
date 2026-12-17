import { useEffect, useMemo, useState } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import Icon from './art/icons.jsx'
import Adding from './Adding.jsx'
import Account from './Account.jsx'
import Billing from './Billing.jsx'
import PlanBanner, { BILLING } from './PlanBanner.jsx'
import { LegalPages, TermsGate } from './Legal.jsx'
import Agent from './Agent.jsx'
import Costs from './Costs.jsx'
import Crops from './Crops.jsx'
import Customers, { Prospects } from './Customers.jsx'
import ErrorBoundary from './ErrorBoundary.jsx'
import Gate from './Gate.jsx'
import History from './History.jsx'
import Import from './Import.jsx'
import Home from './Home.jsx'
import Memory from './Memory.jsx'
import Money, { Owed } from './Money.jsx'
import Orders, { AllOrders } from './Orders.jsx'
import Pack from './Pack.jsx'
import Paper from './Paper.jsx'
import Products from './Products.jsx'
import Seed from './Seed.jsx'
import SeedRecord from './SeedRecord.jsx'
import Setup from './Setup.jsx'
import Standing from './Standing.jsx'
import TestClock from './TestClock.jsx'
import Today from './Today.jsx'
import Trays, { ToSow } from './Trays.jsx'
import Trials from './Trials.jsx'
import { Add } from './nav.jsx'
import { keys, load, preloadAll, useForecastUpdates, useResource } from './data.jsx'
import { Messages, Sheet } from './kit.jsx'
import { setCurrency } from './lib.js'

// Nine places, one for each thing you think about. Everything is bundled and its data preloaded after sign-in, so moving between them is instant.
const PLACES = [
  ['/', 'Home', 'house'], ['/today', 'Today', 'today'], ['/trays', 'Trays', 'trays'], ['/orders', 'Orders', 'orders'], ['/customers', 'Customers', 'customers'],
  ['/products', 'Products', 'products'], ['/crops', 'Crops', 'crops'], ['/money', 'Money', 'money'], ['/setup', 'Setup', 'setup'], ['/memory', 'Memory', 'note'],
]
const MORE = PLACES.filter(([to]) => !['/', '/today', '/orders'].includes(to))        // what the phone's bottom bar has no room for
const OLD = { '/tray-log': '/trays', '/packing': '/orders/pack', '/sales': '/money', '/forecast': '/trays/to-sow', '/seed-batches': '/trays/seed', '/costs': '/money/costs', '/growing': '/crops', '/trials': '/crops/trials', '/settings': '/setup', '/farm-week': '/setup', '/farm-profile': '/setup' }

function Shell({ user, signOut, reloadUser }) {
  useForecastUpdates(user.id)
  const me = useResource(keys.me).data
  const currency = useResource(keys.settings).data?.settings.currency
  setCurrency(currency ?? 'GBP')
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [adding, setAdding] = useState(null)
  const [menu, setMenu] = useState(false)
  const add = useMemo(() => (what, props) => setAdding({ what: what ?? 'choose', props, n: Date.now() }), [])
  // A new account has no farm details yet: take it to Setup once, instead of a wizard.
  useEffect(() => { if (me && !me.farm && pathname === '/') navigate('/setup', { replace: true }) }, [me, pathname, navigate])
  useEffect(() => { preloadAll() }, [])
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])
  useEffect(() => { load(BILLING) }, [pathname])                    // the trial counters, as they are now
  const on = (to) => (to === '/' ? pathname === '/' : pathname.startsWith(to))

  return (
    <Add.Provider value={add}>
      <div className="shell">
        <nav className="rail noprint" aria-label="Main">
          <button type="button" className="add" onClick={() => add()}><Icon name="plus" />Add</button>
          {PLACES.slice(0, 8).map(([to, label, icon]) => <NavLink key={to} to={to} className={on(to) ? 'on' : ''}><Icon name={icon} />{label}</NavLink>)}
          <span className="gap" />
          <NavLink to="/memory" className={on('/memory') ? 'on' : ''}><Icon name="note" />Memory</NavLink>
          <NavLink to="/setup" className={on('/setup') ? 'on' : ''}><Icon name="setup" />Setup</NavLink>
        </nav>
        <main className="page">
          <PlanBanner />
          <ErrorBoundary key={pathname}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/today" element={<Today user={user} />} />
              <Route path="/trays" element={<Trays />} />
              <Route path="/trays/to-sow" element={<ToSow />} />
              <Route path="/trays/history" element={<History />} />
              <Route path="/trays/seed" element={<Seed />} />
              <Route path="/trays/seed/record" element={<SeedRecord />} />
              <Route path="/orders" element={<Orders />} />
              <Route path="/orders/pack" element={<Pack />} />
              <Route path="/orders/standing" element={<Standing />} />
              <Route path="/orders/all" element={<AllOrders />} />
              <Route path="/orders/:id/invoice" element={<Paper kind="invoice" />} />
              <Route path="/orders/:id/delivery-note" element={<Paper kind="note" />} />
              <Route path="/customers" element={<Customers />} />
              <Route path="/customers/prospects" element={<Prospects />} />
              <Route path="/products" element={<Products />} />
              <Route path="/crops" element={<Crops />} />
              <Route path="/crops/trials" element={<Trials />} />
              <Route path="/money" element={<Money />} />
              <Route path="/money/owed" element={<Owed />} />
              <Route path="/money/costs" element={<Costs />} />
              <Route path="/setup/import" element={<Import />} />
              <Route path="/setup" element={<Setup user={user} signOut={signOut} reloadUser={reloadUser} />} />
              <Route path="/memory" element={<Memory />} />
              <Route path="/setup/billing" element={<Billing signOut={signOut} />} />
              <Route path="/:old" element={<Old />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </ErrorBoundary>
        </main>
        <nav className="bar noprint" aria-label="Main">
          {PLACES.slice(0, 2).map(([to, label, icon]) => <NavLink key={to} to={to} className={on(to) ? 'on' : ''}><Icon name={icon} />{label}</NavLink>)}
          <button type="button" className="add" onClick={() => add()}><Icon name="plus" />Add</button>
          <NavLink to="/orders" className={on('/orders') ? 'on' : ''}><Icon name="orders" />Orders</NavLink>
          <button type="button" className={MORE.some(([to]) => on(to)) ? 'on' : ''} onClick={() => setMenu(true)}><Icon name="more" />More</button>
        </nav>
      </div>
      {menu && (
        <Sheet title="Go to" onClose={() => setMenu(false)}>
          <div className="tiles places">{MORE.map(([to, label, icon]) => <button key={to} type="button" className="tile tile-hit" onClick={() => { setMenu(false); navigate(to) }}><Icon name={icon} size={34} /><b>{label}</b></button>)}</div>
        </Sheet>
      )}
      {adding && <Adding key={adding.n} what={adding.what} props={adding.props} onClose={() => setAdding(null)} go={add} />}
      <Agent />
      <Messages />
    </Add.Provider>
  )
}

/** Bookmarks from before the redesign still work. */
function Old() {
  const { old } = useParams()
  return <Navigate to={OLD[`/${old}`] ?? '/'} replace />
}

/** A subscription that has ended leaves billing and the data download; the rest waits until it is paid. */
function Plan({ signOut, children }) {
  const { data, loading } = useResource(BILLING)
  if (loading) return <div className="door" role="status" aria-label="Loading" />
  if (data && data.access === false) return <main className="page"><Billing signOut={signOut} /><Account /></main>
  return children
}

export default function App() {
  const { pathname } = useLocation()
  if (pathname === '/legal' || pathname.startsWith('/legal/')) return <LegalPages />          // readable without signing in
  return <Gate>{(ctx) => <TermsGate><Plan signOut={ctx.signOut}><TestClock><Shell {...ctx} /></TestClock></Plan></TermsGate>}</Gate>
}
