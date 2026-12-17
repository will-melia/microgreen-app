import { setup, teardown, mkUser, mkCatalogueCrop, call, as, pool } from './helpers.js'
import test from 'node:test'
import assert from 'node:assert/strict'

const { parseCsv, readFiles } = await import('../import/read.js')
const { runPlan, rowsOf, toDay, toNumber } = await import('../import/load.js')
const { userDb } = await import('../db.js')

test.before(async () => { await setup(); await mkCatalogueCrop('radish', { name: 'Test radish' }) })
test.after(teardown)

const csvFile = (name, rows) => ({ name, data: Buffer.from(rows.map((r) => r.join(',')).join('\n')).toString('base64') })
const FILES = () => [
  csvFile('sales.csv', [
    ['date', 'who', 'amount', 'paid', 'total', '£56.00'],
    ['27/11/24', 'mill shop', '£10.00', 'cash'],
    ['28/11/24', 'the mill shop', '£20.00', ''],
    ['28/11/24', 'corner cafe', '£5.00', 'given for free'],
    ['29/11/24', 'corner cafe', '£21.00', 'partially £6.00 remaining'],
  ]),
  csvFile('sown.csv', [['id', 'date', 'crop', 'trays'], ['A1', '2024-11-01', 'Radish', '4']]),
  csvFile('cut.csv', [['sowing', 'date', 'trays', 'grams', 'note'], ['A1', '2024-11-12', '3', '600', 'estimate only']]),
]
const PLAN = {
  datasets: [
    { type: 'customer_names', records: [{ name: 'mill shop', aliases: ['the mill shop'] }] },
    { type: 'sales', sheet: 's1', columns: { date: 'A', customer: 'B', amount: 'C', paid: 'D' }, value_maps: { paid: { cash: 'cash', '': 'unpaid', 'given for free': 'free', 'partially £6.00 remaining': 'part' } } },
    { type: 'sowings', sheet: 's2', columns: { ref: 'A', date: 'B', crop: 'C', trays: 'D' } },
    { type: 'harvests', sheet: 's3', columns: { sowing_ref: 'A', date: 'B', trays: 'C', yield_g: 'D', notes: 'E' }, blank_when: [{ field: 'yield_g', column: 'E', contains: 'estimate' }] },
  ],
  crop_names: { Radish: 'test-radish' },
  checks: [{ label: 'Total sold', measure: 'sales_total', sheet: 's1', cell: 'F1' }],
}

test('dates and money are read as written', () => {
  assert.equal(toDay('27/11/24'), '2024-11-27')
  assert.equal(toDay('11/27/2024', 'mdy'), '2024-11-27')
  assert.equal(toDay('3 Dec 2026'), '2026-12-03')
  assert.equal(toDay('31/02/2026'), null)
  assert.equal(toNumber('£1,234.50'), 1234.5)
  assert.equal(toNumber('n/a'), null)
  assert.deepEqual(parseCsv('a;b\r\n"x;1";"say ""hi"""\n'), [['a', 'b'], ['x;1', 'say "hi"']])
})

test('a preview saves nothing, loading saves it once, and loading again adds nothing', async () => {
  const u = await mkUser('import', { plan: 'trial' })
  const db = userDb(u.id), sheets = await readFiles(FILES())
  const count = async () => (await as(u).q('select (select count(*) from orders)::int as orders, (select count(*) from customers)::int as customers, (select count(*) from plantings)::int as sowings'))[0]

  const preview = await runPlan(db, u.id, PLAN, sheets)
  assert.deepEqual(preview.problems, [])
  assert.equal(preview.loaded, false)
  assert.deepEqual(await count(), { orders: 0, customers: 0, sowings: 0 })

  const done = await runPlan(db, u.id, PLAN, sheets, { commit: true })
  assert.equal(done.loaded, true)
  assert.deepEqual(await count(), { orders: 4, customers: 2, sowings: 1 })       // the two spellings are one customer
  assert.equal(done.totals.sales, 56)
  assert.equal(done.totals.paid, 25)                                             // £10 cash and £15 of the part paid one
  assert.equal(done.totals.owed, 26)                                             // the £5 given free is neither
  assert.equal(done.checks[0].ok, true)
  const [h] = await as(u).q('select trays, yield_g from harvests')
  assert.deepEqual({ ...h }, { trays: 3, yield_g: null })                        // an estimate is not a weight

  const again = await runPlan(db, u.id, PLAN, sheets, { commit: true })
  assert.deepEqual(again.created, {})
  assert.equal(again.totals.in_app, done.totals.in_app)
  assert.deepEqual(await count(), { orders: 4, customers: 2, sowings: 1 })
})

test('one tab can be read in two parts, so one customer’s blank marker means something else', async () => {
  const sheets = await readFiles(FILES())
  const mill = [{ column: 'B', contains: 'mill' }]
  const ds = { type: 'sales', sheet: 's1', columns: { customer: 'B' } }
  const rows = (extra) => rowsOf({ ...ds, ...extra }, sheets).map((r) => r._row)
  assert.deepEqual(rows({ only_when: mill }), [2, 3])
  assert.deepEqual(rows({ skip_when: mill }), [4, 5])
})

