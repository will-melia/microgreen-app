import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { setup, teardown, mkUser, mkCatalogueCrop, call, as } from './helpers.js'
import { todayIso } from '../dates.js'

before(setup)
after(teardown)

const today = todayIso()
const rows = async (u, crop) => as(u).q('select id, trays, seed_g_per_tray::float8 as seed, medium, notes, seed_batch_id from plantings where user_id = $1 and crop_id = $2 order by id', [u.id, crop])
const key = () => `test-${Math.random().toString(36).slice(2)}-${Date.now()}`

test('all sown: a failure on the second crop saves nothing, and a repeated press saves once', async () => {
  const u = await mkUser('sow')
  const a = await mkCatalogueCrop('saves-radish'), b = await mkCatalogueCrop('saves-pea')

  const bad = await call(u, 'POST', '/api/sow', { key: key(), rows: [{ crop_id: a, groups: [{ trays: 10 }] }, { crop_id: 99999999, groups: [{ trays: 2 }] }] })
  assert.equal(bad.status, 400)
  assert.equal((await rows(u, a)).length, 0, 'the first crop is not left half saved')

  const body = { key: key(), rows: [{ crop_id: a, expect_sown: 0, groups: [{ trays: 10 }] }, { crop_id: b, expect_sown: 0, groups: [{ trays: 5 }] }] }
  const first = await call(u, 'POST', '/api/sow', body)
  assert.equal(first.status, 201, first.error)
  const again = await call(u, 'POST', '/api/sow', body)
  assert.equal(again.status, 200)
  assert.equal(again.repeated, true)
  assert.deepEqual((await rows(u, a)).map((p) => p.trays), [10])
  assert.deepEqual((await rows(u, b)).map((p) => p.trays), [5])

  // two requests at the very same moment
  const twin = { key: key(), rows: [{ crop_id: a, groups: [{ trays: 3 }] }] }
  await Promise.all([call(u, 'POST', '/api/sow', twin), call(u, 'POST', '/api/sow', twin)])
  assert.deepEqual((await rows(u, a)).map((p) => p.trays), [13])
})

test('all sown: another phone logged one of the crops first, so nothing is added and the screen is told why', async () => {
  const u = await mkUser('sow2')
  const a = await mkCatalogueCrop('saves-radish'), b = await mkCatalogueCrop('saves-pea')
  await call(u, 'POST', '/api/plantings', { crop_id: b, trays: 5 })                 // the other phone
  const r = await call(u, 'POST', '/api/sow', { key: key(), rows: [{ crop_id: a, expect_sown: 0, groups: [{ trays: 10 }] }, { crop_id: b, expect_sown: 0, groups: [{ trays: 5 }] }] })
  assert.equal(r.status, 409)
  assert.match(r.error, /Nothing was saved/)
  assert.equal((await rows(u, a)).length, 0)
  assert.deepEqual((await rows(u, b)).map((p) => p.trays), [5])
})

test('groups of one crop are kept apart, each with its own bag and rate, and each bag is charged', async () => {
  const u = await mkUser('groups')
  const crop = await mkCatalogueCrop('saves-radish')
  const bag = async (ref) => (await call(u, 'POST', '/api/seed-batches', { batch_ref: ref, crop_id: crop, crop_name: 'Radish', bought_g: 1000, cost: 20, tracking: 'tracking', seed_g_per_tray: 30 })).id
  const one = await bag('Bag one'), two = await bag('Bag two')

  const r = await call(u, 'POST', '/api/sow', { key: key(), rows: [{ crop_id: crop, groups: [
    { label: 'Usual', trays: 10 },
    { label: '40 g seed', trays: 5, seed_g_per_tray: 40, seed_batch_id: two, medium: 'Coir', notes: 'trial rate' },
  ], trial: { title: 'Radish: 40 g seed', variable: 'Seed weight' } }] })
  assert.equal(r.status, 201, r.error)
  const p = await rows(u, crop)
  assert.deepEqual(p.map((x) => [x.trays, x.seed, x.seed_batch_id, x.medium, x.notes]), [[10, 30, one, null, null], [5, 40, two, 'Coir', 'trial rate']])
  const bags = (await call(u, 'GET', '/api/seed-batches')).batches
  assert.equal(bags.find((x) => x.id === one).left_g, 1000 - 300)
  assert.equal(bags.find((x) => x.id === two).left_g, 1000 - 200)
  const arms = await as(u).q('select variant, trays from experiment_trays where user_id = $1 order by id', [u.id])
  assert.deepEqual(arms.map((a) => [a.variant, a.trays]), [['Usual', 10], ['40 g seed', 5]])

  // an ordinary tap with nothing filled in is the same as before: it joins the usual sowing
  await call(u, 'POST', '/api/sow', { key: key(), rows: [{ crop_id: crop, groups: [{ trays: 2 }] }] })
  assert.deepEqual((await rows(u, crop)).map((x) => x.trays), [12, 5])
})

