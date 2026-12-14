// The app as one page of a bigger website: APP_ORIGIN=https://example.com/tracker.
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.APP_ORIGIN = 'https://farm.example/tracker/'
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
