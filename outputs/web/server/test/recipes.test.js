import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

let u, radish
before(async () => { await setup(); radish = await mkCatalogueCrop('rc-radish', { name: 'Rc Radish' }); u = await mkUser('recipes') })
after(teardown)

const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }

test('dated recipes: changing compost applies from a date and past profit keeps its old cost', async () => {
  const mk = async (name, price) => {
    const id = ok(await call(u, 'POST', '/api/costs/items', { name, kind: 'consumable', unit: 'L', category: 'compost' }), 201).id
    ok(await call(u, 'POST', '/api/costs/purchases', { item_id: id, purchased_on: '2025-12-01', price_paid: price, pack_size: 10 }), 201)   // price/10 per litre
    return id
  }
  const cheap = await mk('Cheap compost', 10), dear = await mk('Dear compost', 20)            // 1/L and 2/L

  const a = ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: cheap, qty_per_tray: 2, valid_to: '2026-02-28' }), 201).id
  assert.equal((await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: cheap, qty_per_tray: 2, valid_from: '2026-02-15' })).status, 409)   // overlaps the first
  assert.equal((await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: dear, qty_per_tray: 2, valid_from: '2026-05-01', valid_to: '2026-04-01' })).status, 400)   // ends before it starts
  ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: dear, qty_per_tray: 2, valid_from: '2026-03-01' }), 201)
  ok(await call(u, 'POST', '/api/costs/recipes', { crop_id: radish, item_id: cheap, qty_per_tray: 3, valid_from: '2026-03-01', valid_to: '2026-03-31' }), 201)   // same item again later is fine
  // moving the end date of the first line so it would collide is refused too
  assert.equal((await call(u, 'PATCH', `/api/costs/recipes/${a}`, { valid_to: '2026-03-15' })).status, 409)

  // lines list: each shows its dates; only the ones that apply today carry a current cost
  const lines = ok(await call(u, 'GET', `/api/costs/recipes?crop_id=${radish}`)).items
  assert.equal(lines.length, 3)
  const old = lines.find((l) => l.valid_to === '2026-02-28')
  assert.equal(old.is_current, false); assert.equal(old.cost_per_tray, null)
  const now = lines.find((l) => l.item_name === 'Dear compost')
  assert.equal(now.is_current, true); assert.equal(now.valid_from, '2026-03-01'); close(now.cost_per_tray, 4)
  const per = ok(await call(u, 'GET', '/api/costs/per-tray')).crops.find((c) => c.crop_id === radish)
  close(per.consumables_per_tray, 4)                                       // today = the dear compost only

  // harvest a tray in January (old recipe), April (new), and March (both new lines at once)
  const harvest = async (sown, on, trays) => {
    const p = ok(await call(u, 'POST', '/api/plantings', { crop_id: radish, sown_on: sown, trays }), 201).id
    ok(await call(u, 'POST', '/api/harvests', { planting_id: p, harvested_on: on, trays, yield_g: 100 }), 201)
  }
  await harvest('2026-01-10', '2026-01-20', 1)
  await harvest('2026-03-10', '2026-03-20', 1)
  await harvest('2026-04-10', '2026-04-20', 1)
  const cost = async (from, to) => ok(await call(u, 'GET', `/api/profit?from=${from}&to=${to}`)).costs.consumables
  close(await cost('2026-01-01', '2026-01-31'), 2)                         // 1 tray x 2 L x 1  = 2
  close(await cost('2026-03-01', '2026-03-31'), 4 + 3)                     // 1 tray x (2 L x 2 + 3 L x 1) = 7: two composts at once
  close(await cost('2026-04-01', '2026-04-30'), 4)                         // 1 tray x 2 L x 2  = 4
  assert.equal(ok(await call(u, 'GET', '/api/profit?from=2026-01-01&to=2026-04-30')).recipe_lines_missing_cost, 0)

  // ending the old line later does not rewrite January, and an open start means "since the beginning"
  ok(await call(u, 'PATCH', `/api/costs/recipes/${a}`, { valid_from: '' }))
  close(await cost('2026-01-01', '2026-01-31'), 2)
})