test('undo takes back exactly that save, and refuses once trays have been used', async () => {
  const u = await mkUser('undo')
  const crop = await mkCatalogueCrop('saves-radish')
  await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 4 })
  const k = key()
  await call(u, 'POST', '/api/sow', { key: k, rows: [{ crop_id: crop, groups: [{ trays: 6 }, { trays: 2, notes: 'top shelf' }] }] })
  assert.equal((await call(u, 'POST', '/api/undo', { key: k })).status, 200)
  assert.deepEqual((await rows(u, crop)).map((x) => x.trays), [4])
  assert.equal((await call(u, 'POST', '/api/undo', { key: k })).status, 200, 'pressing undo twice is harmless')
  assert.deepEqual((await rows(u, crop)).map((x) => x.trays), [4])

  const k2 = key()
  await call(u, 'POST', '/api/sow', { key: k2, rows: [{ crop_id: crop, groups: [{ trays: 3 }] }] })
  const [p] = await rows(u, crop)
  await call(u, 'POST', '/api/harvests', { planting_id: p.id, trays: 7 })
  const refused = await call(u, 'POST', '/api/undo', { key: k2 })
  assert.equal(refused.status, 409)
  assert.deepEqual((await rows(u, crop)).map((x) => x.trays), [7])
})

test('harvest and loss in one save: four cut, one lost to mould, two left; a refused save changes nothing', async () => {
  const u = await mkUser('mixed')
  const crop = await mkCatalogueCrop('saves-radish')
  const a = (await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 3, notes: 'a' })).id
  const b = (await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 4, notes: 'b' })).id
  const count = async () => (await call(u, 'GET', '/api/plantings')).plantings.filter((p) => [a, b].includes(p.id)).sort((x, y) => x.id - y.id).map((p) => [p.trays_harvested, p.trays_discarded, p.trays_remaining])

  const tooMany = await call(u, 'POST', '/api/trays/outcome', { key: key(), planting_ids: [a, b], harvest: { trays: 6 }, losses: [{ trays: 2, reason: 'mould' }] })
  assert.equal(tooMany.status, 409)
  assert.deepEqual(await count(), [[0, 0, 3], [0, 0, 4]])
  const badReason = await call(u, 'POST', '/api/trays/outcome', { key: key(), planting_ids: [a, b], harvest: { trays: 4 }, losses: [{ trays: 1, reason: 'nope' }] })
  assert.equal(badReason.status, 400)
  assert.deepEqual(await count(), [[0, 0, 3], [0, 0, 4]])

  const k = key()
  const body = { key: k, planting_ids: [a, b], expect_remaining: 7, harvest: { trays: 4, tray_weights: [100, 110, 120, 130] }, losses: [{ trays: 1, reason: 'mould', notes: 'corner' }] }
  const r = await call(u, 'POST', '/api/trays/outcome', body)
  assert.equal(r.status, 201, r.error)
  assert.equal(r.remaining, 2)
  assert.deepEqual(await count(), [[3, 0, 0], [1, 1, 2]])
  const hs = await as(u).q('select trays, yield_g::float8 as g, tray_weights::float8[] as each from harvests where user_id = $1 order by planting_id', [u.id])
  assert.deepEqual(hs.map((h) => [h.trays, h.g, h.each]), [[3, 330, [100, 110, 120]], [1, 130, [130]]])

  assert.equal((await call(u, 'POST', '/api/trays/outcome', body)).repeated, true)
  assert.deepEqual(await count(), [[3, 0, 0], [1, 1, 2]])

  const stale = await call(u, 'POST', '/api/trays/outcome', { key: key(), planting_ids: [a, b], expect_remaining: 7, harvest: { trays: 1 } })
  assert.equal(stale.status, 409)
  assert.deepEqual(await count(), [[3, 0, 0], [1, 1, 2]])

  assert.equal((await call(u, 'POST', '/api/undo', { key: k })).status, 200)
  assert.deepEqual(await count(), [[0, 0, 3], [0, 0, 4]])
})

