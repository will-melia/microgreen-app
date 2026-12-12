import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown, url } from './helpers.js'

const { addDays, isoDow, todayIso } = await import('../dates.js')
const { userDb } = await import('../db.js')
const { validatePredictions } = await import('../planting-forecast/model.js')
const { compareOrders, replay } = await import('../planting-forecast/replay.js')
const { runForecastTool } = await import('../planting-forecast/agent.js')
const { planHarvest } = await import('../harvestplan.js')
const { marginSuggestion } = await import('../planting-forecast/checks.js')
const day = (n = 0) => addDays(todayIso(), n)
const checked = (r, code = 200) => { assert.equal(r.status, code, r.error); return r }

let crop, fake, prompt, modelAnswer, failure, calls
before(async () => {
  await setup()
  crop = await mkCatalogueCrop('forecast')
  fake = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      calls++
      const body = JSON.parse(raw)
      if (body.tools) {
        const reply = body.messages.at(-1).role === 'tool'
          ? { content: 'The forecast reminder is saved.' }
          : { tool_calls: [{ index: 0, id: 'test-tool', type: 'function', function: { name: 'run_tool', arguments: JSON.stringify({
            name: 'set_forecast_absence', args: { customer: 'Irregular Cafe', first_day: day(10), last_day: day(13) } }) } }] }
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ choices: [{ delta: reply }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (failure) { res.writeHead(503).end(); return }
      prompt = JSON.parse(body.messages.at(-1).content)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ predictions: modelAnswer }) } }] }))
    })
  })
  await new Promise((done) => fake.listen(0, done))
  process.env.OPENROUTER_URL = 'http://127.0.0.1:' + fake.address().port
  process.env.OPENROUTER_API_KEY = 'test-key'
})
after(async () => {
  fake.close()
  delete process.env.OPENROUTER_URL
  delete process.env.OPENROUTER_API_KEY
  await teardown()
})

async function farm(name) {
  const u = await mkUser(name), db = userDb(u.id)
  checked(await call(u, 'PATCH', '/api/guide/' + crop, { days_to_harvest: 10, est_yield_g_per_tray: 100 }))
  const customer = checked(await call(u, 'POST', '/api/customers', { name: 'Irregular Cafe' }), 201).id
  const second = checked(await call(u, 'POST', '/api/customers', { name: 'Orders Cafe' }), 201).id
  const product = checked(await call(u, 'POST', '/api/products', { name: 'Box', crops: [{ crop_id: crop, grams: 100 }], default_price: 3 }), 201).id
  const order = async (customer_id, delivery_date, qty, status = 'confirmed') => checked(await call(u, 'POST', '/api/orders', {
    order_date: day(-21), delivery_date, customer_id, status, lines: [{ product_id: product, qty_ordered: qty, unit_price: 3 }],
  }), 201).id
  const past = await order(customer, day(-11), 7, 'delivered')
  const prediction = { customer_id: customer, product_id: product, delivery_date: day(10), qty: 3,
    reason: 'Six or seven boxes on this run.', confidence: 0.75, order_ids: [past] }
  return { u, db, customer, second, product, order, past, prediction }
}

const refresh = (u) => call(u, 'POST', '/api/planting-forecast/refresh', { manual: true })
const read = (u) => call(u, 'GET', '/api/planting-forecast')
const expected = (u, body) => call(u, 'PUT', '/api/planting-forecast/prediction', body)
const settings = (u, values) => call(u, 'PUT', '/api/settings', values)
const plan = (u) => call(u, 'GET', '/api/forecast?from=' + day() + '&to=' + day(41) + '&details=1')

