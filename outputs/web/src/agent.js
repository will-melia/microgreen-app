import { authHeader, refreshOnce } from './auth.jsx'
import { at } from './base.js'

// The browser's side of the assistant. The server side is server/agent/chat.js; `page` tells it which page the question was asked on.
//   request   { message, chat_id, page, history: [{ role: 'user' | 'assistant', text }] }   (history = the last few turns)
//   answer    newline-delimited JSON activity, step, returned (what a step's tool gave back) and reply events, or a stream of plain text (content-type text/plain: each chunk is appended as it arrives)
//             or JSON { ok: true, reply } / { ok: false, error }
//   402 means the AI allowance is used up (code 'ai_limit'); 404 means the assistant is not switched on on this server.

export class AgentError extends Error {
  constructor(message, kind = 'failed') { super(message); this.kind = kind }
}

/** Ask one question. `onText(textSoFar)` is called as the answer arrives. Resolves to the whole answer. */
export async function askAgent({ message, chatId, page, history }, { onText, onActivity, onStep, signal } = {}) {
  let r
  try {
    const request = () => fetch(at('/api/agent/chat'), {
      method: 'POST', signal, headers: { accept: 'application/x-ndjson', 'content-type': 'application/json', ...authHeader() },
      body: JSON.stringify({ message, chat_id: chatId, page, history }),
    })
    r = await request()
    if (r.status === 401 && await refreshOnce()) r = await request()
  } catch (e) {
    if (e.name === 'AbortError') throw e
    throw new AgentError('I could not reach the server. Check your connection and try again.', 'offline')
  }
  const type = r.headers.get('content-type') ?? ''
  const tools = new Map()
  if (r.ok && type.includes('application/x-ndjson')) {
    const events = r.body.pipeThrough(new TextDecoderStream())
    let buffer = ''
    for await (const chunk of events) {
      const lines = (buffer + chunk).split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (event.error) throw new AgentError(event.error, event.code === 'ai_limit' ? 'tokens' : undefined)
        if (event.activity) onActivity?.(event.activity)
        if (event.step) {
          tools.set(event.step.id, event.step.tool)
          console.log(`[assistant] calling ${event.step.tool}`, event.step)
          onStep?.(event.step)
        }
        if (event.returned) {
          let { output } = event.returned
          try { output = JSON.parse(output) } catch { /* shown as it came */ }
          console.log(`[assistant] ${tools.get(event.returned.id) ?? 'tool'} returned`, output)
        }
        if (typeof event.reply === 'string') return event.reply
      }
    }
    throw new AgentError('The connection ended early. Check any changes before trying again.')
  }
  if (!r.ok || type.includes('json')) {
    const d = await r.json().catch(() => ({}))
    if (r.status === 404) throw new AgentError('The assistant is not switched on yet.', 'off')
    if (r.status === 402) throw new AgentError(d.error || 'Your AI allowance is used up.', 'tokens')
    if (!r.ok || d.ok === false) throw new AgentError(d.error || 'Something went wrong. Try again.')
    onText?.(d.reply ?? '')
    return d.reply ?? ''
  }
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    text += dec.decode(value, { stream: true })
    onText?.(text)
  }
  text += dec.decode()
  onText?.(text)
  return text
}

/** Ask the assistant from anywhere (the Home page's box): the panel opens and sends the question. */
export const askTheAssistant = (message) => window.dispatchEvent(new CustomEvent('agent:ask', { detail: { message } }))

/** Open the panel with the start of a message in the box, for the person to finish and send. */
export const draftForAssistant = (text) => window.dispatchEvent(new CustomEvent('agent:draft', { detail: { text } }))
