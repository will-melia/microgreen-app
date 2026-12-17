import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, test } from 'node:test'
import { as, call, mkCatalogueCrop, mkUser, setup, teardown, url } from './helpers.js'

const { addDays, isoDow, todayIso } = await import('../dates.js')
const { userDb } = await import('../db.js')
const { validatePredictions } = await import('../planting-forecast/model.js')
const { cropThrough, customerSales } = await import('../planting-forecast/evidence.js')
const { refreshForecast } = await import('../planting-forecast/store.js')
const { createToolbox } = await import('../agent/tools/toolbox.js')
const { compareOrders, replay } = await import('../planting-forecast/replay.js')
const { runForecastTool } = await import('../planting-forecast/agent.js')
const { planHarvest } = await import('../harvestplan.js')
const { marginSuggestion } = await import('../planting-forecast/checks.js')
const day = (n = 0) => addDays(todayIso(), n)
const checked = (r, code = 200) => { assert.equal(r.status, code, r.error); return r }

let crop, fake, prompt, modelAnswer, failure, calls, hold, receivedForecast, forecasts = 0
before(async () => {
  await setup()
  crop = await mkCatalogueCrop('forecast')
  fake = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', async () => {
      calls++
      const body = JSON.parse(raw)
      if (body.tools && body.messages.some((m) => m.role === 'user' && m.content === 'make two changes')) {
        const done = body.messages.filter((m) => m.role === 'tool').length
        if (done === 1) await new Promise((resolve) => setTimeout(resolve, 2500))       // longer than the forecast's own delay
        const reply = done < 2 ? { tool_calls: [{ index: 0, id: 'change-' + done, type: 'function', function: { name: 'run_tool', arguments: JSON.stringify({
          name: 'change_expected_order', args: { customer: 'Irregular Cafe', product: 'Box', delivery_date: day(10), qty: 4 + done } }) } }] }
          : { content: 'Both changed.' }
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ choices: [{ delta: reply }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (body.tools) {
        const run = body.messages.some((m) => m.role === 'user' && m.content === 'run the forecast')
        const response = body.messages.find((m) => m.role === 'tool')
        if (run && response) receivedForecast = JSON.parse(response.content)
        const reply = run ? response
          ? { content: 'Forecast finished.' }
          : { tool_calls: [{ index: 0, id: 'refresh-test', type: 'function', function: { name: 'run_tool', arguments: JSON.stringify({
            name: 'run_planting_forecast', args: {} }) } }] }
          : body.messages.at(-1).role === 'tool'
          ? { content: 'The forecast reminder is saved.' }
          : { tool_calls: [{ index: 0, id: 'test-tool', type: 'function', function: { name: 'run_tool', arguments: JSON.stringify({
            name: 'set_forecast_absence', args: { customer: 'Irregular Cafe', first_day: day(10), last_day: day(13) } }) } }] }
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ choices: [{ delta: reply }] })}\n\ndata: [DONE]\n\n`)
        return
      }
      if (failure) { res.writeHead(503).end(); return }
      if (body.messages[0].content.startsWith('Forecast unplaced orders')) forecasts++
      prompt = JSON.parse(body.messages.at(-1).content)
      if (hold && prompt.customers[0].id === hold.id) await hold.gate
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
  assert.deepEqual(validatePredictions(pack, [{ ...p, qty: 9 }, { ...p, qty: 4.1 }, { ...p, confidence: 1.1 }, p]), [p])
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

test('farm instructions reach the model, force a fresh run, stay for automatic runs and can be cleared', async () => {
  const { u, db, second, prediction, order } = await farm('told')
  const run = (instructions, manual = true) => call(u, 'POST', '/api/planting-forecast/refresh', { manual, instructions })
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]; failure = false; calls = 0
  checked(await run())
  assert.equal(prompt.instructions_from_farm, undefined)
  assert.equal(checked(await run('  Christmas week: expect about double  ')).instructions, 'Christmas week: expect about double')
  assert.equal(calls, 2)                                                          // no record changed, still a new run
  assert.equal(prompt.instructions_from_farm, 'Christmas week: expect about double')

  await refreshForecast(db, u.id)                                                 // the automatic run, nothing changed
  assert.equal(calls, 2)
  await order(second, day(10), 2)
  modelAnswer = [{ ...prediction, qty: 5000 }]                                    // instructions never lift the checks
  await refreshForecast(db, u.id)
  assert.equal(calls, 3)
  assert.equal(prompt.instructions_from_farm, 'Christmas week: expect about double')
  assert.deepEqual(checked(await read(u)).forecast.rows, [])
  assert.equal(checked(await read(u)).instructions, 'Christmas week: expect about double')
  assert.equal(checked(await call(u, 'GET', '/api/orders')).count, 2)

  assert.equal((await run('x'.repeat(401))).status, 400)
  assert.equal(checked(await read(u)).instructions, 'Christmas week: expect about double')
  const another = await mkUser('told-nothing')
  assert.equal(checked(await read(another)).instructions, '')

  // a run already going does not lose them
  await as(u).tx(async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtextextended('planting-forecast:' || $1, 0))", [u.id])
    const busy = checked(await run('Leave out Orders Cafe'), 202)
    assert.deepEqual([busy.state, busy.instructions], ['updating', 'Leave out Orders Cafe'])
  })
  await refreshForecast(db, u.id)
  assert.equal(prompt.instructions_from_farm, 'Leave out Orders Cafe')

  modelAnswer = [prediction]
  assert.equal(checked(await run('')).instructions, '')
  assert.equal(prompt.instructions_from_farm, undefined)
  assert.equal(checked(await read(u)).instructions, '')
})

test('the assistant runs the forecast with instructions, sees them, can undo them and waits for a slow run', async () => {
  const { u, db, prediction } = await farm('told-by-chat')
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]; failure = false
  const { port } = new URL(url())
  const req = { db, socket: { localAddress: '127.0.0.1', localPort: port }, get: () => 'Bearer ' + u.token }
  let turn = 0
  const tool = (name, args = {}) => createToolbox(req, { chatId: 'told-by-chat', requestId: 'turn-' + ++turn, today: day(), message: 'do it' })
    .run('run_tool', { name, args })
  const seen = async () => (await tool('get_expected_orders')).data.instructions

  assert.equal(await seen(), 'none')
  const ran = await tool('run_planting_forecast', { instructions: 'Expect double next Friday' })
  assert.equal(ran.ok, true, ran.error)
  assert.match(ran.message, /Expect double next Friday.*Updated the planting forecast/)
  assert.equal(prompt.instructions_from_farm, 'Expect double next Friday')
  const scoped = await tool('get_expected_orders', { customer: 'Irregular Cafe', include_sales: true })
  assert.equal(scoped.ok, true, scoped.error)
  assert.deepEqual(scoped.data.last_run_basis.observed.products[0].latest_units, [7])
  assert.equal(scoped.data.sales_by_customer.customers.length, 1)
  assert.deepEqual(scoped.data.sales_by_customer.customers[0].weekly.filter(Boolean), [[21, 7]])
  assert.deepEqual((await tool('get_expected_orders', { include_sales: true })).data.sales_by_customer, prompt.sales.by_customer)
  assert.equal(scoped.data.last_run_context.demand_instructions, 'Expect double next Friday')
  assert.equal(await seen(), 'Expect double next Friday')
  assert.match((await tool('run_planting_forecast')).message, /Expect double next Friday/)

  assert.equal((await tool('run_planting_forecast', { instructions: 'Something else' })).ok, true)
  const undone = await tool('undo_last_action')
  assert.equal(undone.ok, true, undone.error)
  assert.equal(await seen(), 'Expect double next Friday')

  process.env.FORECAST_WAIT_MS = '1'
  try {
    const slow = await tool('run_planting_forecast', { instructions: 'Quiet week' })
    assert.match(slow.message, /Updated the planting forecast/)
    assert.equal(slow.state, 'ready')
    assert.equal(slow.delivery_count, 1)
    assert.ok(slow.finished_at)
  } finally { delete process.env.FORECAST_WAIT_MS }
  const applied = () => as(u).q("select 1 from planting_forecast_runs where evidence->>'instructions_from_farm' = 'Quiet week'")
  assert.equal((await applied()).length, 1)
})

test('predictions follow a day whose standing deliveries were all moved, without a new model run', async () => {
  const { u, db, second, product, prediction, order } = await farm('forecast-moved')
  const third = checked(await call(u, 'POST', '/api/customers', { name: 'Third Cafe' }), 201).id
  const usual = day(10), moved = day(8)
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]; calls = 0; failure = false
  assert.equal(checked(await refresh(u)).state, 'ready')
  const shown = async () => checked(await read(u)).forecast.rows.map((p) => p.delivery_date)
  const toRota = async (customer) => {
    const id = await order(customer, usual, 1)
    await as(u).q("update orders set source='rota', rota_date=$2, delivery_date=$3 where id=$1", [id, usual, moved])
  }
  await toRota(second)
  assert.deepEqual(await shown(), [usual])                    // one customer's own change moves nobody else
  await toRota(third)
  assert.deepEqual(await shown(), [moved])
  assert.equal(calls, 1)
})


test('each crop is predicted only as far as sowing it in the next ten days reaches, to the end of that harvest week', () => {
  const farm = { planting_days: [2, 5], delivery_days: [2, 5], harvest_days: [1, 4] }
  const saturday = '2026-12-12'                                   // the next ten days end Mon 21 Dec: the last sowing day is Fri 18
  assert.equal(cropThrough(farm, { days: 7 }, saturday), '2026-12-27')
  assert.equal(cropThrough(farm, { days: 21 }, saturday), '2027-01-10')
  assert.equal(cropThrough(farm, { days: 7, sow_day: 2 }, saturday), '2026-12-27')   // Tue 15 + 7 = Tue 22
  assert.equal(cropThrough(farm, { days: 9 }, saturday), '2027-01-03')               // Sun 27 has no delivery: Tue 29, so that week
})

test('a slow crop is predicted further ahead than a quick one, and what you add yourself always counts', async () => {
  const { u, customer, product, prediction } = await farm('reach')                                  // the box's crop takes 10 days
  const slow = await mkCatalogueCrop('forecast-slow')
  checked(await call(u, 'PATCH', '/api/guide/' + slow, { days_to_harvest: 24, est_yield_g_per_tray: 100 }))
  const late = checked(await call(u, 'POST', '/api/products', { name: 'Slow box', crops: [{ crop_id: slow, grams: 100 }], default_price: 3 }), 201).id
  const before = checked(await call(u, 'POST', '/api/orders', { order_date: day(-21), delivery_date: day(-11), customer_id: customer,
    status: 'delivered', lines: [{ product_id: late, qty_ordered: 3, unit_price: 3 }] }), 201).id
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [{ ...prediction, delivery_date: day(30) }, { ...prediction, product_id: late, delivery_date: day(30), order_ids: [before] }]
  checked(await refresh(u))
  assert.deepEqual(checked(await read(u)).forecast.rows.map((p) => p.product_id), [late])
  checked(await expected(u, { ...prediction, delivery_date: day(30), qty: 2 }))
  assert.deepEqual(checked(await read(u)).forecast.rows.map((p) => p.product_id).sort(), [product, late].sort())
})

test('agent confirmation and cancellation replace cached and fresh predictions only for the affected delivery', async () => {
  const { u, db, prediction } = await farm('cancel-predicted')
  checked(await settings(u, { forecast_enabled: true }))
  const firstPrediction = { ...prediction, delivery_date: day(3) }
  modelAnswer = [firstPrediction, prediction]; failure = false
  checked(await refresh(u))
  const req = { db, socket: { localAddress: '127.0.0.1', localPort: new URL(url()).port }, get: () => 'Bearer ' + u.token }
  const act = (name) => createToolbox(req, { today: day(), message: 'do it' })
    .run('run_tool', { name, args: { customer: 'Irregular Cafe', delivery_date: day(3) } })
  const confirmed = await act('confirm_expected_order')
  assert.ok(confirmed.ok, confirmed.error)
  assert.equal((await act('confirm_expected_order')).ok, false)
  const cancelled = await act('cancel_order')
  assert.ok(cancelled.ok, cancelled.error)
  const dates = async () => checked(await read(u)).forecast.rows.map((p) => p.delivery_date)
  assert.deepEqual(await dates(), [day(10)])
  assert.equal((await expected(u, firstPrediction)).status, 409)
  checked(await refresh(u))
  assert.deepEqual(prompt.cancellations.map((o) => o.delivery_date), [day(3)])
  assert.deepEqual(await dates(), [day(10)])
  assert.equal((await act('put_order_back')).ok, true)
  checked(await refresh(u))
  assert.deepEqual(prompt.cancellations, [])
  assert.deepEqual(await dates(), [day(10)])
})

test('two simultaneous confirmations create one real delivery, and a stale quantity is rejected', async () => {
  const { u, customer, product, prediction } = await farm('confirm-race')
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]; failure = false
  checked(await refresh(u))
  const confirm = (qty) => call(u, 'POST', '/api/orders', {
    from_prediction: true, customer_id: customer, delivery_date: prediction.delivery_date,
    lines: [{ product_id: product, qty_ordered: qty }],
  })
  assert.equal((await confirm(prediction.qty + 1)).status, 409)
  const both = await Promise.all([confirm(prediction.qty), confirm(prediction.qty)])
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409])
  assert.equal(checked(await call(u, 'GET', '/api/orders')).count, 2)
})

test('undo during a forecast cannot publish the paused snapshot, and exact reversions reuse the previous run', async () => {
  const { u, db, prediction, customer } = await farm('forecast-race')
  checked(await settings(u, { forecast_enabled: true }))
  await refreshForecast(db, u.id, { predictor: async () => [prediction] })
  const pause = () => db.query('insert into planting_forecast_absences(user_id,customer_id,first_day,last_day) values ($1,$2,$3,$4)', [u.id, customer, day(), day(12)])
  const undo = () => db.query('delete from planting_forecast_absences where user_id=$1', [u.id])
  await pause()
  assert.equal((await refreshForecast(db, u.id, { predictor: async () => { await undo(); return [] } })).state, 'updating')
  assert.equal(checked(await read(u)).forecast.rows.length, 1)
  await pause()
  await refreshForecast(db, u.id, { predictor: async () => [] })
  assert.equal(checked(await read(u)).forecast.rows.length, 0)
  await undo()
  await refreshForecast(db, u.id, { predictor: async () => [] })
  assert.equal(checked(await read(u)).forecast.rows.length, 1)
})

test('a seasonal decline constrains an unsupported rebound, without turning revenue into units', async () => {
  const { seasonalSales } = await import('../planting-forecast/evidence.js')
  const months = [{ month: '2025-12', weeks: 3, average: 160.75 }, { month: '2026-01', weeks: 3, average: 113.63 }]
  const from = '2026-12-13', through = '2027-01-10'
  const seasonal_sales = seasonalSales(months, from, through)
  assert.equal(seasonal_sales[0].change_percent, -29)
  assert.deepEqual(seasonalSales(months.slice(1), from, through), [])
  const history = [[1, '2026-11-06', 2, 10], [2, '2026-11-27', 2, 13], [3, '2026-12-04', 2, 16], [4, '2026-12-11', 2, 15]]
  const pack = { from, through, customers: [{ id: 1, history, seasonal_sales }], products: [{ id: 2 }], delivery_days: [], breaks: [], edits: [],
    real: [{ customer_id: 1, delivery_date: '2026-12-17', items: [[2, 24]] }] }
  const row = { customer_id: 1, product_id: 2, delivery_date: '2027-01-08', qty: 22, reason: 'Back to normal', confidence: 0.9, order_ids: [1] }
  const [checkedLine] = validatePredictions(pack, [row])
  assert.equal(checkedLine.qty, 16)
  assert.match(checkedLine.reason, /29%/)
  assert.equal(validatePredictions(pack, [{ ...row, qty: 14 }])[0].qty, 14)
  assert.equal(validatePredictions({ ...pack, instructions_from_farm: 'Sunflower yield is now 200 g per tray (reduced from 250 g).' }, [row])[0].qty, 16)
  assert.equal(validatePredictions({ ...pack, instructions_from_farm: 'Expect a larger event' }, [row])[0].qty, 22)
  assert.equal(validatePredictions(pack, [{ ...row, delivery_date: '2026-12-18' }]).length, 0)
})


test('chat streams customer progress and only gives the model committed forecast results', { timeout: 120000 }, async () => {
  const { u, prediction, second, order } = await farm('stream-run')
  const other = await mkUser('progress-isolation')
  checked(await settings(u, { forecast_enabled: true }))
  await order(second, day(-8), 3, 'delivered')
  const status = async (user) => checked(await call(user, 'GET', '/api/planting-forecast/status'))
  const gate = Promise.withResolvers()
  hold = { id: second, gate: gate.promise }
  receivedForecast = undefined
  modelAnswer = [prediction]
  failure = false
  process.env.FORECAST_WAIT_MS = '1'
  try {
    const chat = await fetch(url() + '/api/agent/chat', { method: 'POST',
      headers: { accept: 'application/x-ndjson', 'content-type': 'application/json', authorization: 'Bearer ' + u.token },
      body: JSON.stringify({ message: 'run the forecast', chat_id: 'follow-test' }) })
    const reader = chat.body.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    while (!text.includes('1 of 2 customers checked')) {
      const chunk = await reader.read()
      assert.ok(!chunk.done, text)
      text += chunk.value
    }
    assert.doesNotMatch(text, /"reply"/)
    assert.equal(receivedForecast, undefined)
    const current = await status(u)
    assert.equal(current.progress.completed, 1)
    assert.equal(current.progress.total, 2)
    assert.equal(current.updating, true)
    assert.equal((await status(other)).progress, null)
    assert.equal((await status(other)).run_id, null)
    // Optional real-time run crosses the old 90-second chat timeout.
    if (process.env.TEST_SLOW_FORECAST === '1') await new Promise((resolve) => setTimeout(resolve, 92000))
    gate.resolve()
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += chunk.value
    if (process.env.TEST_SLOW_FORECAST === '1') assert.ok(text.match(/1 of 2 customers checked/g).length >= 10)
    assert.match(text, /2 of 2 customers checked/)
    assert.match(text, /Forecast finished/)
    const done = await status(u)
    assert.equal(done.updating, false)
    assert.equal(done.last_run.completed, 2)
    assert.equal(done.last_run.failed, 0)
    assert.ok(done.last_run.duration_ms > 0)
    assert.equal(done.finished_at, done.last_updated)
    assert.equal(receivedForecast.state, 'ready')
    assert.equal(receivedForecast.finished_at, done.finished_at)
    assert.equal(receivedForecast.delivery_count, 1)
    assert.equal(receivedForecast.units, prediction.qty)
    assert.equal(checked(await read(u)).forecast.run_id, done.run_id)
  } finally {
    gate.resolve()
    hold = undefined
    delete process.env.FORECAST_WAIT_MS
  }
})

test('a failed run ends the chat with a failure and keeps the previous success timestamp', async () => {
  const { u, prediction, second, order } = await farm('stream-failure')
  checked(await settings(u, { forecast_enabled: true }))
  failure = false
  modelAnswer = [prediction]
  checked(await refresh(u))
  const previous = checked(await read(u)).forecast.last_updated
  await order(second, day(10), 3)
  failure = true
  try {
    const response = await fetch(url() + '/api/agent/chat', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + u.token },
      body: JSON.stringify({ message: 'run the forecast', chat_id: 'failed-test' }) })
    assert.match(await response.text(), /forecast failed/i)
    const status = checked(await call(u, 'GET', '/api/planting-forecast/status'))
    assert.equal(status.updating, false)
    assert.equal(status.state, 'unavailable')
    assert.equal(status.last_updated, previous)
    assert.equal(status.last_run.failed, 1)
    assert.equal(receivedForecast.state, 'unavailable')
  } finally { failure = false }
})

test('chat follows a queued replacement through commit without publishing the superseded result', { timeout: 15000 }, async () => {
  const { u, db, prediction, second, order } = await farm('queue-follow')
  const { queueForecast } = await import('../planting-forecast/store.js')
  const { settledForecast } = await import('../agent/forecast.js')
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]
  failure = false
  let followed
  const events = []
  const first = await refreshForecast(db, u.id, { predictor: async () => {
    await order(second, day(6), 2)
    queueForecast(db, u.id)
    followed = settledForecast(db, day(), (label) => events.push(label))
    return []
  } })
  assert.equal(first.state, 'updating')
  const final = await followed
  assert.equal(final.state, 'ready')
  assert.equal(final.delivery_count, 1)
  assert.ok(events.some((e) => e === 'Forecast queued'))
  assert.ok(events.some((e) => e === 'Saving predictions'))
  assert.equal((await as(u).q('select id from planting_forecast_runs')).length, 1)
})

test('a change while the model is working stops that run at once, and a change that makes no difference leaves it', { timeout: 20000 }, async () => {
  const { u, db, prediction, customer, second, order } = await farm('stale-run')
  const { queueForecast } = await import('../planting-forecast/store.js')
  const { settledForecast } = await import('../agent/forecast.js')
  const wait = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value))
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]
  failure = false
  let release
  hold = { id: customer, gate: new Promise((resolve) => { release = resolve }) }
  const before = calls
  const first = refreshForecast(db, u.id)
  while (calls === before) await wait(20)

  queueForecast(db, u.id)
  assert.equal(await Promise.race([first, wait(2500, 'still running')]), 'still running')

  await order(second, day(6), 2)
  queueForecast(db, u.id)
  assert.equal((await first).state, 'updating')          // without the model ever answering
  hold = null
  release()
  assert.equal((await settledForecast(db, day())).state, 'ready')
  const runs = await as(u).q('select failed from planting_forecast_runs')
  assert.deepEqual(runs.map((r) => r.failed), [false])
})

test('several changes in one chat are forecast together, once', { timeout: 30000 }, async () => {
  const { u, db, prediction } = await farm('one-run')
  checked(await settings(u, { forecast_enabled: true }))
  modelAnswer = [prediction]
  failure = false
  await refreshForecast(db, u.id)
  const before = forecasts
  process.env.NODE_ENV = 'development'                  // the automatic run after a change is switched off under test
  try {
    const r = await fetch(url() + '/api/agent/chat', { method: 'POST', body: JSON.stringify({ message: 'make two changes' }),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + u.token } })
    assert.match(await r.text(), /Both changed/)
    await new Promise((resolve) => setTimeout(resolve, 2500))
  } finally { process.env.NODE_ENV = 'test' }
  assert.equal(forecasts - before, 1)
})

test('model gets six farm-wide weeks and a separate week to date, with only the target history', async () => {
  const { u, customer, second, order, prediction } = await farm('sales-context')
  const other = await farm('other-sales-context')
  await order(second, day(-7), 4, 'delivered')
  await order(second, day(1), 75)
  await order(second, day(), 3, 'delivered')
  checked(await settings(u, { forecast_enabled: true }))
  failure = false
  modelAnswer = [prediction]
  checked(await refresh(u))
  const sales = prompt.sales.by_customer
  assert.equal(prompt.customers.length, 1)
  assert.equal(sales.currency, 'GBP')
  assert.deepEqual(sales.customers[1].sales, [[day(-7), 12, 4], [day(), 9, 3]])
  assert.deepEqual(sales.customers[0].sales, [[day(-11), 21, 7]])
  assert.equal(prompt.sales.baseline.total, 33)
  assert.equal(prompt.sales.weekly_gbp, undefined)
  assert.equal(prompt.from, day())
  assert.equal(prompt.calendar.at(-1).through, prompt.through)
  assert.equal(prompt.calendar.reduce((sum, w) => sum + w.farm_scheduled_value, 0), 234)
  assert.ok(prompt.calendar.flatMap((w) => w.customer_deliveries).every((o) => o.customer_id === prompt.customers[0].id))
  assert.equal(sales.week_starts.length, 6)
  assert.equal(sales.week_starts[5], day(-6 - isoDow(day())))
  assert.deepEqual(sales.current_week, { from: day(1 - isoDow(day())), through: day() })
  assert.deepEqual(sales.customers.map((c) => c.customer_id), [customer, second])
  assert.ok(!sales.customers.some((c) => c.customer_id === other.customer))
  assert.deepEqual(sales.customers[0].weekly.filter(Boolean), [[21, 7]])
  assert.deepEqual(sales.customers[1].weekly.filter(Boolean), [[12, 4]])
  assert.deepEqual(sales.customers[1].week_to_date, [9, 3])
  assert.deepEqual(sales.farm.week_to_date, [9, 3])
  assert.equal(sales.farm.weekly.filter(Boolean).reduce((sum, pair) => sum + pair[1], 0), 11)
  const [row] = await as(u).q("select evidence->'sales'->'by_customer' as saved from planting_forecast_runs")
  assert.deepEqual(row.saved, sales)
})

test('sales use booked weeks, actual returns, receipts and counted shops without double counting', async () => {
  const u = await mkUser('sales-edges'), db = userDb(u.id)
  const buyer = checked(await call(u, 'POST', '/api/customers', { name: 'Weekly' }), 201).id
  const shop = checked(await call(u, 'POST', '/api/customers', { name: 'Farm Shop', terms: 'sale_and_return' }), 201).id
  const record = async (who, date, qty, { status = 'delivered', booked = null, receipt = false, returned = 0,
    charge = 0, stock = false, sold = null, bill = null } = {}) => {
    const [o] = await as(u).q(`insert into orders(user_id,customer_id,order_date,delivery_date,booked_on,status,delivery_charge,shop_stock,shop_left,shop_bill_for)
      values ($1,$2,$3,$3,$4,$5,$6,$7,$7,$8) returning id`, [u.id, who, date, booked, status, charge, stock, bill])
    await as(u).q(`insert into order_lines(user_id,order_id,crop_id,unit,qty_ordered,qty_delivered,qty_returned,unit_price,shop_sold)
      values ($1,$2,$3,$4,$5,$5,$6,2.55,$7)`, [u.id, o.id, crop, receipt ? 'receipt' : 'each', qty, returned, sold])
    return o.id
  }
  await record(buyer, '2026-11-22', 50)
  await record(buyer, '2026-11-23', 6, { returned: 2, charge: 1.25 })
  await record(buyer, '2026-11-29', 2, { booked: '2026-11-30' })
  await record(buyer, '2026-12-07', 1, { receipt: true })
  await record(buyer, '2026-12-14', 50, { status: 'cancelled' })
  await record(buyer, '2026-12-15', 50, { status: 'confirmed' })
  await record(buyer, '2026-12-16', 50, { status: 'draft' })
  await record(shop, '2026-12-21', 8, { stock: true, status: 'draft', sold: 0 })
  await record(shop, '2026-12-22', 8, { stock: true, status: 'draft' })
  const drop = await record(shop, '2027-01-01', 8, { stock: true, status: 'draft', sold: 4 })
  await record(shop, '2027-01-02', 4, { bill: drop })
  await record(buyer, '2027-01-06', 1)
  await record(buyer, '2027-01-07', 50, { booked: '2027-01-04' })
  await record(buyer, '2027-01-04', 50, { booked: '2027-01-07' })
  const sales = await customerSales(db, u.id, '2027-01-06', 'GBP', [])
  assert.deepEqual(sales.farm.weekly, [[11.45, 4], [5.1, 2], [2.55, null], null, [null, 0], [10.2, 4]])
  assert.deepEqual(sales.farm.week_to_date, [2.55, 1])
  assert.equal(sales.customers.length, 2)
})

test('four recent deliveries protect weekly and alternate visits across customer types without creating extras', async () => {
  const { recurringSlots } = await import('../planting-forecast/cadence.js')
  const { packFor } = await import('../planting-forecast/model.js')
  const pack = { from: '2026-05-04', through: '2026-05-31', delivery_days: [1, 3, 4, 5],
    edits: [], real: [], breaks: [], products: [{ id: 1 }, { id: 2 }],
    pages: [{ path: '/people/team', note: 'irrelevant' }], sales: { weekly_gbp: [['2017-02-20', 400]] } }
  for (const customer_type of ['online', 'private', 'market', 'restaurant', 'farm_shop', 'other']) {
    const c = { id: 5, customer_type, standing: [], order_pattern: 'random',
      history: [1, 2, 3, 4].map((id) => [id, addDays('2026-04-10', (id - 1) * 7), 1, id === 4 ? 2 : 1]) }
    c.recurring = recurringSlots(c, pack)
    const one = packFor(pack, c)
    assert.deepEqual(one.pages, [])
    assert.equal(one.sales.weekly_gbp, undefined)
    assert.deepEqual(one.products, [{ id: 1 }])
    const visit = { customer_id: 5, product_id: 1, delivery_date: '2026-05-06', qty: 2, confidence: 0.8, reason: 'Usual visit', order_ids: [4] }
    const lines = validatePredictions(one, [visit, visit])
    assert.deepEqual(lines.map((l) => l.delivery_date), ['2026-05-08', '2026-05-15', '2026-05-22', '2026-05-29'])
    assert.deepEqual(lines.map((l) => l.qty), [2, 1, 1, 1])
    assert.deepEqual(validatePredictions({ ...one,
      real: [{ customer_id: 5, delivery_date: '2026-05-04', source: 'ad_hoc' }],
      edits: [{ ...visit, delivery_date: '2026-05-15', qty: 0 }],
      cancellations: [{ customer_id: 5, products: [1], delivery_date: '2026-05-22' }],
      breaks: [{ delivering: true, first_day: '2026-05-29', last_day: '2026-05-29', customer_id: 5 }],
    }, [visit]), [])
    assert.deepEqual(validatePredictions({ ...one, instructions_from_farm: 'Skip this month.' }, []), [])
    assert.deepEqual(recurringSlots({ ...c, standing: [{ product_id: 1 }] }, pack), [])
    assert.deepEqual(recurringSlots({ ...c, history: c.history.slice(1) }, pack), [])
    assert.deepEqual(recurringSlots({ ...c, history: c.history.map((h) => [h[0], addDays(h[1], -42), 1, 1]) }, pack), [])
    const alt = { ...c, history: c.history.map(([id]) => [id, addDays('2026-04-24', (id - 4) * 14), 1, 1]) }
    assert.deepEqual(recurringSlots(alt, pack)[0].dates, ['2026-05-08', '2026-05-22'])
    assert.deepEqual(recurringSlots({ ...alt, route_days: [3] }, pack)[0].dates, ['2026-05-06', '2026-05-20'])
  }
})

test('a note about one customer keeps the backup for everyone else, and a quiet customer is not brought back', async () => {
  const { recurringSlots } = await import('../planting-forecast/cadence.js')
  const pack = { from: '2026-05-04', through: '2026-05-17', delivery_days: [1, 3, 4, 5], unrecorded_weeks: [],
    edits: [], real: [], breaks: [], products: [{ id: 1 }] }
  const weekly = (id, name, last) => ({ id, name, standing: [], order_pattern: 'random',
    history: [3, 2, 1, 0].map((n) => [id * 10 + n, addDays(last, -7 * n), 1, 1]) })
  const home = weekly(5, 'Home Buyer', '2026-05-01'), noted = weekly(6, 'Noted Cafe', '2026-05-01')
  for (const c of [home, noted]) c.recurring = recurringSlots(c, pack)
  const page = { path: '/customers/noted-cafe', title: 'Noted Cafe', note: 'Likes the chef mix.' }
  assert.deepEqual(validatePredictions({ ...pack, customers: [home, noted], pages: [page] }, []).map((l) => l.customer_id), [5, 5])

  const quiet = weekly(7, 'Gone Quiet', '2026-03-27')
  const guess = { customer_id: 7, product_id: 1, delivery_date: '2026-05-08', qty: 1, confidence: 0.3, reason: 'Might return', order_ids: [70] }
  const farm = { ...pack, customers: [quiet], pages: [] }
  assert.deepEqual(validatePredictions(farm, [guess]), [])
  assert.equal(validatePredictions({ ...farm, customers: [{ ...quiet, terms: 'sale_and_return' }] }, [guess]).length, 1)
  // weeks with no records for anyone are not this customer's silence
  const gap = [0, 7, 14, 21].map((n) => addDays('2026-03-30', n))
  assert.equal(validatePredictions({ ...farm, unrecorded_weeks: gap }, [guess]).length, 1)
  // the farm saying they are back brings them back
  assert.equal(validatePredictions({ ...farm, instructions_from_farm: 'Gone Quiet orders again this month.' }, [guess]).length, 1)
})

test('weekly outlook prices actual, standing and predicted demand once across rota moves and gaps', async () => {
  const { weeklyOutlook, scheduled } = await import('../planting-forecast/outlook.js')
  const { u, db, customer, second, product, order, prediction } = await farm('revenue-review')
  const monday = day(8 - isoDow(day())), last = addDays(monday, 27)
  const due = addDays(monday, 3), moved = addDays(due, -1)
  await as(u).q("update customers set order_pattern='standing', customer_type='private' where id=$1", [second])
  await as(u).q("insert into user_settings(user_id,rota_week1_start) values($1,$2) on conflict(user_id) do update set rota_week1_start=$2", [u.id, monday])
  await as(u).q("insert into customer_rota(user_id, customer_id, product_id, weekday, cycle, qty, valid_from) values($1,$2,$3,4,'week1',1,$4)", [u.id, second, product, monday])
  const sale = await order(second, moved, 1)
  await as(u).q("update orders set source='rota',rota_date=$1,delivery_charge=2 where id=$2", [due, sale])
  const sales = { current_week: { from: monday }, week_starts: [addDays(monday, -42)], currency: 'GBP',
    farm: { weekly: [[8], [10], null, [12], [10], null] },
    customers: [{ customer_id: customer, weekly: [[3], [2], null, [3], [1], null] }] }
  const inputs = { customers: [{ id: second, customer_type: 'private' }, { id: customer, name: 'Buyer', customer_type: 'online' }], edits: [], breaks: [] }
  const lines = [ { ...prediction, delivery_date: due, qty: 2 }, { ...prediction, delivery_date: addDays(due, 7), qty: 5 } ]
  const { baseline, weeks } = await weeklyOutlook(db, u.id, sales, inputs, monday, last, lines)
  assert.deepEqual([baseline.recorded_weeks, baseline.total, baseline.average], [4, 40, 10])
  assert.deepEqual(weeks.map((w) => w.projected), [11, 15, 3, 0])
  assert.deepEqual(weeks.map((w) => w.check), ['within range', 'above range', 'below range', 'below range'])
  assert.deepEqual(weeks[0].customers_by_type, { private: 1, online: 1 })
  assert.deepEqual(weeks[2].regulars_to_review, ['Buyer'])
  await as(u).q("update orders set status='cancelled' where id=$1", [sale])
  const slots = await scheduled(db, u.id, monday, last)
  assert.deepEqual(slots.map((o) => [o.status, o.delivery_date]), [['cancelled', moved], ['standing', addDays(due, 14)]])
})

test('a large agent forecast answer retains weekly totals and requests a narrower comparison', async () => {
  const { serialise } = await import('../agent/tools/toolbox.js')
  const forecast = { ok: true, data: { farm_weeks: [{ projected: 250 }], predictions: Array(2000).fill({ product_name: 'Sample box', qty: 1 }) } }
  const summary = JSON.parse(serialise(forecast))
  assert.equal(summary.data.farm_weeks[0].projected, 250)
  assert.match(summary.note, /customer/)
})