test('model inputs are observed and validated, runs are cached, and only the sow list gains expected and spare trays', async () => {
  const { u, customer, second, product, prediction, order, past } = await farm('layers')
  calls = 0; failure = false
  await order(second, day(10), 2)
  assert.equal(checked(await plan(u)).items.find((item) => item.crop_id === crop).trays_to_sow, 2)
  const change = (trays) => call(u, 'POST', '/api/sow-changes', { changes: [{ crop_id: crop, days: [day()], trays }] })
  checked(await change(4))
  assert.deepEqual(checked(await plan(u)).items.map((item) => [item.trays_to_sow, item.spare_to_sow]), [[4, 0]])
  checked(await change(null))
  checked(await settings(u, { forecast_enabled: true, forecast_margin: 50 }))
  modelAnswer = [prediction, { ...prediction, delivery_date: day(11), qty: 5000 },
    { ...prediction, delivery_date: day(12), order_ids: [123456789] }]
  assert.equal(checked(await refresh(u)).state, 'ready')
  assert.equal(checked(await refresh(u)).state, 'ready')
  assert.equal(calls, 1)
  assert.ok(prompt.customers.find((c) => c.id === customer).history.some((r) => r[0] === past && r[3] === 7))
  assert.deepEqual(prompt.customers.map((c) => c.id), [customer])                  // one customer a call
  assert.ok(!prompt.real.some((o) => o.customer_id === second))                    // with only their own orders
  const status = checked(await read(u))
  assert.deepEqual(status.forecast.rows.map((p) => [p.qty, p.order_ids]), [[3, [past]]])
  assert.ok(status.growing.some((r) => r.expected === 3 && r.spare === 2))
  const one = checked(await plan(u)).items.find((item) => item.crop_id === crop)
  assert.deepEqual([one.confirmed_to_sow, one.expected_to_sow, one.spare_to_sow, one.trays_to_sow], [2, 3, 2, 7])
  assert.equal(one.deliveries.find((d) => d.prediction)?.prediction.product_id, product)
  assert.equal(checked(await call(u, 'GET', '/api/orders')).count, 2)
  const cut = checked(await call(u, 'GET', '/api/harvest-plan?from=' + day(10) + '&to=' + day(10)))
  const real = cut.days.flatMap((d) => d.items).find((i) => i.crop_id === crop)
  assert.equal(real.grams_needed, 200)

  const sown = await call(u, 'POST', '/api/sow', { key: 'forecast-test-sow', rows: [{ crop_id: crop, groups: [{ trays: 2 }, { trays: 5, forecast_surplus: true }] }] })
  assert.equal(checked(sown, 201).trays, 7)
  assert.deepEqual((await as(u).q('select trays, forecast_surplus from plantings order by id')).map((p) => [p.trays, p.forecast_surplus]), [[2, false], [5, true]])
  assert.equal(checked(await plan(u)).items[0].trays_to_sow, 0)
  assert.ok((await as(u).q('select locked from planting_forecast_checks'))[0]?.locked)

  await order(customer, day(11), 3)
  assert.deepEqual(checked(await read(u)).forecast.rows, [])
  assert.equal(checked(await plan(u)).items.reduce((n, r) => n + r.expected_trays, 0), 0)
  checked(await settings(u, { forecast_enabled: false }))
  assert.equal(checked(await read(u)).forecast.state, 'off')
})

test('manual changes persist and real deliveries, closures and model outages take precedence', async () => {
  const { u, db, customer, product, prediction, order } = await farm('overrides')
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]; failure = false
  checked(await refresh(u))
  checked(await expected(u, { ...prediction, qty: 5 }))
  assert.deepEqual(checked(await read(u)).forecast.rows.map((p) => [p.qty, p.manual]), [[5, true]])
  checked(await expected(u, { ...prediction, qty: 0 }))
  checked(await refresh(u))
  assert.equal(prompt.edits[0].qty, 0)
  assert.equal(checked(await read(u)).forecast.rows.length, 0)
  const another = await mkUser('another-farm')
  checked(await settings(another, { forecast_enabled: true }))
  const denied = await expected(another, { ...prediction, qty: 7 })
  assert.equal(denied.status, 400)
  checked(await expected(u, { ...prediction, qty: null }))
  checked(await settings(u, { delivery_days: [isoDow(day(10))] }))
  assert.equal((await expected(u, { ...prediction, delivery_date: day(11), qty: 2 })).status, 400)
  assert.equal((await runForecastTool(db, u.id, day(), 'set_forecast_absence', {
    customer: 'Irregular Cafe', first_day: day(10), last_day: day(12),
  })).ok, true)
  assert.equal((await expected(u, { ...prediction, qty: 2 })).status, 400)
  assert.equal((await runForecastTool(db, u.id, day(), 'set_forecast_margin', { percentage: 12 })).percentage, 12)
  await order(customer, day(10), 3)
  failure = true
  assert.equal(checked(await refresh(u)).state, 'unavailable')
  const unavailable = checked(await read(u)).forecast
  assert.ok(unavailable.last_updated)
  assert.equal(unavailable.state, 'unavailable')
  assert.deepEqual(unavailable.rows, [])
  assert.ok(checked(await plan(u)).items.every((r) => r.expected_to_sow === 0))
  assert.deepEqual(await as(u).q('select qty from planting_forecast_edits where product_id=$1', [product]), [])
})

test('chat saves a customer absence in the forecast without creating an order', async () => {
  const { u } = await farm('forecast-chat')
  const result = await fetch(url() + '/api/agent/chat', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + u.token },
    body: JSON.stringify({ message: 'Irregular Cafe is away from next week.' }) })
  assert.equal(result.status, 200)
  assert.match(await result.text(), /reminder is saved/)
  assert.equal((await as(u).q('select * from planting_forecast_absences')).length, 1)
  assert.equal(checked(await call(u, 'GET', '/api/orders')).count, 1)
})

