import { timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import cookieParser from 'cookie-parser'
import express from 'express'
import helmet from 'helmet'
import { config } from './config.js'
import { pool } from './db.js'
import { jwks } from './auth/keys.js'
import { errorHandler } from './auth/middleware.js'
import { router as authRouter } from './auth/routes.js'
import { adminRouter } from './auth/admin.js'
import { oauthRouter } from './auth/oauth.js'
import { saving } from './automatic.js'
import { router as forecastRouter } from './planting-forecast/routes.js'
import { afterForecastInput } from './planting-forecast/store.js'
import { router as growRouter } from './grow.js'
import { router as onboardingRouter } from './onboarding.js'
import { router as settingsRouter } from './settings.js'
import { router as daysRouter } from './days.js'
import { router as cropsRouter } from './crops.js'
import { router as costsRouter } from './costs.js'
import { router as salesRouter } from './sales.js'
import { router as productsRouter } from './products.js'
import { router as ordersRouter } from './orders.js'
import { router as moveOrderRouter } from './moveorder.js'
import { router as packingRouter } from './packing.js'
import { router as reportsRouter } from './reports.js'
import { router as experimentsRouter } from './experiments.js'
import { router as savesRouter } from './saves.js'
import { router as breaksRouter } from './breakroutes.js'
import { router as shopsRouter } from './shops.js'
import { router as billingRouter } from './billing.js'
import { router as stripeRouter } from './stripe-webhook.js'
import { router as legalRouter } from './legal.js'
import { router as exportRouter } from './export.js'
import { router as agentRouter } from './agent/chat.js'
import { router as memoryRouter } from './agent/memory/routes.js'
import { router as importRouter, uploadBody } from './import/routes.js'

const DIST = fileURLToPath(new URL('../dist/', import.meta.url))
/** The built pages, from the same address as the API. File names in assets/ change with their contents, so they keep for a year. */
function serveWeb(app, dir = DIST) {
  if (!existsSync(`${dir}index.html`)) throw new Error('No built pages in dist/. Run: npm run build')
  if (config.basePath && !readFileSync(`${dir}index.html`, 'utf8').includes(`"${config.basePath}/assets/`)) {
    throw new Error(`The pages in dist/ were built for another address. Run: BASE_PATH=${config.basePath}/ npm run build`)
  }
  // a file from before the last update is simply gone: say so, rather than answering with the page
  app.use('/assets', express.static(`${dir}assets`, { immutable: true, maxAge: '1y' }), (_req, res) => res.status(404).end())
  app.use(express.static(dir, { index: false }))
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    res.set('cache-control', 'no-cache').sendFile('index.html', { root: dir })        // every other address is a page of the app
  })
}

export function createApp({ testClock } = {}) {
  const app = express()
  if (config.trustProxy) app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? Number(config.trustProxy) : config.trustProxy)
  app.disable('x-powered-by')
  // Behind the farm website, every visitor would look like the website's own servers, and share one sign-in limit.
  // The website says who the visitor really is; it is believed only with the secret the two share.
  if (config.proxySecret) {
    const secret = Buffer.from(config.proxySecret)
    app.use((req, _res, next) => {
      const sent = Buffer.from(req.get('x-proxy-secret') ?? '')
      const ip = req.get('x-visitor-ip')
      if (ip && sent.length === secret.length && timingSafeEqual(sent, secret)) Object.defineProperty(req, 'ip', { value: ip, configurable: true })
      next()
    })
  }
  // As one page of a bigger website, requests arrive as /tracker/...: take the prefix off so everything below sees its usual address.
  const base = config.basePath
  if (base) app.use((req, _res, next) => {
    if (req.url === base || req.url.startsWith(`${base}/`) || req.url.startsWith(`${base}?`)) {
      const rest = req.url.slice(base.length)
      req.url = req.originalUrl = rest.startsWith('/') ? rest : `/${rest}`
    }
    next()
  })
  // blob: is how a picked logo is read in the browser before it is shrunk
  app.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'blob:'] } } }))
  app.use('/api/stripe', stripeRouter)   // first: it reads the raw body
  app.use('/api/agent/memory', express.json({ limit: '100kb' }))   // a memory page can hold 20,000 letters; this parser runs first, so the 20kb one below skips these
  app.use('/api/onboarding/logo', express.json({ limit: '400kb' }))   // a picture, for the same reason
  app.post('/api/import', uploadBody)                                             // whole spreadsheets; skips the 20kb one below
  app.use(express.json({ limit: '20kb' }))
  app.use(cookieParser())

  app.get('/.well-known/jwks.json', (_req, res) => res.json(jwks))
  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('select 1')
      res.json({ ok: true })
    } catch {
      res.status(500).json({ ok: false, error: 'Database unavailable.' })
    }
  })

  app.use(saving)
  app.use(afterForecastInput)
  if (testClock) {
    app.use('/api', testClock.onTestDay)
    app.use('/api/test-clock', testClock.router)
  }
  app.use('/api/auth/oauth', oauthRouter)
  app.use('/api/auth', authRouter)
  app.use('/api/admin', adminRouter)
  app.use('/api/onboarding', onboardingRouter)
  app.use('/api/billing', billingRouter)
  app.use('/api/legal', legalRouter)
  app.use('/api/export', exportRouter)
  // Everything below needs a signed-in user and runs its queries as that user (req.db, row-level security).
  // (reports before sales: /rota/week must win over /rota/:id)
  for (const r of [settingsRouter, daysRouter, cropsRouter, growRouter, costsRouter, reportsRouter, forecastRouter, salesRouter, productsRouter, ordersRouter, moveOrderRouter, packingRouter, experimentsRouter, savesRouter, breaksRouter, shopsRouter, agentRouter, memoryRouter, importRouter]) {
    app.use('/api', r)
  }
  app.use('/api', (_req, res) => res.status(404).json({ ok: false, error: 'Not found.' }))
  if (config.serveWeb) serveWeb(app)
  app.use(errorHandler)
  return app
}
