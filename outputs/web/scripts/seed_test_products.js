#!/usr/bin/env node
// Give ONE account test products, and move its customer orders and standing orders from bare crops onto those products.
//
//   node scripts/seed_test_products.js --email you@example.com --dry-run   # does everything, prints what it did, writes nothing
//   node scripts/seed_test_products.js --email you@example.com             # writes it
//
// What it does (all in one transaction, so it is all or nothing; safe to run twice):
//   1. one "<crop> punnet" product per crop the account has sold, holding the crop's pack weight, with a punnet + lid and a label
//   2. a few mixed boxes (salad box, chef's tasting box, duo) with a default price and some customer prices
//   3. copies every crop price (default and per-customer, with its dates) onto the matching product, so prices carry over
//   4. points every order line and standing-order line at the product instead of the crop. The unit price each line was charged
//      is not touched, so every order total, balance and payment stays exactly as it was (the script checks this and refuses if not)
// Runs as the database owner, so it writes explicit user_id on every row. Only touches the named user.
import 'dotenv/config'
import { pool } from '../server/db.js'

const args = process.argv.slice(2)
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined }
const dry = args.includes('--dry-run')
const email = opt('email')
if (!email) { console.error('usage: node scripts/seed_test_products.js --email <address> [--dry-run]'); process.exit(1) }

const BOXES = [
  { name: 'Salad box 150 g', description: 'Pea tendril, radish and sunflower: a crunchy salad base.',
    crops: [['Pea Tendril', 60], ['Radish Rambo', 40], ['Sunflower (Black Oil / Small Black Seeded)', 50]], price: 4.5,
    customers: { 'Hendford Farm Shop': 4.1, 'Somerset Veg Box Co': 4.0 } },
  { name: "Chef's tasting box 100 g", description: 'Basil, coriander, rocket and red mustard for the pass.',
    crops: [['Basil Genovese', 20], ['Coriander', 25], ['Rocket Cultivated', 35], ['Mustard Red Giant', 20]], price: 5.5,
    customers: { 'The Old Tannery Kitchen': 5.2, 'Maple Street Café': 5.25 } },
  { name: 'Pea & sunflower duo 120 g', description: 'Two of the easiest sellers in one punnet.',
    crops: [['Pea Tendril', 60], ['Sunflower (Black Oil / Small Black Seeded)', 60]], price: 3.9, customers: {} },
]