test('losses spread over two sowings are one save', async () => {
  const u = await mkUser('binned')
  const crop = await mkCatalogueCrop('saves-radish')
  const a = (await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 2, notes: 'a' })).id
  const b = (await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 2, notes: 'b' })).id
  const r = await call(u, 'POST', '/api/trays/outcome', { key: key(), planting_ids: [b, a], losses: [{ trays: 3, reason: 'pests' }] })
  assert.equal(r.status, 201, r.error)
  const d = await as(u).q('select planting_id, trays from discards where user_id = $1 order by id', [u.id])
  assert.deepEqual(d.map((x) => [x.planting_id, x.trays]), [[b, 2], [a, 1]])
})

test('all done: one cancelled order stops the whole batch; one already delivered is left alone; undo puts back only what changed', async () => {
  const u = await mkUser('done')
  const cust = async (name) => (await call(u, 'POST', '/api/customers', { name })).item.id
  const order = async (name) => (await call(u, 'POST', '/api/orders', { customer_id: await cust(name), delivery_date: today, lines: [{ one_off: { name: `${name} box` }, qty_ordered: 10, unit_price: 2 }] })).id
  const a = await order('A'), b = await order('B'), c = await order('C')
  const states = async () => (await as(u).q('select status from orders where user_id = $1 order by id', [u.id])).map((o) => o.status)

  await call(u, 'PATCH', `/api/orders/${b}`, { status: 'cancelled' })
  const refused = await call(u, 'POST', '/api/deliveries', { key: key(), orders: [{ id: a }, { id: b }, { id: c }] })
  assert.equal(refused.status, 409)
  assert.match(refused.error, /^B:/)
  assert.deepEqual(await states(), ['confirmed', 'cancelled', 'confirmed'])

  await call(u, 'PATCH', `/api/orders/${b}`, { status: 'confirmed' })
  await call(u, 'POST', `/api/orders/${b}/deliver`, {})                             // the other phone
  const k = key()
  const ok = await call(u, 'POST', '/api/deliveries', { key: k, orders: [{ id: a, expect_qty: 10 }, { id: b }, { id: c, expect_qty: 10 }] })
  assert.equal(ok.status, 200, ok.error)
  assert.deepEqual(ok.delivered, [a, c])
  assert.deepEqual(ok.already, ['B'])
  await call(u, 'POST', '/api/undo', { key: k })
  assert.deepEqual(await states(), ['confirmed', 'delivered', 'confirmed'])

  const changed = await call(u, 'POST', '/api/deliveries', { key: key(), orders: [{ id: a, expect_qty: 8 }] })
  assert.equal(changed.status, 409)
  assert.match(changed.error, /changed/)
})

test('a loss is corrected in place: count, reason, day and note; too many is refused and changes nothing', async () => {
  const u = await mkUser('lossfix')
  const crop = await mkCatalogueCrop('saves-radish')
  const p = (await call(u, 'POST', '/api/plantings', { crop_id: crop, trays: 5 })).id
  const d = (await call(u, 'POST', '/api/discards', { planting_id: p, trays: 1, reason: 'mould' })).id
  const row = async () => (await call(u, 'GET', '/api/discards')).discards.find((x) => x.id === d)
  assert.equal((await call(u, 'PATCH', `/api/discards/${d}`, { trays: 6 })).status, 409)
  assert.equal((await row()).trays, 1)
  assert.equal((await call(u, 'PATCH', `/api/discards/${d}`, { trays: 2, reason: 'pests', discarded_on: today, notes: 'slugs' })).status, 200)
  assert.deepEqual([(await row()).trays, (await row()).reason, (await row()).notes], [2, 'pests', 'slugs'])
  assert.equal((await call(u, 'GET', '/api/plantings')).plantings.find((x) => x.id === p).trays_remaining, 3)
})

