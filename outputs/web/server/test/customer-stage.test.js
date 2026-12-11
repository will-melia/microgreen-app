// How far each person has got with you (customers.stage), how it goes with active / paused, and the one-off import from the CRM notes.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
// helpers first: it points the app at the test database before anything else loads db.js
import { as, call, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'
import { decide, importStages, stageInNotes } from '../../scripts/import_customer_stages.js'

const day = (n) => { const d = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r }
let pea, u, box
before(async () => {
  await setup()
  pea = await mkCatalogueCrop('stage-pea')
  u = await mkUser('stage')
  box = ok(await call(u, 'POST', '/api/products', { name: 'Box', default_price: 5, crops: [{ crop_id: pea, grams: 50 }] }), 201).id
})
after(teardown)

let n = 0
const add = async (body = {}, who = u) => ok(await call(who, 'POST', '/api/customers', { name: `Person ${++n}`, ...body }), 201).id
const get = async (id) => { const { stage, active } = ok(await call(u, 'GET', `/api/customers/${id}`)).item; return [stage, active] }
const patch = (id, body) => call(u, 'PATCH', `/api/customers/${id}`, body)
const order = (id, body = {}) => call(u, 'POST', '/api/orders', { customer_id: id, delivery_date: day(2), lines: [{ product_id: box, qty_ordered: 1, unit_price: 5 }], ...body })
const standing = (id) => call(u, 'PUT', '/api/standing-orders', { customer_id: id, weekday: dow(day(1)), cycle: 'every', lines: [{ product_id: box, qty: 4 }] })
const coming = async (id) => ok(await call(u, 'GET', `/api/orders?customer_id=${id}&source=rota`)).orders.map((o) => o.status)

test('a new customer is a customer; a stage can be given; only a customer is ever active', async () => {
  assert.deepEqual(await get(await add()), ['customer', true])
  assert.deepEqual(await get(await add({ active: false })), ['customer', false])                     // added paused
  assert.deepEqual(await get(await add({ stage: 'researched' })), ['researched', false])
  assert.deepEqual(await get(await add({ stage: 'sampled', active: true })), ['sampled', false])     // the stage decides
  ok(await call(u, 'POST', '/api/customers', { name: 'Nope', stage: 'maybe' }), 400)

  const id = await add({ stage: 'researched' })
  for (const stage of ['contacted', 'follow_up', 'sampled', 'dormant', 'lost', 'do_not_contact']) {
    ok(await patch(id, { stage }))
    assert.deepEqual(await get(id), [stage, false])
  }
  ok(await patch(id, { stage: 'contacted', active: true }))
  assert.deepEqual(await get(id), ['contacted', false])
  ok(await patch(id, { active: true }))                                                              // switching them on makes them a customer
  assert.deepEqual(await get(id), ['customer', true])
  ok(await patch(id, { notes: 'Back door' }))                                                        // nothing else moves the stage
  assert.deepEqual(await get(id), ['customer', true])

  const list = ok(await call(u, 'GET', '/api/customers?stage=researched')).items
  assert.ok(list.length === 1 && list.every((c) => c.stage === 'researched'))
  const { customers } = ok(await call(u, 'GET', '/api/customers/summary'))
  assert.equal(customers.find((c) => c.customer_id === id).stage, 'customer')
  assert.equal(customers.find((c) => c.customer_id === list[0].id).stage, 'researched')
  await assert.rejects(as(u).q("update customers set stage = 'maybe' where id = $1", [id]), /customers_stage_check/)
})

test('no customer row ever breaks the rule, whichever way it is written', async () => {
  const id = await add()
  for (const sql of ["stage = 'lost'", 'active = true', 'active = false', "stage = 'dormant', active = true", "stage = 'customer', active = false", "active = false, stage = 'sampled'"]) {
    await as(u).q(`update customers set ${sql} where id = $1`, [id])
    const [stage, active] = await get(id)
    assert.ok(stage === 'customer' || !active, sql)
  }
})

test('moving out of customer takes coming standing orders off, moving back puts them back', async () => {
  const id = await add()
  ok(await standing(id))
  assert.deepEqual(await coming(id), Array(4).fill('confirmed'))
  const oneOff = ok(await order(id), 201).id
  ok(await patch(id, { stage: 'dormant' }))
  assert.deepEqual(await get(id), ['dormant', false])
  assert.deepEqual(await coming(id), Array(4).fill('cancelled'))                                     // and none are made again
  assert.equal(ok(await call(u, 'GET', `/api/orders/${oneOff}`)).order.status, 'confirmed')          // a one-off they asked for stays
  ok(await patch(id, { stage: 'lost' }))                                                             // from one to the other: nothing more to do
  assert.deepEqual(await coming(id), Array(4).fill('cancelled'))
  ok(await patch(id, { stage: 'customer' }))
  assert.deepEqual(await get(id), ['customer', true])
  assert.deepEqual(await coming(id), Array(4).fill('confirmed'))
  ok(await patch(id, { stage: 'dormant', active: false }))                                           // both at once does it once
  ok(await patch(id, { stage: 'customer', active: true }))
  assert.deepEqual(await coming(id), Array(4).fill('confirmed'))
})

test('paused is not a stage: a customer can be paused, nobody else can', async () => {
  const id = await add()
  ok(await standing(id))
  await coming(id)
  const off = ok(await call(u, 'POST', `/api/customers/${id}/pause`, { paused: true }))
  assert.equal(off.taken_off, 4)
  assert.deepEqual(await get(id), ['customer', false])
  assert.match(ok(await call(u, 'POST', '/api/standing-orders', { customer_id: id, weekday: 1, valid_from: day(0), lines: [{ product_id: box, qty: 1 }] }), 409).error, /is paused/)
  ok(await order(id), 201)                                                                           // a paused customer can still have a one-off, and stays paused
  assert.deepEqual(await get(id), ['customer', false])
  assert.equal(ok(await call(u, 'POST', `/api/customers/${id}/pause`, { paused: false })).put_back, 4)
  assert.deepEqual(await get(id), ['customer', true])

  // paused, then stopped, then back: nothing is lost on the way
  ok(await call(u, 'POST', `/api/customers/${id}/pause`, { paused: true }))
  ok(await patch(id, { stage: 'dormant' }))
  for (const paused of [true, false]) assert.match(ok(await call(u, 'POST', `/api/customers/${id}/pause`, { paused }), 409).error, /not a customer/)
  assert.deepEqual(await get(id), ['dormant', false])
  ok(await patch(id, { stage: 'customer' }))
  assert.deepEqual(await coming(id), Array(4).fill('confirmed'))
})

test('new business makes a prospect a customer; drafts and old orders do not', async () => {
  const at = async (stage, body) => { const id = await add({ stage }); const r = await order(id, body); ok(r, 201); return [id, r.id] }
  assert.deepEqual(await get((await at('sampled'))[0]), ['customer', true])
  assert.deepEqual(await get((await at('do_not_contact', { delivery_date: day(0) }))[0]), ['customer', true])
  assert.deepEqual(await get((await at('dormant', { delivery_date: day(-3), status: 'delivered' }))[0]), ['dormant', false])
  assert.deepEqual(await get((await at('lost', { delivery_date: day(-40) }))[0]), ['lost', false])
  assert.deepEqual(await get((await at('contacted', { status: 'cancelled' }))[0]), ['contacted', false])
  const [draft, oid] = await at('contacted', { status: 'draft' })
  assert.deepEqual(await get(draft), ['contacted', false])
  ok(await call(u, 'PATCH', `/api/orders/${oid}`, { status: 'confirmed' }))                          // until it is confirmed
  assert.deepEqual(await get(draft), ['customer', true])

  // a standing order, by either route; an ended one (old records) changes nothing
  const a = await add({ stage: 'sampled' }), b = await add({ stage: 'dormant' }), c = await add({ stage: 'dormant', order_pattern: 'standing' })
  ok(await standing(a))
  assert.deepEqual(await get(a), ['customer', true])
  assert.deepEqual(await coming(a), Array(4).fill('confirmed'))
  ok(await call(u, 'POST', '/api/standing-orders', { customer_id: b, weekday: 1, valid_from: day(0), make_regular: true, lines: [{ product_id: box, qty: 1 }] }), 201)
  assert.deepEqual(await get(b), ['customer', true])
  ok(await call(u, 'POST', '/api/rota', { customer_id: c, product_id: box, weekday: 1, qty: 1, valid_from: day(-60), valid_to: day(-30) }), 201)
  assert.deepEqual(await get(c), ['dormant', false])
})

test('deleting: someone with orders is kept, a prospect with none can go', async () => {
  const id = await add({ stage: 'dormant' })
  ok(await order(id, { delivery_date: day(-30) }), 201)
  const no = ok(await call(u, 'DELETE', `/api/customers/${id}`), 409)
  assert.match(no.error, /has 1 order/)
  assert.doesNotMatch(no.error, /Pause/)
  ok(await call(u, 'DELETE', `/api/customers/${await add({ stage: 'lost' })}`))
  ok(await call(u, 'DELETE', '/api/customers/999999999'), 404)
})

test('one farm cannot see or move another farm’s people', async () => {
  const other = await mkUser('stage-other')
  const theirs = await add({ stage: 'sampled' }, other)
  ok(await call(u, 'GET', `/api/customers/${theirs}`), 404)
  ok(await patch(theirs, { stage: 'lost' }), 404)
  ok(await call(u, 'POST', `/api/customers/${theirs}/pause`, { paused: true }), 404)
  assert.notEqual((await order(theirs)).status, 201)
  assert.equal((await as(u).q('select count(*)::int as n from customers where id = $1', [theirs]))[0].n, 0)
  assert.equal((await as(u).q("update customers set stage = 'lost' where id = $1 returning id", [theirs])).length, 0)
  assert.equal(ok(await call(other, 'GET', `/api/customers/${theirs}`)).item.stage, 'sampled')
})

test('import: the stage is read from the notes', () => {
  assert.equal(stageInNotes('CRM CRM-086 | Stage: Researched | Restaurant / direct | Type: Restaurant'), 'Researched')
  assert.equal(stageInNotes('Stage: Follow-up due'), 'Follow-up due')
  assert.equal(stageInNotes('First Stage: of the plan'), null)
  assert.equal(stageInNotes(null), null)
  const to = (p) => { const { stage, active } = decide({ active: false, notes: null, ...p }); return [stage, active] }
  const said = (s) => `CRM CRM-1 | Stage: ${s} | x`
  for (const [words, stage] of [['Do not contact', 'do_not_contact'], ['Dormant', 'dormant'], ['Follow-up due', 'follow_up'], ['Lost', 'lost'], ['Researched', 'researched'], ['Sampled', 'sampled']]) assert.deepEqual(to({ notes: said(words) }), [stage, false])
  assert.deepEqual(to({ notes: said('Customer'), active: true }), ['customer', true])
  assert.deepEqual(to({ notes: said('Customer') }), ['customer', false])                             // truly paused
  assert.deepEqual(to({ notes: said('Dormant'), delivered_lately: true }), ['customer', true])
  assert.deepEqual(to({ notes: said('Do not contact'), delivered_lately: true }), ['do_not_contact', false])
  assert.deepEqual(to({ notes: said('Lost'), active: true }), ['customer', true])                    // active is never switched off
  assert.deepEqual(to({ notes: said('Unheard of') }), ['customer', false])
  assert.deepEqual(to({ active: true }), ['customer', true])
  assert.deepEqual(to({ past_orders: true }), ['dormant', false])
  assert.deepEqual(to({}), ['researched', false])
})

test('import: dry run changes nothing, applying is safe to repeat, and a stage set by hand is left alone', async () => {
  const f = await mkUser('stage-import'), q = as(f).q
  // people as they were before stages existed: everyone at 'customer', nobody decided
  const old = async (name, notes, active, deliveredOn) => {
    const [{ id }] = await q('insert into customers (user_id, name, notes, active, stage_set_at) values ($1,$2,$3,$4,null) returning id', [f.id, name, notes, active])
    if (deliveredOn) await q("insert into orders (user_id, customer_id, order_date, delivery_date, status) values ($1,$2,$3,$3,'delivered')", [f.id, id, deliveredOn])
    return id
  }
  const notes = (s) => `CRM CRM-1 | Stage: ${s} | Type: Pub`
  const buys = await old('Buys', notes('Customer'), true, day(-5))
  const back = await old('Came back', notes('Dormant'), false, day(-10))
  const gone = await old('Gone', notes('Dormant'), false, day(-90))
  const cold = await old('Cold', notes('Researched'), false)
  const byHand = await old('By hand', notes('Researched'), false)
  await old('No notes, bought once', null, false, day(-200))
  ok(await call(f, 'PATCH', `/api/customers/${byHand}`, { stage: 'contacted' }))
  const all = async () => Object.fromEntries((await q('select id, stage, active from customers')).map((r) => [r.id, [r.stage, r.active]]))

  const before = await all()
  const dry = await importStages(f.id)
  assert.deepEqual(await all(), before)
  assert.deepEqual(dry.counts, { 'customer (active)': 2, dormant: 2, researched: 1, contacted: 1 })
  assert.equal(dry.already_decided, 1)
  assert.match(dry.special.join(), /^Came back: a customer again/)

  const done = await importStages(f.id, { apply: true })
  assert.deepEqual(done.counts, dry.counts)
  const now = await all()
  assert.deepEqual([now[buys], now[back], now[gone], now[cold], now[byHand]], [['customer', true], ['customer', true], ['dormant', false], ['researched', false], ['contacted', false]])
  assert.equal((await q('select notes from customers where id = $1', [gone]))[0].notes, notes('Dormant'))

  // moved by hand afterwards, paused included: running it again leaves every one of them
  ok(await call(f, 'PATCH', `/api/customers/${cold}`, { stage: 'customer' }))
  ok(await call(f, 'POST', `/api/customers/${cold}/pause`, { paused: true }))
  ok(await call(f, 'POST', `/api/customers/${back}/pause`, { paused: true }))
  const mine = await all()
  const again = await importStages(f.id, { apply: true })
  assert.equal(again.changes, 0)
  assert.equal(again.looked_at, 0)
  assert.deepEqual(await all(), mine)
})

test('updating the database again keeps every stage', async () => {
  const id = await add({ stage: 'sampled' })
  const { migrate } = await import('../db/migrate.js')
  await migrate()
  assert.deepEqual(await get(id), ['sampled', false])
  assert.ok((await pool.query('select stage_set_at from customers where id = $1', [id])).rows[0].stage_set_at)
})
