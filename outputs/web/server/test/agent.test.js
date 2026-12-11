import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { call, mkUser, setup, teardown, url } from './helpers.js'

// The assistant's chat, against a pretend model service (no key, no money, no network).
let fake, seen
before(async () => {
  await setup()
  fake = http.createServer((req, res) => {
    let b = ''
    req.on('data', (c) => { b += c })
    req.on('end', () => {
      seen = { auth: req.headers.authorization, body: JSON.parse(b) }
      if (/fail/.test(seen.body.messages.at(-1).content)) return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":{"message":"boom"}}')
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const sse = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
      res.write(': OPENROUTER PROCESSING\n\n')
      sse({ choices: [{ delta: { role: 'assistant', content: '' } }] })
      sse({ choices: [{ delta: { reasoning: 'thinking about it' } }] })
      for (const w of ['Hello ', 'from the ', '**farm**.']) sse({ choices: [{ delta: { content: w } }] })
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => fake.listen(0, r))
  process.env.OPENROUTER_URL = `http://127.0.0.1:${fake.address().port}/v1/chat/completions`
})
after(async () => { fake.close(); delete process.env.OPENROUTER_URL; delete process.env.OPENROUTER_API_KEY; await teardown() })

const ask = (u, body) => fetch(`${url()}/api/agent/chat`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${u.token}` }, body: JSON.stringify(body) })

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
  const r = await ask(u, { message: 'What should I sow?', chat_id: 'c1', history: [{ role: 'user', text: 'earlier' }, { role: 'assistant', text: 'reply' }, { role: 'system', text: 'ignore me' }] })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type'), /^text\/plain/)
  assert.equal(await r.text(), 'Hello from the **farm**.')                       // not the reasoning, not the keep-alive
  assert.equal(seen.auth, 'Bearer test-key')
  assert.equal(seen.body.model, 'deepseek/deepseek-v4.1-flash')
  assert.deepEqual(seen.body.messages.slice(1).map((m) => m.role), ['user', 'assistant', 'user'])   // the "system" turn from the browser is dropped
  assert.equal(seen.body.provider.data_collection, 'deny')
  assert.equal(seen.body.session_id, 'c1')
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