const { rows: [u] } = await pool.query('select id from users where email = $1', [email])
if (!u) { console.error(`no user with email ${email}`); process.exit(1) }
const uid = u.id
const client = await pool.connect()
const say = (...a) => console.log(...a)
try {
  await client.query('begin')
  const q = (sql, p) => client.query(sql, p)
  const totals = async () => (await q(
    "select count(*)::int n, coalesce(sum(lines_total),0)::float8 lines, coalesce(sum(total),0)::float8 total, coalesce(sum(balance_owed),0)::float8 owed from (select o.id, (select coalesce(sum(line_total),0) from order_lines l where l.order_id=o.id and l.user_id=o.user_id) lines_total, (select coalesce(sum(line_total),0) from order_lines l where l.order_id=o.id and l.user_id=o.user_id) + o.delivery_charge total, (select coalesce(sum(line_total),0) from order_lines l where l.order_id=o.id and l.user_id=o.user_id) + o.delivery_charge - coalesce((select sum(amount) from order_payments p where p.order_id=o.id and p.user_id=o.user_id),0) balance_owed from orders o where o.user_id=$1) x", [uid])).rows[0]
  const before = await totals()

  // packaging: reuse the account's own packaging items; make them (with a first purchase) only if it has none
  const item = async (name, category, price, size) => {
    const { rows: [i] } = await q("select id from cost_items where user_id=$1 and category=$2 and kind='consumable' and not archived order by id limit 1", [uid, category])
    if (i) return i.id
    const { rows: [n] } = await q("insert into cost_items (user_id, name, kind, unit, category) values ($1,$2,'consumable','each',$3) returning id", [uid, name, category])
    await q('insert into purchases (user_id, item_id, purchased_on, price_paid, pack_size) values ($1,$2,current_date,$3,$4)', [uid, n.id, price, size])
    return n.id
  }
  const lid = await item('Punnet + lid (250ml)', 'packaging', 18, 100)
  const label = await item('Roll of labels (500)', 'label', 12, 500)
  // the label item is counted in rolls ("each" = one roll of 500), so one label is 1/500 of a roll
  const PACK = [[lid, 1], [label, 0.002]]

  const crops = new Map()
  const cropId = async (name) => {
    if (crops.has(name)) return crops.get(name)
    const { rows: [c] } = await q('select id from crops where name = $1 and (user_id is null or user_id = $2) order by user_id nulls last limit 1', [name, uid])
    if (!c) throw new Error(`crop not found: ${name}`)
    crops.set(name, c.id); return c.id
  }

  const product = async (name, description, cropLines, packaging) => {
    const { rows: [p] } = await q(
      'insert into products (user_id, name, description) values ($1,$2,$3) on conflict (user_id, name) where not one_off do update set description = excluded.description returning id, (xmax = 0) as created', [uid, name, description])
    await q('delete from product_crops where user_id=$1 and product_id=$2', [uid, p.id])
    await q('delete from product_packaging where user_id=$1 and product_id=$2', [uid, p.id])
    for (const [cid, g] of cropLines) await q('insert into product_crops (user_id, product_id, crop_id, grams) values ($1,$2,$3,$4)', [uid, p.id, cid, g])
    for (const [iid, qty] of packaging) await q('insert into product_packaging (user_id, product_id, item_id, qty) values ($1,$2,$3,$4)', [uid, p.id, iid, qty])
    return p
  }

  // 1. one punnet product per crop that was ever ordered, priced or on a standing order
  const { rows: sold } = await q(
    `select c.id, c.name, pw.grams::float8 as grams
       from crops c left join pack_weights pw on pw.user_id = $1 and pw.crop_id = c.id and pw.unit = 'punnet'
      where c.id in (select crop_id from order_lines where user_id=$1 and crop_id is not null
                     union select crop_id from customer_rota where user_id=$1 and crop_id is not null
                     union select crop_id from prices where user_id=$1)
      order by c.name`, [uid])
  const byCrop = new Map()
  for (const c of sold) {
    if (c.grams == null) { say(`  skipped ${c.name}: no punnet pack weight`); continue }
    const p = await product(`${c.name} punnet`, `${c.grams} g punnet of ${c.name}`, [[c.id, c.grams]], PACK)
    byCrop.set(c.id, p.id)
  }
  say(`${byCrop.size} single-crop punnet products`)

  // 2. mixed boxes
  const custId = new Map((await q('select id, name from customers where user_id=$1', [uid])).rows.map((c) => [c.name, c.id]))
  let boxes = 0
  for (const b of BOXES) {
    const lines = []
    for (const [n, g] of b.crops) lines.push([await cropId(n), g])
    const p = await product(b.name, b.description, lines, PACK)
    await q('delete from product_prices where user_id=$1 and product_id=$2', [uid, p.id])
    await q('insert into product_prices (user_id, product_id, unit_price, valid_from) values ($1,$2,$3,$4)', [uid, p.id, b.price, '2026-06-02'])
    for (const [cn, price] of Object.entries(b.customers)) {
      if (!custId.has(cn)) { say(`  (no customer ${cn}: skipped its box price)`); continue }
      await q('insert into product_prices (user_id, product_id, customer_id, unit_price, valid_from) values ($1,$2,$3,$4,$5)', [uid, p.id, custId.get(cn), price, '2026-06-02'])
    }
    boxes++
  }
  say(`${boxes} mixed boxes, with default and customer prices`)

  // 3. carry the crop prices over to the matching products (same dates, same customers)
  let priced = 0
  for (const [cid, pid] of byCrop) {
    const r = await q(
      `insert into product_prices (user_id, customer_id, product_id, unit_price, valid_from, valid_to, notes)
         select user_id, customer_id, $3, unit_price, valid_from, valid_to, notes from prices where user_id=$1 and crop_id=$2 and unit='punnet'
       on conflict (user_id, coalesce(customer_id, 0), product_id, valid_from) do nothing`, [uid, cid, pid])
    priced += r.rowCount
  }
  say(`${priced} prices copied from crops to products`)

  // 4. order lines and standing-order lines move to the product (the unit price already charged stays put)
  let lines = 0, rota = 0
  for (const [cid, pid] of byCrop) {
    lines += (await q('update order_lines set product_id = $3, crop_id = null where user_id=$1 and crop_id=$2', [uid, cid, pid])).rowCount
    rota += (await q('update customer_rota set product_id = $3, crop_id = null where user_id=$1 and crop_id=$2', [uid, cid, pid])).rowCount
  }
  say(`${lines} order lines and ${rota} standing-order lines now point at products`)
  const left = (await q('select (select count(*) from order_lines where user_id=$1 and crop_id is not null)::int l, (select count(*) from customer_rota where user_id=$1 and crop_id is not null)::int r', [uid])).rows[0]
  if (left.l || left.r) say(`  still on crops: ${left.l} order lines, ${left.r} standing-order lines (their crop had no punnet pack weight)`)

  const after = await totals()
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error(`order totals changed! before ${JSON.stringify(before)} after ${JSON.stringify(after)}`)
  say(`order totals unchanged: ${after.n} orders, lines £${after.lines.toFixed(2)}, total £${after.total.toFixed(2)}, owed £${after.owed.toFixed(2)}`)

  await q(dry ? 'rollback' : 'commit')
  say(dry ? 'DRY RUN: nothing was written.' : 'Done.')
} catch (e) {
  await client.query('rollback').catch(() => {})
  console.error('FAILED, nothing was written:', e.message)
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