test('short delivery keeps ten ordered and charges eight; a zero line is fine, but all zero is a missed stop', async () => {
  const u = await mkUser('short')
  const c = (await call(u, 'POST', '/api/customers', { name: 'Short Cafe' })).id
  const o = (await call(u, 'POST', '/api/orders', { customer_id: c, delivery_date: today, lines: [{ one_off: { name: 'Pea' }, qty_ordered: 10, unit_price: 3 }, { one_off: { name: 'Radish' }, qty_ordered: 2, unit_price: 5 }] })).order
  const [pea, rad] = ['Pea', 'Radish'].map((n) => o.lines.find((l) => l.name === n).id)

  const nothing = await call(u, 'POST', `/api/orders/${o.id}/deliver`, { lines: [{ id: pea, qty_delivered: 0 }, { id: rad, qty_delivered: 0 }] })
  assert.equal(nothing.status, 400)
  assert.equal((await call(u, 'GET', `/api/orders/${o.id}`)).order.status, 'confirmed')

  const r = await call(u, 'POST', `/api/orders/${o.id}/deliver`, { lines: [{ id: pea, qty_delivered: 8 }, { id: rad, qty_delivered: 0 }] })
  assert.equal(r.status, 200, r.error)
  assert.equal(r.order.status, 'delivered')
  assert.equal(r.order.total, 24)
  assert.equal(r.order.balance_owed, 24)
  assert.deepEqual(r.order.lines.map((l) => [l.qty_ordered, l.qty_delivered]).sort(), [[10, 8], [2, 0]])
  const inv = await call(u, 'POST', `/api/orders/${o.id}/invoice`, {})
  assert.equal(inv.order.total, 24)
})

test('a missed stop owes nothing and is not marked delivered later, even once its day has passed', async () => {
  const u = await mkUser('missed')
  const c = (await call(u, 'POST', '/api/customers', { name: 'Missed Cafe' })).id
  const past = new Date(Date.parse(today) - 2 * 86400000).toISOString().slice(0, 10)
  const make = async (day) => (await call(u, 'POST', '/api/orders', { customer_id: c, delivery_date: day, lines: [{ one_off: { name: 'Box' }, qty_ordered: 4, unit_price: 2 }] })).id
  const todays = await make(today)
  const m = await call(u, 'POST', `/api/orders/${todays}/missed`, { note: 'van' })
  assert.equal(m.status, 200, m.error)
  assert.deepEqual([m.order.status, !!m.order.missed_at, m.order.balance_owed, m.order.missed_note], ['cancelled', true, 0, 'van'])

  const old = await make(past)
  // it had been marked delivered by itself; saying it was missed takes that back for good
  assert.equal((await call(u, 'GET', `/api/orders/${old}`)).order.status, 'delivered')
  await call(u, 'POST', `/api/orders/${old}/missed`, {})
  const later = (await call(u, 'GET', `/api/orders/${old}`)).order
  assert.deepEqual([later.status, later.balance_owed, later.lines[0].qty_delivered], ['cancelled', 0, null])

  const back = await call(u, 'PATCH', `/api/orders/${old}`, { status: 'confirmed' })
  assert.equal(back.order.missed_at, null)
  assert.equal((await call(u, 'GET', `/api/orders/${old}`)).order.status, 'confirmed', 'put back on, and still not simply assumed')

  const future = await make(new Date(Date.parse(today) + 3 * 86400000).toISOString().slice(0, 10))
  assert.equal((await call(u, 'POST', `/api/orders/${future}/missed`, {})).status, 409)
})
