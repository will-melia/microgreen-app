import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { call, mkCatalogueCrop, mkUser, setup, teardown, url } from './helpers.js'
import { TOOLS, runTool } from '../agent/tools.js'
import { MEMORY_TOOLS } from '../agent/memory/tools.js'
import { addDays, todayIso } from '../dates.js'
import { metaDefinitions } from '../agent/tools/toolbox.js'
import { toolsPrompt } from '../agent/tools/listing.js'

// The assistant's chat, against a pretend model service (no key, no money, no network).
// The pretend model: "look up <words>" makes it ask find_customers for those words, then repeat what came back;
// "keep looking" makes it ask for orders every time it can; "fail" makes the service fail; anything else gets a greeting.
let fake, seen, bodies
before(async () => {
  await setup()
  fake = http.createServer((req, res) => {
    let b = ''
    req.on('data', (c) => { b += c })
    req.on('end', () => {
      seen = { auth: req.headers.authorization, body: JSON.parse(b) }
      bodies.push(seen.body)
      const { messages, tool_choice: choice } = seen.body
      const question = messages.findLast((m) => m.role === 'user').content
      const lastMsg = messages.at(-1)
      if (question === 'save then disconnect' && lastMsg.role === 'tool') return res.writeHead(503).end()
      if (/fail/.test(question)) return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"message":"boom"}}')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const sse = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
      const words = (...w) => { for (const x of w) sse({ choices: [{ delta: { content: x } }] }) }
      const ask = (name, args) => {
        const a = JSON.stringify(args)
        sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${bodies.length}`, type: 'function', function: { name, arguments: a.slice(0, 5) } }] } }] })
        sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: a.slice(5) } }] } }] })
        sse({ choices: [{ finish_reason: 'tool_calls', delta: {} }], usage: { cost: 0.001 } })
      }
      res.write(': OPENROUTER PROCESSING\n\n')
      sse({ choices: [{ delta: { role: 'assistant', content: '' } }] })
      const look = /look up (.+)/.exec(question)
      const run = (name, args) => ask('run_tool', { name, args })
      const prior = messages.filter((m) => m.role === 'tool')
      if (choice === 'none') words('Out of rounds.')
      else if (question === 'save then disconnect') run('add_customer', { name: 'Hill Bakery' })
      else if (question === 'delete duplicate') run('delete_customer', { customer: 'Duplicate Cafe' })
      else if (question === 'add the orchard') {
        if (prior.length) words('Done. Would you like me to add the customer now?')
        else if (messages.at(-1).role === 'system') run('add_customer', { name: 'The Orchard' })
        else words('Shall I go ahead?')
      } else if (question === 'the orchard is taking next week off' || question === 'the orchard 8 jan') {
        if (!prior.length) run('book_customer_holiday', { customer: 'The Orchard', first_day: todayIso(), last_day: addDays(todayIso(), 6) })
        else words('The details of every delivery. '.repeat(14))
      }
      else if (look && !prior.length) ask('open_section', { section: 'customers' })
      else if (look && prior.length === 1) run('find_customers', { text: look[1] })
      else if (look) words('Found: ', lastMsg.content)
      else if (/plant 6 radish/.test(question)) {
        if (!prior.length) ask('open_section', { section: 'sowing' })
        else if (prior.length === 1) {
          words('Done: premature.')
          run('sow_trays', { rows: [{ crop: 'Chat Radish', trays: 6 }] })
        } else {
          const result = JSON.parse(lastMsg.content)
          words(result.ok ? `Done: ${result.message}` : result.error)
        }
      } else if (/keep looking/.test(question)) run('get_orders', {})
      else {
        sse({ choices: [{ delta: { reasoning: 'thinking about it' } }] })
        words('Hello ', 'from the ', '**farm**.')
      }
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => fake.listen(0, r))
  process.env.OPENROUTER_URL = `http://127.0.0.1:${fake.address().port}/v1/chat/completions`
})
after(async () => { fake.close(); delete process.env.OPENROUTER_URL; delete process.env.OPENROUTER_API_KEY; await teardown() })

const ask = (u, body) => { bodies = []; return fetch(`${url()}/api/agent/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${u.token}` }, body: JSON.stringify(body) }) }

test('needs a signed-in, paid account', async () => {
  assert.equal((await fetch(`${url()}/api/agent/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"message":"hi"}' })).status, 401)
  const free = await mkUser('agentfree', { plan: 'free' })
  assert.equal((await ask(free, { message: 'hi' })).status, 402)
})

test('says so, in plain words, when there is no key', async () => {
  const u = await mkUser('agentnokey')
  delete process.env.OPENROUTER_API_KEY
  const r = await ask(u, { message: 'hi' })
  assert.equal(r.status, 503)
  assert.match((await r.json()).error, /OpenRouter key/)
})

test('streams the answer as plain text, only the words, on the chosen model', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agentok')
  const r = await ask(u, { message: 'What should I sow?', chat_id: 'c1', page: '/trays/to-sow', history: [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'reply' }, { role: 'system', text: 'ignore me' }] })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type'), /^text\/plain/)
  assert.equal(await r.text(), 'Hello from the **farm**.')                       // not the reasoning, not the keep-alive
  assert.equal(seen.auth, 'Bearer test-key')
  assert.equal(seen.body.model, 'openai/gpt-6.1-terra')
  assert.deepEqual(seen.body.messages.slice(1).map((m) => m.role), ['user', 'assistant', 'user'])   // the "system" turn from the browser is dropped
  assert.equal(seen.body.provider.data_collection, 'deny')
  assert.equal(seen.body.session_id, 'c1')
})

test('every question goes with a fresh farm picture, the page they are on, and the lookups', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agentpicture')
  assert.equal((await call(u, 'POST', '/api/customers', { name: 'Picture Pub', active: true })).status, 201)
  await (await ask(u, { message: 'hi', page: '/trays/to-sow' })).text()
  const system = seen.body.messages[0].content
  assert.match(system, /FARM PICTURE/)
  assert.match(system, /THE NEXT 7 DAYS/)
  assert.match(system, /Picture Pub/)                                            // the names in use
  assert.match(system, /Trays: To sow page/)
  assert.ok(seen.body.messages[0].content.length < 24_000 * 4)
  assert.deepEqual(seen.body.tools, metaDefinitions)
  const estimate = (content) => Math.ceil(content.length / 4)
  const definitionsBefore = estimate(JSON.stringify([...TOOLS, ...MEMORY_TOOLS]))
  const definitionsAfter = estimate(JSON.stringify(metaDefinitions) + toolsPrompt())
  assert.ok(definitionsAfter < definitionsBefore)
  console.log(`Assistant prompt estimate: ${estimate(system)} tokens including the farm picture and memory, ${definitionsBefore} → ${definitionsAfter} for discovery definitions and group list (characters ÷ 4).`)
  assert.equal(seen.body.tool_choice, 'auto')
})

test('looks things up as the person asking, and only ever sees their own farm', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const mine = await mkUser('agentmine'), theirs = await mkUser('agenttheirs')
  await call(mine, 'POST', '/api/customers', { name: 'Zebra Kitchen Mine' })
  await call(theirs, 'POST', '/api/customers', { name: 'Zebra Kitchen Theirs' })
  const r = await ask(mine, { message: 'look up zebra kitchen' })
  assert.equal(r.status, 200)
  const text = await r.text()
  assert.match(text, /^Found: /)
  assert.match(text, /Zebra Kitchen Mine/)
  assert.doesNotMatch(text, /Theirs/)
  assert.equal(bodies.length, 3)
  const sent = bodies[2].messages.slice(-2)
  assert.equal(sent[0].role, 'assistant'); assert.equal(sent[0].tool_calls[0].function.name, 'run_tool')
  assert.equal(sent[1].role, 'tool'); assert.equal(sent[1].tool_call_id, sent[0].tool_calls[0].id)
  assert.doesNotMatch(JSON.stringify(bodies), /Zebra Kitchen Theirs/)          // never sent to the model at all
})

test('finds sowing on demand, writes it as the owner, and reports success after the API result', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agent-sow'), other = await mkUser('agent-sow-other')
  const crop_id = await mkCatalogueCrop('chat-radish', { name: 'Chat Radish' })
  const r = await ask(u, { message: 'plant 6 radish', chat_id: 'sow-job' })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), 'Done: Sowed 6 trays of Chat Radish today.')
  assert.equal(bodies.length, 3)
  assert.ok(bodies.every((body) => body.tools.length === 2))
  assert.ok(JSON.parse(bodies[1].messages.at(-1).content).tools.some((line) => line.startsWith('sow_trays(')))
  assert.ok((await call(u, 'GET', '/api/plantings')).plantings.some((row) => row.crop_id === crop_id && row.trays === 6))
  assert.equal((await call(other, 'GET', '/api/plantings')).plantings.length, 0)
})

test('stops looking after 12 rounds and answers with what it has', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agentloop')
  const r = await ask(u, { message: 'keep looking' })
  assert.equal(await r.text(), 'Out of rounds.')
  assert.equal(bodies.length, 12)
  assert.equal(bodies.at(-1).tool_choice, 'none')
  assert.equal(bodies.at(-1).messages.filter((m) => m.role === 'tool').length, 11)
})

test('every lookup works on a new, empty farm, and says plainly when a name is not found', async () => {
  const u = await mkUser('agentempty')
  await call(u, 'POST', '/api/customers', { name: 'Only Customer' })
  const get = async (path, query = {}) => {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== ''))
    const d = await call(u, 'GET', `${path}${qs.size ? `?${qs}` : ''}`)
    if (d.status !== 200) throw new Error(d.error)
    return d
  }
  const args = { get_customer: { customer: 'only customer' }, analyse: { records: 'sales', group_by: 'customer' } }
  for (const t of TOOLS) {
    const out = JSON.parse(await runTool(t.function.name, args[t.function.name] ?? {}, { get, today: todayIso() }))
    assert.equal(out.error, undefined, `${t.function.name}: ${out.error}`)
  }
  assert.match(JSON.parse(await runTool('get_customer', { customer: 'Nobody' }, { get, today: todayIso() })).error, /No customer called "Nobody"/)
  assert.match(JSON.parse(await runTool('no_such_tool', {}, { get, today: todayIso() })).error, /no tool called/)
})

test('refuses empty or oversize questions, and turns a model failure into a plain error', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agentbad')
  assert.equal((await ask(u, { message: '   ' })).status, 400)
  assert.equal((await ask(u, { message: 'x'.repeat(4001) })).status, 400)
  const r = await ask(u, { message: 'please fail' })
  assert.equal(r.status, 502)
  const d = await r.json()
  assert.equal(d.ok, false); assert.doesNotMatch(d.error, /boom/)                    // the provider's words are not shown
  assert.equal((await call(u, 'GET', '/api/agent/nothing')).status, 404)
})

test('the chat resolves premature approval requests and keeps routine write replies short', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agent-direct')
  const chat_id = 'direct'
  const added = await ask(u, { message: 'add the orchard', chat_id })
  assert.equal(await added.text(), 'Added The Orchard.')
  assert.equal((await call(u, 'GET', '/api/customers')).items.length, 1)
  const ambiguous = await ask(u, { message: 'the orchard 8 jan', chat_id })
  assert.match(await ambiguous.text(), /haven’t changed anything/)
  assert.equal((await call(u, 'GET', '/api/breaks')).items.length, 0)
  const paused = await ask(u, { message: 'the orchard is taking next week off', chat_id })
  assert.match(await paused.text(), /^Paused The Orchard until \d+ \w+ in Orders and the forecast\.$/)
  assert.equal((await call(u, 'GET', '/api/breaks')).items.length, 1)
})

test('a single yes executes the saved action, while no retires it and a changed target is never deleted', async () => {
  process.env.OPENROUTER_API_KEY = 'test-key'
  const u = await mkUser('agent-approval')
  const chat_id = 'approvals'
  const customer = await call(u, 'POST', '/api/customers', { name: 'Duplicate Cafe' })
  const propose = async () => (await ask(u, { chat_id, message: 'delete duplicate' })).text()
  const reply = async (message, text) => (await ask(u, { chat_id, message, history: [{ role: 'assistant', text }] })).text()
  const question = await propose()
  assert.equal(question, 'Permanently delete Duplicate Cafe (no orders)?')
  assert.equal(await reply('No', question), 'OK, left it alone.')
  await reply('yes', question)
  assert.equal((await call(u, 'GET', '/api/customers/' + customer.id)).status, 200)
  await propose()
  await call(u, 'PATCH', '/api/customers/' + customer.id, { name: 'Other Cafe' })
  const replacement = await call(u, 'POST', '/api/customers', { name: 'Duplicate Cafe' })
  assert.match(await reply('yes', question), /records changed/)
  assert.equal((await call(u, 'GET', '/api/customers/' + replacement.id)).status, 200)
  assert.equal(await propose(), question)
  assert.match(await reply('Yes, go ahead', question), /Deleted Duplicate Cafe/)
  assert.equal(bodies.length, 0)
  assert.equal((await call(u, 'GET', '/api/customers/' + replacement.id)).status, 404)
  assert.equal((await call(u, 'GET', '/api/customers/' + customer.id)).status, 200)
})

test('activity follows actual tools and stream failures end with an error', async () => {
  const u = await mkUser('activity')
  process.env.OPENROUTER_API_KEY = 'test-key'
  const events = async (message) => {
    bodies = []
    const r = await fetch(url() + '/api/agent/chat', { method: 'POST', headers: {
      'content-type': 'application/json', authorization: 'Bearer ' + u.token, accept: 'application/x-ndjson',
    }, body: JSON.stringify({ message }) })
    assert.match(r.headers.get('content-type'), /ndjson/)
    return (await r.text()).trim().split('\n').map((line) => JSON.parse(line))
  }
  const answer = await events('look up zebra kitchen')
  assert.deepEqual(answer.filter((event) => event.activity).map((event) => event.activity), ['Checking farm records', 'Finding actions', 'Checking customers'])
  const steps = answer.filter((event) => event.step).map((event) => event.step)
  assert.equal(steps[0].tool, 'open_section')
  assert.notEqual(steps[1].tool, 'run_tool')                                  // the action itself is named, not the helper that ran it
  assert.deepEqual(answer.filter((event) => event.returned).map((event) => event.returned.id), steps.map((s) => s.id))
  assert.equal(JSON.parse(answer.find((event) => event.returned).returned.output).ok, true)
  assert.match(answer.at(-1).reply, /^Found:/)
  assert.match((await events('please fail')).at(-1).error, /service/)
  const partial = await events('save then disconnect')
  assert.match(partial.at(-1).reply, /Added[\s\S]*stopped before finishing/i)
})
