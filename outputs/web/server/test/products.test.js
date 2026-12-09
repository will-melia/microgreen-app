import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, close, mkCatalogueCrop, mkUser, setup, teardown } from './helpers.js'

let u, other, radish, pea
before(async () => {
  await setup()
  radish = await mkCatalogueCrop('pr-radish', { name: 'Pr Radish' })
  pea = await mkCatalogueCrop('pr-pea', { name: 'Pr Pea' })
  u = await mkUser('products'); other = await mkUser('products-other')
})
after(teardown)

const ok = (r, status = 200) => { assert.equal(r.status, status, JSON.stringify(r)); return r }
const item = async (user, name, category, price, size) => {
  const id = ok(await call(user, 'POST', '/api/costs/items', { name, kind: 'consumable', unit: 'each', category }), 201).id
  if (price != null) ok(await call(user, 'POST', '/api/costs/purchases', { item_id: id, purchased_on: '2026-01-01', price_paid: price, pack_size: size }), 201)
  return id
}

test('a product holds crops with grams and packaging with quantities; packaging cost follows purchase prices', async () => {
  const box = await item(u, 'Pr Box', 'packaging', 50, 100)        // 0.50 each
  const label = await item(u, 'Pr Label', 'label', 10, 100)        // 0.10 each
  const unpriced = await item(u, 'Pr Sleeve', 'packaging', null)
  const p = ok(await call(u, 'POST', '/api/products', {
    name: 'Salad box', description: '100 g mixed',
    crops: [{ crop_id: radish, grams: 40 }, { crop_id: pea, grams: 60 }],
    packaging: [{ item_id: box, qty: 1 }, { item_id: label, qty: 2 }],
  }), 201).item
  assert.equal(p.crops.length, 2); assert.equal(p.packaging.length, 2)
  close(p.total_g, 100); close(p.packaging_cost, 0.7); assert.equal(p.packaging_missing_cost, 0)

  // an unpriced packaging item hides the total rather than showing a half-priced one
  const withSleeve = ok(await call(u, 'PATCH', `/api/products/${p.id}`, {
    packaging: [{ item_id: box, qty: 1 }, { item_id: unpriced, qty: 1 }] })).item
  assert.equal(withSleeve.packaging_cost, null); assert.equal(withSleeve.packaging_missing_cost, 1)

  // lists replace the whole list; fields not sent are untouched
  const changed = ok(await call(u, 'PATCH', `/api/products/${p.id}`, { crops: [{ crop_id: radish, grams: 25.5 }] })).item
  assert.equal(changed.name, 'Salad box'); assert.equal(changed.crops.length, 1); close(changed.total_g, 25.5)
  assert.equal(changed.packaging.length, 2)

  assert.equal(ok(await call(u, 'GET', '/api/products')).count, 1)
  assert.equal(ok(await call(u, 'GET', '/api/products?active=false')).count, 0)
  ok(await call(u, 'DELETE', `/api/products/${p.id}`))
  assert.equal((await call(u, 'GET', `/api/products/${p.id}`)).status, 404)
})

test('bad input is refused: names, duplicates, amounts, non-packaging items', async () => {
  const seed = await item(u, 'Pr Seed bag', 'seed', null)
  const box = await item(u, 'Pr Box 2', 'packaging', null)
  assert.equal((await call(u, 'POST', '/api/products', { description: 'no name' })).status, 400)
  ok(await call(u, 'POST', '/api/products', { name: 'Dup' }), 201)
  assert.equal((await call(u, 'POST', '/api/products', { name: 'Dup' })).status, 409)
  assert.equal((await call(u, 'POST', '/api/products', { name: 'A', crops: [{ crop_id: radish, grams: 0 }] })).status, 400)
  assert.equal((await call(u, 'POST', '/api/products', { name: 'B', crops: [{ crop_id: radish, grams: 5 }, { crop_id: radish, grams: 5 }] })).status, 400)
  assert.equal((await call(u, 'POST', '/api/products', { name: 'C', packaging: [{ item_id: seed, qty: 1 }] })).status, 400)    // seed is not packaging
  assert.equal((await call(u, 'GET', '/api/products')).items.some((p) => ['A', 'B', 'C'].includes(p.name)), false)         // failed creates leave nothing behind
  // a packaging item that a product uses cannot be deleted from under it
  ok(await call(u, 'POST', '/api/products', { name: 'Uses box', packaging: [{ item_id: box, qty: 1 }] }), 201)
  assert.equal((await call(u, 'DELETE', `/api/costs/items/${box}`)).status, 409)
})

test('products are private to their owner', async () => {
  const mine = ok(await call(u, 'POST', '/api/products', { name: 'Private one', crops: [{ crop_id: radish, grams: 10 }] }), 201).id
  assert.equal(ok(await call(other, 'GET', '/api/products')).count, 0)
  assert.equal((await call(other, 'GET', `/api/products/${mine}`)).status, 404)
  assert.equal((await call(other, 'PATCH', `/api/products/${mine}`, { name: 'hacked' })).status, 404)
  assert.equal((await call(other, 'DELETE', `/api/products/${mine}`)).status, 404)
  // cannot use someone else's packaging item
  const theirs = await item(other, 'Their box', 'packaging', null)
  assert.equal((await call(u, 'POST', '/api/products', { name: 'Steal', packaging: [{ item_id: theirs, qty: 1 }] })).status, 400)
  assert.equal((await call(null, 'GET', '/api/products')).status, 401)
})
