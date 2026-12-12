import { authHeader } from './auth.jsx'

// The browser's side of the assistant. The server side is server/agent/chat.js; `page` tells it which page the question was asked on.
//   request   { message, chat_id, page, history: [{ role: 'user' | 'assistant', text }] }   (history = the last few turns)
//   answer    either a stream of plain text (content-type text/plain: each chunk is appended as it arrives)
//             or JSON { ok: true, reply } / { ok: false, error }
//   402 with code 'tokens_required' means the balance is empty; 404 means the assistant is not switched on on this server.

export class AgentError extends Error {
  constructor(message, kind = 'failed') { super(message); this.kind = kind }
}

/** Ask one question. `onText(textSoFar)` is called as the answer arrives. Resolves to the whole answer. */
export async function askAgent({ message, chatId, page, history }, { onText, signal } = {}) {
  let r
  try {
    r = await fetch('/api/agent/chat', {
      method: 'POST', signal, headers: { 'content-type': 'application/json', ...authHeader() },
      body: JSON.stringify({ message, chat_id: chatId, page, history }),
    })
  } catch (e) {
    if (e.name === 'AbortError') throw e
    throw new AgentError('I could not reach the server. Check your connection and try again.', 'offline')
  }
  const type = r.headers.get('content-type') ?? ''
  if (!r.ok || type.includes('json')) {
    const d = await r.json().catch(() => ({}))
    if (r.status === 404) throw new AgentError('The assistant is not switched on yet.', 'off')
    if (r.status === 402) throw new AgentError(d.error || 'You are out of assistant tokens.', 'tokens')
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
