import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { api } from './auth.jsx'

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
    if (!prefixes.length || prefixes.some((p) => key.startsWith(p))) jobs.push(load(key))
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
  invalidate(...refresh)
  return r
}

/** Forget everything (sign-out), so the next person on this browser never sees the last person's numbers. */
export function clearData() {
  store.clear()
  inflight.clear()
  emit()
}

// What a page needs, so a link can warm it before the click and the shell can load everything up front.
const iso = (d) => d.toISOString().slice(0, 10)
const addDays = (d, n) => new Date(d.getTime() + n * 86400000)
export const keys = {
  crops: '/api/crops',
  customers: '/api/customers',
  prices: '/api/prices',
  packWeights: '/api/pack-weights',
  plantings: '/api/plantings',
  harvests: '/api/harvests',
  discards: '/api/discards',
  yield: '/api/yield',
  guide: '/api/guide',
  settings: '/api/settings',
  products: '/api/products',
  productCosts: '/api/products/costs',
  customerSummary: '/api/customers/summary',
  orders: '/api/orders?lines=true',
  receivables: '/api/receivables',
  salesCustomers: '/api/sales/customers',
  salesWeekly: () => '/api/sales/weekly?from=' + iso(addDays(new Date(), -(7 * 52))),
  perTray: '/api/costs/per-tray',
  costItems: '/api/costs/items?kind=consumable&archived=false',
  forecast: (days) => `/api/forecast?from=${iso(new Date())}&to=${iso(addDays(new Date(), days - 1))}`,
}

const preloadKeys = () => [keys.orders, keys.customers, keys.crops, keys.plantings, keys.harvests, keys.discards, keys.forecast(14), keys.forecast(28),
  keys.salesCustomers, keys.salesWeekly(), keys.receivables, keys.prices, keys.packWeights, keys.yield, keys.perTray, keys.settings,
  keys.products, keys.productCosts, keys.customerSummary, keys.guide, '/api/seed-batches', '/api/costs/items', keys.costItems, '/api/costs/settings']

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
    for (const k of ['trays', 'trays_remaining', 'trays_harvested', 'trays_discarded']) g[k] += p[k]
  }
  return [...m.values()]
}
