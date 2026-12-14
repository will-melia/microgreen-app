import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { call, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'

let radish, odd
before(async () => {
  await setup()
  radish = await mkCatalogueCrop('starter-radish', { group: 'Radish' })
  odd = await mkCatalogueCrop('starter-odd')
})
after(teardown)

const guide = async (u, crop) => (await pool.query('select days_to_harvest::float8 as days, seed_g_per_tray::float8 as seed, notes from planting_guide where user_id=$1 and crop_id=$2', [u.id, crop])).rows[0]
const grow = (u, crop, growing = true) => call(u, 'PUT', `/api/crops/${crop}/growing`, { growing })

test('switching a crop on gives a new farm figures to start from', async () => {
  const u = await mkUser('starter')
  assert.equal((await grow(u, radish)).status, 200)
  const g = await guide(u, radish)
  assert.deepEqual([g.days, g.seed], [10, 60])
  assert.match(g.notes, /Check them/)
})

test('it never writes over the grower\'s own figures', async () => {
  const u = await mkUser('own')
  await grow(u, radish)
  assert.equal((await call(u, 'PUT', `/api/guide/${radish}`, { days_to_harvest: 8, seed_g_per_tray: 40 })).status, 200)
  await grow(u, radish, false)
  await grow(u, radish)
  const g = await guide(u, radish)
  assert.deepEqual([g.days, g.seed], [8, 40])
})

test('a crop with no known figures stays blank', async () => {
  const u = await mkUser('blank')
  await grow(u, odd)
  assert.equal(await guide(u, odd), undefined)
})
