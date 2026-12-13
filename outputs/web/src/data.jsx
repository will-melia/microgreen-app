import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { api } from './auth.jsx'
import { addDays, isoToday } from './lib.js'

// One shared, in-memory cache for everything the pages show, so moving between pages never waits:
//   - the app preloads every page's data right after sign-in (see preloadAll), in parallel;
//   - a page asks for its data with useResource(): it gets what is cached AT ONCE and a fresh copy is fetched quietly behind it
//     (stale-while-revalidate), so numbers update without a spinner or a flash;
//   - after a change, write() refreshes the affected data in the background.
// The cache lives only in memory (like the access token) and is emptied on sign-out.

const store = new Map()          // key -> { data, error, at, fetcher }  (entries are replaced, never mutated, so React can compare them)
const listeners = new Set()
const inflight = new Map()
const FRESH_MS = 4000            // a copy younger than this is not fetched again when a page mounts

const emit = () => listeners.forEach((l) => l())
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l) }

/** Fetch `key` now (once at a time) and keep the result. Resolves to the entry. `fetcher` defaults to GET key. */
export function load(key, fetcher) {
  const prev = store.get(key)
  const fn = fetcher ?? prev?.fetcher ?? (() => api(key))
  if (inflight.has(key)) return inflight.get(key)
  const p = Promise.resolve()
    .then(fn)
    .then((r) => {
      // an API answer is { ok, ... }; a custom fetcher may return anything (ok === false means failed)
      const failed = r && r.ok === false
      store.set(key, { data: failed ? prev?.data : r, error: failed ? (r.error || 'Could not load.') : null, at: Date.now(), fetcher: fn })
    })
    .catch((e) => { store.set(key, { data: prev?.data, error: e.message || 'Could not load.', at: Date.now(), fetcher: fn }) })
    .finally(() => { inflight.delete(key); emit() })
  inflight.set(key, p)
  return p.then(() => store.get(key))
}

/** Read a resource. `data` is whatever is cached right now; `loading` is only true the very first time, before anything exists. */
export function useResource(key, fetcher) {
  const entry = useSyncExternalStore(subscribe, () => store.get(key))
  useEffect(() => {
    if (!key) return
    const e = store.get(key)
    if (!e || Date.now() - e.at > FRESH_MS) load(key, fetcher)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new fetcher function each render must not refetch
  }, [key])
  const refresh = useCallback(() => load(key, fetcher), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return { data: entry?.data, error: entry?.data === undefined ? entry?.error : null, loading: !entry, refresh }
}

/** Refresh every cached resource whose key starts with one of `prefixes` (all of them when none are given). */
export function invalidate(...prefixes) {
  const jobs = []
  for (const key of store.keys()) {
    if (prefixes.length && !prefixes.some((p) => key.startsWith(p))) continue
    // a copy already on its way may have left before the change was saved, so ask again once it lands
    jobs.push(inflight.has(key) ? inflight.get(key).then(() => load(key)) : load(key))
  }
  return Promise.all(jobs)
}

/**
 * Make a change (POST / PATCH / PUT / DELETE) and then refresh the data it affects in the background.
 * Resolves to the API answer. Throws Error(message) when the API says no, so a form can show the message.
 */
export async function write(path, { method = 'POST', body } = {}, refresh = []) {
  const r = await api(path, { method, body })
  if (!r.ok) throw new Error(r.error || 'Request failed.')
  if (method === 'DELETE') for (const key of store.keys()) if (key === path || key.startsWith(`${path}/`)) store.delete(key)   // it is gone: never ask for it again
  if (refresh.length) invalidate(...refresh)
  return r
}

/** What is cached for `key` right now, without fetching: what the screen is showing. */
export const peek = (key) => store.get(key)?.data

/** Forget everything (sign-out), so the next person on this browser never sees the last person's numbers. */
export function clearData() {
  store.clear()
  inflight.clear()
  emit()
}

export const keys = {
  me: '/api/onboarding',
  logo: '/api/onboarding/logo',
  crops: '/api/crops',
  customers: '/api/customers',
  customerSummary: '/api/customers/summary',
  products: '/api/products',
  oneOffs: '/api/products?one_off=true',
  productCosts: '/api/products/costs',
  rota: '/api/rota',
  orders: '/api/orders?lines=true',
  receivables: '/api/receivables',
  plantings: '/api/plantings',
  harvests: '/api/harvests',
  harvestPlan: '/api/harvest-plan',
  dayMoves: '/api/day-moves',
  breaks: '/api/breaks',
  discards: '/api/discards',
  yield: '/api/yield',
  guide: '/api/guide',
  seed: '/api/seed-batches',
  settings: '/api/settings',
  salesCustomers: '/api/sales/customers',
  salesWeekly: () => '/api/sales/weekly?money=1',
  profitWeeks: '/api/profit/weeks?weeks=13&home=1',
  perTray: '/api/costs/per-tray',
  costItems: '/api/costs/items',
  purchases: '/api/costs/purchases',
  recipes: '/api/costs/recipes',
  equipment: '/api/costs/equipment',
  overheads: '/api/costs/overheads',
  costSettings: '/api/costs/settings',
  trials: '/api/experiments',
  // six weeks of deliveries: far enough ahead that everything to sow this week is in it, however slow the crop
  plantingForecast: '/api/planting-forecast',
  forecast: () => `/api/forecast?from=${isoToday()}&to=${addDays(isoToday(), 41)}&details=1`,
}

// One watcher for the whole signed-in app, including pages that only consume
// the sowing plan. A run id catches even a run that finished between polls.
// A revision catches edits and settings changes that reuse an existing run.
export const forecastKeys = [keys.plantingForecast, '/api/forecast', keys.harvestPlan, '/api/reminders']

export function useForecastUpdates(userId) {
  useEffect(() => {
    let previous, timer, stopped = false, reading = false
    async function check() {
      if (stopped || reading || document.hidden) return
      reading = true
      clearTimeout(timer)
      try {
        const next = await api('/api/planting-forecast/status')
        if (!next.ok || stopped) return
        const changed = previous && (previous.run_id !== next.run_id || previous.state !== next.state
          || previous.revision !== next.revision || previous.updating !== next.updating)
        const entry = store.get(keys.plantingForecast)
        const forecast = entry?.data?.forecast
        const missed = forecast && !next.updating && !next.interrupted && !inflight.has(keys.plantingForecast)
          && (forecast.state !== next.state || (next.enabled && (forecast.run_id ?? null) !== next.run_id))
        if (changed || missed) {
          const inputsChanged = previous?.revision !== next.revision
          invalidate(...forecastKeys, ...(inputsChanged ? [keys.settings, '/api/orders', keys.breaks, keys.rota] : []))
        } else if (forecast && (next.updating || forecast.updating)) {
          // Only the small progress indicator changes between published runs.
          store.set(keys.plantingForecast, { ...entry, data: { ...entry.data, forecast: {
            ...forecast, updating: next.updating, progress: next.progress,
          } } })
          emit()
        }
        previous = next
      } catch { /* retry on reconnection */ }
      finally {
        reading = false
        if (!stopped) timer = setTimeout(check, previous?.updating ? 1200 : 4000)
      }
    }
    check()
    document.addEventListener('visibilitychange', check)
    window.addEventListener('online', check)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('online', check)
    }
  }, [userId])
}

