import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import { config } from './config.js'
import { noStore, scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { forecastConversation } from './planting-forecast/agent.js'
import { todayIso } from './dates.js'

// The assistant's chat. One question in, the answer streamed back as plain text, as the browser (src/agent.js) expects.
// For now it is only the model: no farm context, no memory and no tools (see outputs/agent/PLAN.md for what comes next).
export const router = Router()
router.use('/agent', noStore, scoped)

const MODEL = process.env.AGENT_MODEL || 'deepseek/deepseek-v4.1-flash'
const MAX_HISTORY = 8                 // earlier turns sent along with a question
const MAX_TURN = 1500                 // characters kept of each earlier turn

const SYSTEM = `You are the assistant inside a small microgreens farm's management app.
You are talking to the farm's owner or a member of their team, usually while busy, so be brief, warm and practical.
You cannot log harvests, record payments, change real orders or book farm time off. Where forecast tools are attached, you can read and adjust the planting forecast.
Outside the planting forecast you cannot look up farm records. If asked for those records or changes, explain what you can do. Never pretend to have done something, and never make up farm figures.
You can still help with growing, planning, pricing, writing a message to a customer, or thinking something through.
Write in British English. Answer in short paragraphs. You may use **bold** and lists with "- " at the start of each line. Do not use headings, tables, numbered markdown or code blocks.`

const limit = rateLimit({
  windowMs: 60_000, limit: 20, skip: () => !config.rateLimit,
  keyGenerator: (req) => req.auth?.userId ?? 'anon', validate: { keyGeneratorIpFallback: false },
  handler: (_req, res) => res.status(429).json({ ok: false, error: 'Slow down a little and try again in a minute.' }),
})

function read(req) {
  const { message, history, chat_id: chat } = req.body ?? {}
  if (typeof message !== 'string' || !message.trim() || message.length > 4000) throw new HttpError(400, 'Ask a question of up to 4000 characters.')
  const earlier = (Array.isArray(history) ? history : []).slice(-MAX_HISTORY)
    .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string' && h.text.trim())
    .map((h) => ({ role: h.role, content: h.text.slice(0, MAX_TURN) }))
  return { message: message.trim(), earlier, chat: typeof chat === 'string' ? chat.slice(0, 128) : undefined }
}

router.post('/agent/chat', limit, async (req, res) => {
  const key = process.env.OPENROUTER_API_KEY
  if (!key) throw new HttpError(503, 'The assistant is not set up on this server yet: it needs an OpenRouter key.')
  const { message, earlier, chat } = read(req)

  const ctl = new AbortController()
  res.on('close', () => { if (!res.writableEnded) ctl.abort() })   // the browser pressed Stop or went away
  const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(90_000)])
  const messages = [{ role: 'system', content: SYSTEM }, ...earlier, { role: 'user', content: message }]
  let up
  try {
    const forecastReply = await forecastConversation(req, { key, model: MODEL, messages, message, signal, today: todayIso() })
    if (forecastReply != null) { res.type('text/plain').send(forecastReply); return }
    up = await fetch(process.env.OPENROUTER_URL || 'https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-title': 'Microgreen app' },
      body: JSON.stringify({
        model: MODEL, stream: true, max_tokens: 1500,
        messages,
        reasoning: { exclude: true },
        // no training on the farm's words, and only providers that keep nothing
        provider: { zdr: true, data_collection: 'deny', require_parameters: true },
        ...(chat ? { session_id: chat } : {}),
      }),
    })
  } catch (e) {
    if (ctl.signal.aborted) return
    console.error('agent: could not reach OpenRouter:', e.message)
    throw new HttpError(502, 'I could not reach the assistant service. Try again in a moment.')
  }
  if (!up.ok) {
    const d = await up.json().catch(() => ({}))
    console.error('agent: OpenRouter said', up.status, d?.error?.message)
    throw new HttpError(up.status === 429 ? 429 : 502, up.status === 429 ? 'The assistant is busy. Try again in a moment.' : 'The assistant service had a problem. Try again in a moment.')
  }

  // Pass the words on as they arrive. Nothing is sent until the first word, so a failure before that can still be an ordinary error.
  let started = false
  const send = (text) => {
    if (!started) { started = true; res.status(200).set({ 'content-type': 'text/plain; charset=utf-8', 'x-accel-buffering': 'no' }).flushHeaders() }
    res.write(text)
  }
  const dec = new TextDecoder()
  let buf = ''
  let failed = false
  const line = (l) => {
    if (!l.startsWith('data:')) return                                   // ": OPENROUTER PROCESSING" keep-alives and blank lines
    const data = l.slice(5).trim()
    if (!data || data === '[DONE]') return
    let j
    try { j = JSON.parse(data) } catch { return }
    if (j.error) { failed = true; console.error('agent: stream error', j.error.message); return }
    const piece = j.choices?.[0]?.delta?.content
    if (piece) send(piece)
  }
  try {
    for await (const chunk of up.body) {
      buf += dec.decode(chunk, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop()
      lines.forEach(line)
    }
    line(buf)
  } catch (e) {
    if (ctl.signal.aborted) return
    failed = true
    console.error('agent: stream broke:', e.message)
  }
  if (!started) throw new HttpError(502, failed ? 'The assistant service had a problem. Try again in a moment.' : 'I did not get an answer. Try again.')
  if (failed) res.write('\n\n(The answer was cut short. Ask again if you need the rest.)')
  res.end()
})
