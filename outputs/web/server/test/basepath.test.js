// The app as one page of a bigger website: APP_ORIGIN=https://example.com/tracker.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.APP_ORIGIN = 'https://farm.example/tracker/'
process.env.PROXY_SECRET = 'shared-with-the-website'
const { setup, teardown, mkUser, url: baseUrl } = await import('./helpers.js')
const { config } = await import('../config.js')

test.before(setup)
test.after(teardown)

test('the address splits into the origin browsers send, the path, and the whole for links', () => {
  assert.deepEqual([config.appOrigin, config.basePath, config.appUrl], ['https://farm.example', '/tracker', 'https://farm.example/tracker'])
})

test('requests under /tracker are answered, and so are ones without it', async () => {
  for (const path of ['/tracker/api/health', '/api/health']) {
    const r = await fetch(`${baseUrl()}${path}`)
    assert.deepEqual([r.status, (await r.json()).ok], [200, true], path)
  }
  assert.equal((await fetch(`${baseUrl()}/trackers/api/health`)).status, 404)   // only the whole word
})

test('a signed-in request works under /tracker, with the plain origin accepted', async () => {
  const u = await mkUser('base')
  const r = await fetch(`${baseUrl()}/tracker/api/settings`, { headers: { authorization: `Bearer ${u.token}`, origin: 'https://farm.example' } })
  assert.equal(r.status, 200)
})

test('the session cookie is limited to the app’s own path', async () => {
  const { setRefreshCookie } = await import('../auth/sessions.js')
  let options
  setRefreshCookie({ cookie: (_n, _v, o) => { options = o } }, 'x', new Date())
  assert.equal(options.path, '/tracker/api/auth')
})

test('the website’s word about the visitor’s address is believed only with the shared secret', async () => {
  const { createApp } = await import('../app.js')
  const express = (await import('express')).default
  const outer = express()
  const inner = createApp()
  const seen = []
  outer.use((req, res, next) => { res.on('finish', () => seen.push(req.ip)); next() }, inner)
  const server = outer.listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  const at = `http://127.0.0.1:${server.address().port}/api/health`
  await fetch(at, { headers: { 'x-visitor-ip': '203.0.113.9', 'x-proxy-secret': 'shared-with-the-website' } })
  await fetch(at, { headers: { 'x-visitor-ip': '203.0.113.9', 'x-proxy-secret': 'a-guess' } })
  server.close()
  assert.equal(seen[0], '203.0.113.9')
  assert.notEqual(seen[1], '203.0.113.9')
})
