import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { setup, teardown, mkUser, as, call } from './helpers.js'
import { candidates, dailyExamples } from '../agent/examples.js'
import { userDb } from '../db.js'
import { todayIso } from '../dates.js'

before(setup)
after(teardown)

const day = '2026-12-12'
const empty = { plans: [], reminders: [] }
const order = { status: 'confirmed', item: 'o1', seen: '1 peas', lines: [{}], customer: 'Cafe' }
const packing = { days: [{ date: day, orders: [order] }] }
const forecast = { items: [{ crop_name: 'Radish', sow_by: day, trays_to_sow: 4 }] }

test('short questions reflect real outstanding work and exclude completed jobs', () => {
  const tasks = candidates(day, packing, { days: [{ date: day, items: [{ crop_name: 'Peas', suggested: 2 }] }] }, forecast, { items: [{ days_overdue: 4 }] }, empty)
  assert.deepEqual(tasks.map(t => t.text), ['Cut Peas today?', 'Sow Radish today?', 'Pack for Cafe?', '1 drop today?', 'Who’s overdue?'])
  const done = { days: [{ date: day, orders: [order], ticks: [{ item: 'o1', seen: '1 peas' }] }] }
  assert.deepEqual(candidates(day, done, {}, {}, {}, empty).map(t => t.topic), ['deliver'])
  const closed = { days: [{ date: day, orders: ['delivered', 'cancelled'].map(status => ({ status })) }] }
  assert.deepEqual(candidates(day, closed, {}, {}, {}, empty).map(t => t.topic), ['review'])
})

test('concurrent opens share one ranking per user per day, live checks drop completed tasks', async () => {
  const a = await mkUser('a'), b = await mkUser('b')
  let calls = 0
  let packed = false
  const get = async path => ({ '/api/packing': packed ? {} : packing, '/api/forecast': forecast }[path] ?? {})
  const select = async () => { calls++; return ['sow', 'unknown', 'sow', 'pack'] }
  const pick = (user, date = day) => dailyExamples(userDb(user.id), get, date, null, select)
  await Promise.all([pick(a), pick(a)])
  const hints = await pick(a)
  assert.deepEqual(hints.map(h => h.topic), ['sow', 'pack', 'deliver'])
  assert.equal(calls, 1)
  assert.equal((await as(b).q('select * from agent_examples')).length, 0)
  await pick(b)
  await pick(a, '2026-12-13')
  assert.equal(calls, 3)
  packed = true
  assert.deepEqual((await pick(a)).map(h => h.topic), ['sow'])
  assert.equal(calls, 3)
  const offline = await dailyExamples(userDb(b.id), get, '2026-12-13', null, async () => { throw new Error('offline') })
  assert.equal(offline[0].topic, 'sow')
})

test('the authenticated route includes only this farm’s reminders', async () => {
  const a = await mkUser('reminder'), b = await mkUser('quiet')
  const today = todayIso()
  await as(a).q('insert into agent_reminders(user_id, text, starts_on, ends_on) values ($1,$2,$3,$3)', [a.id, 'Check seeds', today])
  for (const user of [a,b]) {
    const result = await call(user, 'GET', '/api/agent/examples')
    assert.equal(result.status, 200, JSON.stringify(result))
    assert.equal(result.hints[0].topic, user === a ? 'remind' : 'review')
    assert.equal(result.day, today)
  }
})