test('forecast stock can fill a real order but is never harvested as last-day surplus', () => {
  const stock = [{ planting_id: 1, crop_id: crop, sown_on: day(-10), opens_on: day(), final_on: day(), left: 5, forecast_surplus: true }]
  const crops = new Map([[crop, { g_per_tray: 100, name: 'Forecast' }]])
  const base = { cut: [], from: day(), to: day(1), sowings: stock, crops }
  assert.ok(planHarvest(base).every((d) => d.items.length === 0))
  const actual = planHarvest({ ...base, needs: [{ crop_id: crop, date: day(), grams: 170 }, { crop_id: crop, date: day(1), grams: 100 }] })
  assert.equal(actual[0].items[0].suggested, 2)
  assert.equal(actual[0].items[0].spare, 0)
  assert.equal(actual[1].items[0].available, 0)
})

test('validates model product quantities, confidence and evidence, and cannot count one observed sale twice', () => {
  const p = { customer_id: 1, product_id: 7, delivery_date: day(2), qty: 4, order_ids: [5], confidence: 0.5, reason: 'Recent visit' }
  const pack = { customers: [{ id: 1, history: [[5, day(-5), 7, 3]] }], products: [{ id: 7 }],
    from: day(), through: day(20), delivery_days: [], real: [], breaks: [], edits: [] }
  assert.deepEqual(validatePredictions(pack, [{ ...p, qty: 6 }, { ...p, qty: 4.1 }, { ...p, confidence: 1.1 }, p]), [p])
  const results = compareOrders([p, { ...p, delivery_date: day(6) }], [{ ...p, delivery_date: day(3), qty: 5 }])
  assert.equal(results.covered_units, 5)
  assert.equal(results.surplus[0].qty, 3)
  assert.equal(marginSuggestion([{ sow_on: day(), actual: { rows: [] } }]), null)
})

test('replay reports no score when there were no frozen evidence snapshots', async () => {
  const { u, db } = await farm('replay')
  const result = await replay(db, u.id, { from: day(-80), to: day() })
  assert.deepEqual(result.windows, [])
  assert.match(result.note, /no settled/i)
})

test('replay compares a recorded evidence pack with later orders and can compare another model', async () => {
  const { u, db, customer, product, past, order } = await farm('replay-frozen')
  const from = day(-30), through = day(-13), actualDay = day(-19)
  const olderOrder = await order(customer, actualDay, 5, 'delivered')
  const recorded = { customer_id: customer, product_id: product, delivery_date: actualDay, qty: 4 }
  const evidence = { from, through, customers: [{ id: customer, history: [] }], real: [] }
  await as(u).q(`insert into planting_forecast_runs (user_id,as_of,through,evidence_hash,model,predictions,evidence)
    values($1,$2,$3,'frozen-evidence','first',$4,$5)`, [u.id, from, through, JSON.stringify([recorded]), evidence])
  const result = await replay(db, u.id, { from, to: day(), models: ['second'], predictor: async (pack) => {
    assert.equal(pack.from, from)
    assert.ok(!JSON.stringify(pack).includes('"qty":5'))
    return [{ ...recorded, qty: 5 }]
  } })
  assert.deepEqual(result.windows[0].results.map((r) => [r.model, r.actual_units, r.covered_units, r.modelled_surplus_trays]),
    [['first', 5, 4, 0], ['second', 5, 5, 0]])
  assert.ok(olderOrder !== past)
})

test('a settled sowing check reports observed crop demand and leaves the margin unset with thin evidence', async () => {
  const { u, customer, product, order } = await farm('forecast-check')
  const sow_on = day(-29), delivery = day(-19)
  await order(customer, delivery, 5, 'delivered')
  const prediction = { customer_id: customer, product_id: product, delivery_date: delivery, qty: 4 }
  const plan = { customers: [{ id: customer, terms: 'invoice' }], cut: [], ahead: 0,
    items: [{ crop_id: crop, crop_name: 'Radish', sow_by: sow_on, days_to_harvest: 10,
      deliveries: [{ date: delivery, prediction }], grams_needed: 400, expected_grams: 400,
      yield_g_per_tray: 100, confirmed_trays: 0, planned_trays: 4, already_sown: 0 }] }
  await as(u).q(`insert into planting_forecast_checks (user_id,sow_on,through,plan,predictions,locked)
    values($1,$2,$3,$4,$5,true)`, [u.id, sow_on, delivery, plan, JSON.stringify([prediction])])
  const result = checked(await read(u))
  assert.ok(result.checks[0].checked_at)
  const [row] = result.checks[0].actual.rows
  assert.deepEqual([row.predicted_grams, row.actual_grams, row.baseline_covered_grams, row.forecast_covered_grams], [400, 500, 0, 400])
  assert.equal(result.margin_suggestion, null)
})
