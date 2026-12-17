import test from 'node:test'
import assert from 'node:assert/strict'
import { habit, nextDue, parseItems, priceItems } from '../import/pattern.js'
import { addDays } from '../dates.js'

const items = (text) => parseItems(text)
// Fridays counted back from 11 December 2026; 0 = that day
const friday = (n) => addDays('2026-12-11', -7 * n)
const visits = (weeks, basket = '1x Large mix', amount = 10) => weeks.map((n, i) => ({ date: friday(n), amount, items: items(Array.isArray(basket) ? basket[i] : basket) }))
const open = new Set(Array.from({ length: 12 }, (_, n) => addDays(friday(n), -4)))
const END = '2026-12-17'

test('a packing line is read as quantities of things', () => {
  assert.deepEqual(items('2x Medium mix + 1 x Small mix'), [{ name: 'Medium mix', qty: 2 }, { name: 'Small mix', qty: 1 }])
  assert.deepEqual(items('Large mix x3; Coriander'), [{ name: 'Large mix', qty: 3 }, { name: 'Coriander', qty: 1 }])
  assert.deepEqual(items('0x Medium mix'), [])
})

test('sharing out a total never changes it', () => {
  for (const [total, basket] of [[17.58, '1x Large mix + 1x Medium herb'], [10, '3x Small mix'], [23.08, '4x Medium mix + 3x Small mix']]) {
    const { lines, rest } = priceItems(total, items(basket), () => null)
    assert.equal(Math.round((lines.reduce((a, l) => a + l.qty * l.each, 0) + rest) * 10_000), Math.round(total * 10_000))
  }
})

test('the same thing on the same day is a standing order, a changing basket is not', () => {
  const weekly = habit(visits([4, 3, 2, 1, 0]), open, END)
  assert.equal(weekly.every, 7)
  assert.equal(weekly.weekday, 5)
  assert.equal(weekly.state, 'steady')
  assert.equal(nextDue(weekly, '2026-12-17'), '2026-12-18')
  assert.equal(habit(visits([4, 3, 2, 1, 0], ['6x Large mix', '2x Large mix', '9x Large mix', '4x Large mix', '5x Large mix']), open, END).state, 'varies')
})

test('fortnightly, stopped and now-and-then customers are told apart', () => {
  const two = habit(visits([6, 4, 2, 0]), open, END)
  assert.equal(two.every, 14)
  assert.equal(nextDue(two, '2026-12-17'), '2026-12-25')
  assert.equal(habit(visits([8, 7, 6, 5, 4]), open, END).state, 'stopped')
  assert.equal(habit(visits([11, 10, 9, 6, 0]), open, END), null)
})

test('a week the farm was shut is not held against anyone', () => {
  const shut = new Set(open)
  shut.delete(addDays(friday(2), -4))
  assert.equal(habit(visits([5, 4, 3, 1, 0]), shut, END).every, 7)
})
