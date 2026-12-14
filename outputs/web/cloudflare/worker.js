// The app on Cloudflare: this Worker runs the same Docker image as anywhere else, in one Cloudflare Container, and
// passes every request to it. The farm website hands /tracker to this Worker (see DEPLOY.md). Settings and secrets
// given to the Worker are given to the app unchanged.
import { DurableObject } from 'cloudflare:workers'

const PORT = 3001
const IDLE_MS = 60 * 60_000        // asleep after an hour with nobody using it; the next visit wakes it in a few seconds
const START_TRIES = 300            // 200 ms apart: a start runs the database updates first, so allow a minute

export class Tracker extends DurableObject {
  async fetch(request) {
    if (!this.ctx.container.running) this.ready = undefined
    this.ready ??= this.start()
    try {
      await this.ready
    } catch (e) {
      this.ready = undefined
      console.error('The app did not start:', e)
      return new Response('The tracker is starting up. Please try again in a moment.', { status: 503, headers: { 'retry-after': '10' } })
    }
    const url = new URL(request.url)
    url.protocol = 'http:'
    url.host = 'container'
    return this.ctx.container.getTcpPort(PORT).fetch(new Request(url, request))
  }

  async start() {
    const container = this.ctx.container
    if (!container.running) {
      const env = Object.fromEntries(Object.entries(this.env).filter(([, v]) => typeof v === 'string'))
      container.start({ env, enableInternet: true })     // it reaches the database, email, the assistant and Stripe
      this.ctx.waitUntil(container.monitor().catch((e) => console.error('The app stopped:', e)))
    }
    await container.setInactivityTimeout(IDLE_MS)
    const port = container.getTcpPort(PORT)
    for (let i = 0; i < START_TRIES; i++) {
      try {
        const r = await port.fetch('http://container/api/health', { signal: AbortSignal.timeout(2000) })
        await r.body?.cancel()
        if (r.ok) return
      } catch { /* not listening yet */ }
      await scheduler.wait(200)
    }
    throw new Error('no answer from /api/health')
  }
}

const app = (env) => env.TRACKER.getByName('tracker')     // one copy: the app keeps some things in memory

export default {
  fetch(request, env) {
    const headers = new Headers(request.headers)
    const ip = request.headers.get('cf-connecting-ip')
    if (ip) headers.set('x-forwarded-for', ip)           // the visitor's real address, not one they typed themselves
    return app(env).fetch(new Request(request, { headers }))
  },
  // once a day, wake it, so the daily clean-up runs even if nobody has visited
  async scheduled(_event, env) {
    await app(env).fetch('http://tracker/api/health')
  },
}