test('notes after a name, "The" and "Farm Shop" do not make a second customer', async () => {
  const u = await mkUser('names', { plan: 'trial' })
  const rows = [['date', 'who', 'amount'], ['2024-03-01', 'Brookside', '3'], ['2024-03-02', 'brookside farm shop', '3'], ['2024-03-03', 'the Red Lion (paid 9.90)', '3'], ['2024-03-04', 'Red Lion', '3'], ['2024-03-05', 'Hill Farm Shop', '3']]
  const out = await runPlan(userDb(u.id), u.id, { datasets: [{ type: 'sales', sheet: 's1', columns: { date: 'A', customer: 'B', amount: 'C' }, paid_default: 'paid' }] }, await readFiles([csvFile('names.csv', rows)]), { commit: true })
  assert.equal(out.created.customers, 3)
  assert.match(out.notes.join(' '), /Farm Shop/)
})

test('a plan that does not say what a paid marker or a crop is saves nothing', async () => {
  const u = await mkUser('unsure')
  const plan = structuredClone(PLAN)
  delete plan.datasets[1].value_maps.paid['given for free']
  plan.crop_names = {}
  const out = await runPlan(userDb(u.id), u.id, plan, await readFiles(FILES()), { commit: true })
  assert.equal(out.loaded, false)
  assert.match(out.problems.join(' '), /given for free/)
  assert.match(out.problems.join(' '), /Unknown crop "Radish"/)
  assert.equal((await as(u).q('select count(*)::int as n from customers'))[0].n, 0)
})

test('a trial can bring in more history than its order limit', async () => {
  const u = await mkUser('history', { plan: 'trial' })
  const rows = [['date', 'who', 'amount'], ...Array.from({ length: 130 }, (_, i) => ['2024-03-04', `c${i}`, '3'])]
  const out = await runPlan(userDb(u.id), u.id, { datasets: [{ type: 'sales', sheet: 's1', columns: { date: 'A', customer: 'B', amount: 'C' }, paid_default: 'paid' }] }, await readFiles([csvFile('old.csv', rows)]), { commit: true })
  assert.equal(out.created.orders, 130)
  assert.equal(out.skipped_count, 0)
  // outside an upload the free history is used up, so an old order typed in now counts like any other
  const [c] = await as(u).q('select id from customers limit 1')
  const [o] = await as(u).q(`insert into orders (user_id, customer_id, order_date, delivery_date, status) values ($1,$2,'2024-03-05','2024-03-05','delivered') returning id`, [u.id, c.id])
  const { rows: [t] } = await pool.query('select history from trial_orders where order_id = $1', [o.id])
  assert.equal(t.history, false)
  // a sale dated the day they signed up was made before they moved over, so it is history too
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date())
  await runPlan(userDb(u.id), u.id, { datasets: [{ type: 'sales', sheet: 's1', columns: { date: 'A', customer: 'B', amount: 'C' }, paid_default: 'paid' }] }, await readFiles([csvFile('new.csv', [['date', 'who', 'amount'], [today, 'today buyer', '3']])]), { commit: true })
  const { rows: [n] } = await pool.query(`select t.history from trial_orders t join orders o on o.id = t.order_id where t.user_id = $1 and o.delivery_date = $2`, [u.id, today])
  assert.equal(n.history, true)
})

test('uploads go through the app, one farm’s are hidden from another, and a big file is allowed only here', async () => {
  const u = await mkUser('api'), other = await mkUser('nosy')
  const big = csvFile('big.csv', [['date', 'who', 'amount'], ...Array.from({ length: 3000 }, (_, i) => ['2024-01-01', `customer number ${i}`, '1'])])
  const up = await call(u, 'POST', '/api/import', { files: [big] })
  assert.equal(up.status, 201)
  assert.equal(up.sheets[0].rows, 3001)
  assert.equal((await call(u, 'GET', '/api/import')).upload.id, up.id)
  assert.equal((await call(other, 'GET', '/api/import')).upload, null)
  assert.equal((await call(other, 'POST', `/api/import/${up.id}/load`, {})).status, 404)
  assert.equal((await call(u, 'POST', `/api/import/${up.id}/load`, {})).status, 409)           // not read yet
  await pool.query('update imports set plan = $2 where id = $1', [up.id, JSON.stringify({ datasets: [{ type: 'sales', sheet: 's1', columns: { date: 'A', customer: 'B', amount: 'C' }, paid_default: 'paid' }], dormant_after_days: 0 })])
  const loaded = await call(u, 'POST', `/api/import/${up.id}/load`, {})
  assert.equal(loaded.status, 200)
  assert.equal(loaded.report.totals.sales, 3000)
  assert.equal((await pool.query('select sheets from imports where id = $1', [up.id])).rows[0].sheets, null)
  assert.equal((await call(u, 'POST', '/api/import', { files: [{ name: 'old.xls', data: 'eA==' }] })).status, 400)
  assert.equal((await call(u, 'PUT', '/api/settings', { currency: 'x'.repeat(30_000) })).status, 413)
})
