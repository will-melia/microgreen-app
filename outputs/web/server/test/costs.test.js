import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { as, close, mkCatalogueCrop, mkUser, pool, setup, teardown } from './helpers.js'

let userId, cropId
const q = async (sql, p) => (await pool.query(sql, p)).rows           // owner role: for setting data up
const v = (sql, p) => as({ id: userId }).q(sql, p)                    // the user, under row-level security: how views are read

before(async () => {
  await setup()
  cropId = await mkCatalogueCrop('cost-crop')
  userId = (await mkUser('cost')).id
})
after(teardown)

const item = async (name, kind, unit, category, method) =>
  (await q('insert into cost_items (user_id,name,kind,unit,category,unit_cost_method) values ($1,$2,$3,$4,$5,$6) returning id',
    [userId, name, kind, unit, category, method ?? null]))[0].id

test('consumables: unit cost, recipe cost per tray, price changes', async () => {
  const compost = await item('Compost A 50L', 'consumable', 'L', 'compost')
  const seed = await item('Radish seed', 'consumable', 'g', 'seed')
  await q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,$3,8.50,50)', [userId, compost, '2026-11-01'])
  await q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,$3,22,1000)', [userId, seed, '2026-11-01'])
  await q('insert into planting_guide (user_id,crop_id,seed_g_per_tray) values ($1,$2,30)', [userId, cropId])
  await q('insert into recipe_lines (user_id,crop_id,item_id,qty_per_tray) values ($1,$2,$3,1.5)', [userId, cropId, compost])
  await q('insert into recipe_lines (user_id,crop_id,item_id,from_planting_guide) values ($1,$2,$3,true)', [userId, cropId, seed])

  close((await v('select unit_cost from item_unit_costs where item_id=$1', [compost]))[0].unit_cost, 0.17)
  let [c] = await v('select * from crop_consumable_cost_per_tray where user_id=$1 and crop_id=$2', [userId, cropId])
  close(c.consumables_per_tray, 1.5 * 0.17 + 30 * 0.022)

  // price rise: latest method follows it, average_recent blends, history is kept
  await q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,$3,10,50)', [userId, compost, '2026-12-01'])
  close((await v('select unit_cost from item_unit_costs where item_id=$1', [compost]))[0].unit_cost, 0.2)
  await q("update cost_items set unit_cost_method='average_recent' where id=$1", [compost])
  close((await v('select unit_cost from item_unit_costs where item_id=$1', [compost]))[0].unit_cost, 18.5 / 100)
  assert.equal((await q('select count(*)::int n from purchases where item_id=$1', [compost]))[0].n, 2)
})

test('equipment: straight-line, per-use tray charge, expense-now', async () => {
  const light = await item('Grow light', 'equipment', 'each', 'light')
  const tray = await item('1020 tray', 'equipment', 'each', 'tray')
  const tool = await item('Scissors', 'equipment', 'each', 'tool')
  await q("insert into equipment_assets (user_id,item_id,purchased_on,price_each,method,life_years) values ($1,$2,current_date,300,'straight_line',5)", [userId, light])
  await q("insert into equipment_assets (user_id,item_id,purchased_on,quantity,price_each,method,life_uses) values ($1,$2,current_date,50,2,'per_use',100)", [userId, tray])
  await q("insert into equipment_assets (user_id,item_id,purchased_on,price_each,method) values ($1,$2,current_date,6,'expense_now')", [userId, tool])
  close((await v('select per_day from daily_overhead_costs where item_id=$1', [light]))[0].per_day * 365, 60)
  close((await v('select per_tray from tray_depreciation_per_use where user_id=$1', [userId]))[0].per_tray, 0.02)
  await assert.rejects(q("insert into equipment_assets (user_id,item_id,purchased_on,price_each,method) values ($1,$2,current_date,5,'straight_line')", [userId, light]))
})

test('overheads: frequency to daily, electricity estimate, labour opt-in', async () => {
  const rent = await item('Rent', 'overhead', 'month', 'rent')
  const power = await item('Light electricity', 'overhead', 'kWh', 'electricity')
  const labour = await item('My time', 'overhead', 'hour', 'labour')
  await q("insert into overheads (user_id,item_id,amount,frequency,valid_from) values ($1,$2,365,'yearly','2026-01-01')", [userId, rent])
  await q("insert into overheads (user_id,item_id,basis,watts,hours_per_day,price_per_kwh,valid_from) values ($1,$2,'estimate',100,12,0.25,'2026-01-01')", [userId, power])
  await q("insert into overheads (user_id,item_id,amount,frequency,valid_from) values ($1,$2,70,'weekly','2026-01-01')", [userId, labour])
  const day = async (id) => (await v('select per_day from daily_overhead_costs where item_id=$1', [id]))[0]?.per_day
  close(await day(rent), 1)
  close(await day(power), 0.3)
  assert.equal(await day(labour), undefined)           // excluded until opted in
  await q('insert into cost_settings (user_id,include_labour) values ($1,true) on conflict (user_id) do update set include_labour = true', [userId])
  close(await day(labour), 10)
})

test('isolation: a purchase cannot point at another user\'s item', async () => {
  const other = (await mkUser('other')).id
  {
    const mine = await item('Private item', 'consumable', 'g', 'other')
    await assert.rejects(q('insert into purchases (user_id,item_id,purchased_on,price_paid,pack_size) values ($1,$2,current_date,1,1)', [other, mine]))
  }
})
