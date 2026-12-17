import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Router } from 'express'
import { createApp } from '../app.js'
import { all, groups, validateRegistry } from '../agent/tools/registry.js'

const exclusions = {
  '/.well-known': 'Signing key discovery',
  '/api/health': 'Infrastructure health',
  '/api/auth': 'Sign-in, passwords, OAuth and account access',
  '/api/admin': 'Account administration',
  '/api/billing': 'Plans and tokens',
  '/api/test-clock': 'Testing account only',
  '/api/stripe': 'Events from Stripe',
  '/api/legal': 'A person accepting the terms themselves',
  '/api/export': 'A file for the owner’s own computer',
  '/api/agent': 'Chat and memory UI transport',
  '/api/onboarding/logo': 'A picture picked from the owner’s own computer',
  '/api/import': 'Spreadsheets picked from the owner’s own computer, checked on their own page before anything is added',
}
const mounts = ['/api', '/api/onboarding', '/api/auth', '/api/auth/oauth', '/api/admin', '/api/billing', '/api/test-clock', '/api/stripe', '/api/legal', '/api/export']
const normalize = (route) => route.replace(/:[\w]+/g, ':param').replace(/\/$/, '')
const excluded = (route) => Object.keys(exclusions).some((path) => route === path || route.startsWith(`${path}/`))

function routes(stack, root = '') {
  return stack.flatMap((layer) => {
    if (layer.route) {
      return Object.keys(layer.route.methods).filter((method) => layer.route.methods[method])
        .map((method) => `${method.toUpperCase()} ${normalize(root + layer.route.path)}`)
    }
    if (!layer.handle.stack) return []
    const mount = mounts.find((path) => layer.matchers.some((match) => match(`${path}/probe`)?.path === path))
    assert.ok(mount, 'An API router has a new mount. Add its base path to the route inventory.')
    return routes(layer.handle.stack, root + mount)
  })
}

test('every Express API route has a tool or an intentional exclusion', () => {
  const testClock = { router: Router().get('/', () => {}).post('/', () => {}), onTestDay: (_req, _res, next) => next() }
  const actual = new Set(routes(createApp({ testClock }).router.stack))
  const covered = new Set(all.flatMap((spec) => spec.covers.map(normalize)))
  const missing = [...actual].filter((route) => !covered.has(route) && !excluded(route.slice(route.indexOf(' ') + 1)))
  assert.deepEqual(missing, [], 'App routes without an assistant tool')
  assert.deepEqual([...covered].filter((route) => !actual.has(route)), [], 'Tool routes missing from the app')
  assert.deepEqual([...covered].filter((route) => excluded(route.slice(route.indexOf(' ') + 1))), [], 'Excluded routes with an assistant tool')
  assert.equal(groups.length, 20)
  assert.ok(groups.every(({ count }) => count > 0))
  assert.equal(validateRegistry(all), all)
})