export function forecastActivity(forecast) {
  const p = forecast?.progress
  if (p?.phase === 'queued') return 'Forecast queued.'
  if (p?.phase === 'predicting') return `Updating predictions · ${p.completed} of ${p.total} customers checked.`
  if (p?.phase === 'checking') return 'Checking the latest farm records…'
  if (p?.phase === 'saving') return 'Saving predictions…'
  return 'Updating predictions…'
}

// What a change can move, so every number on every page stays right without anyone pressing refresh.
const MONEY = ['/api/profit', '/api/sales', '/api/receivables', '/api/customers/summary']
export const CHANGES = {
  trays: ['/api/planting-forecast', '/api/plantings', '/api/harvests', '/api/discards', '/api/yield', '/api/forecast', '/api/harvest-plan', '/api/seed-batches', '/api/costs/per-tray', '/api/products/costs', '/api/profit', '/api/experiments'],
  orders: ['/api/planting-forecast', '/api/orders', '/api/shops', '/api/breaks', '/api/products?one_off', '/api/packing', '/api/forecast', '/api/harvest-plan', '/api/customers', ...MONEY],       // an order can make a prospect a customer
  standing: ['/api/planting-forecast', '/api/rota', '/api/customers', '/api/orders', '/api/packing', '/api/forecast', '/api/harvest-plan', '/api/settings', ...MONEY],
  products: ['/api/planting-forecast', '/api/products', '/api/orders', '/api/packing', '/api/forecast', '/api/harvest-plan', '/api/costs', ...MONEY],
  costs: ['/api/costs', '/api/products/costs', '/api/seed-batches', '/api/plantings', '/api/orders', ...MONEY],
  breaks: ['/api/planting-forecast', '/api/breaks', '/api/orders', '/api/packing', '/api/forecast', '/api/harvest-plan', '/api/plantings', '/api/harvests', '/api/customers', ...MONEY],
  days: ['/api/planting-forecast', '/api/day-moves', '/api/forecast', '/api/harvest-plan', '/api/plantings', '/api/harvests', '/api/settings', '/api/guide', '/api/rota', '/api/orders', '/api/packing', ...MONEY],
  crops: ['/api/planting-forecast', '/api/crops', '/api/guide', '/api/plantings', '/api/harvests', '/api/forecast', '/api/harvest-plan', '/api/costs', '/api/products', '/api/packing', '/api/orders', ...MONEY],
}

const preloadKeys = () => [keys.me, keys.logo, keys.crops, keys.settings, keys.orders, keys.forecast(), keys.harvestPlan, keys.dayMoves, keys.breaks, keys.plantings, keys.guide, keys.receivables, keys.customers, keys.products, keys.oneOffs,
  keys.rota, keys.seed, keys.yield, keys.harvests, keys.discards, keys.productCosts, keys.customerSummary, keys.salesCustomers, keys.salesWeekly(), keys.profitWeeks, keys.perTray,
  keys.costItems, keys.purchases, keys.recipes, keys.equipment, keys.overheads, keys.costSettings]

let preloaded = false
/** Load every page's data in parallel, once per sign-in. Pages that open before it finishes just show what has arrived. */
export function preloadAll() {
  if (preloaded) return
  preloaded = true
  preloadKeys().forEach((k) => load(k))
}
export const resetPreload = () => { preloaded = false }

/** One entry per crop and sowing day, however many times it was logged. `ids` are the sowings behind it; tray counts are added up. */
export function bySowing(plantings) {
  const m = new Map()
  for (const p of plantings) {
    const key = `${p.crop_id}|${String(p.sown_on).slice(0, 10)}|${p.auto_harvest}`
    const g = m.get(key)
    if (!g) { m.set(key, { ...p, key, ids: [p.id] }); continue }
    g.ids.push(p.id)
    for (const k of ['trays', 'trays_remaining', 'trays_harvested', 'trays_discarded', 'trays_unweighed']) g[k] += p[k]
  }
  return [...m.values()]
}
