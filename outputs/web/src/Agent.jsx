import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import Icon from './art/icons.jsx'
import './Agent.css'
import { AgentError, askAgent } from './agent.js'

// The assistant: a bubble in the corner that opens a card. The card starts small (a greeting and a box) and grows upward as answers arrive.
// The chat is kept for the rest of the visit (this tab), so closing the card or moving between pages never loses it.

const SAVED = 'agent-chat'
// Things it can do, as examples to start from. Tapping an action puts it in the box to change (names, numbers); tapping a question asks it straight away.
const DO = {
  harvest: ['Harvested 6 trays of radish, 2 had mould', 'Cut 4 pea shoots and 3 sunflower today'],
  paid: ['The Phelips Arms paid £55 by bank transfer', 'Mark invoice 1042 as paid in cash'],
  order: ['Add 2 boxes of pea shoots to tomorrow\'s order for the Phelips Arms', 'Move Friday\'s delivery for Example Cafe to Saturday'],
  away: ['We are closed from 21 to 28 December', 'Example Cafe is away 5 to 12 January'],
  sow: ['Sowed 10 trays of sunflower this morning', 'Sow 2 fewer trays of radish on Monday'],
  ask: ['What do I need to cut today?', 'Who has not paid yet?', 'What is being delivered tomorrow?', 'How much did we sell last week?', 'Which crops are running short this week?', 'When does the radish seed run out?'],
}
const ORDER = { '/': ['harvest', 'paid', 'order'], '/trays': ['harvest', 'sow', 'away'], '/orders': ['order', 'paid', 'away'], '/customers': ['away', 'order', 'paid'], '/money': ['paid', 'order', 'away'], '/crops': ['sow', 'harvest', 'order'] }
const ASK = { '/': [0, 2], '/trays': [4, 0], '/orders': [2, 1], '/customers': [1, 3], '/money': [1, 3], '/crops': [5, 4] }
/** Three things to do and two things to ask, the ones that fit the page you are on. */
const hintsFor = (path) => {
  const k = `/${path.split('/')[1] ?? ''}`
  return [...(ORDER[k] ?? ORDER['/']).map((d) => DO[d][0]), ...(ASK[k] ?? ASK['/']).map((i) => DO.ask[i])]
}
const EXAMPLES = Object.values(DO).flat()

const load = () => { try { const d = JSON.parse(sessionStorage.getItem(SAVED)); if (Array.isArray(d?.messages)) return d } catch { /* none saved */ } return null }
const newId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`)

/** Answers are plain text with **bold**, bullet or numbered lines and blank lines between paragraphs. Nothing is ever inserted as HTML. */
function Said({ text, live }) {
  const clean = live ? text.replace(/\*{1,2}$/, '') : text                  // a half-typed ** at the end of a growing answer is not shown
  const bold = (line) => line.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <b key={i}>{p.slice(2, -2)}</b> : p))
  return clean.trim().split(/\n{2,}/).map((block, i) => {
    const lines = block.split('\n').map((l) => l.replace(/^#{1,4}\s+(.*)$/, '**$1**'))
    if (lines.every((l) => /^\s*[-•*]\s+/.test(l))) return <ul key={i}>{lines.map((l, j) => <li key={j}>{bold(l.replace(/^\s*[-•*]\s+/, ''))}</li>)}</ul>
    if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) return <ol key={i}>{lines.map((l, j) => <li key={j}>{bold(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>)}</ol>
    return <p key={i}>{lines.map((l, j) => <span key={j}>{j > 0 && <br />}{bold(l)}</span>)}</p>
  })
}

export default function Agent() {
  const { pathname } = useLocation()
  const [saved] = useState(load)
  const [open, setOpen] = useState(false)
  const [big, setBig] = useState(false)
  const [messages, setMessages] = useState(saved?.messages ?? [])
  const [chatId, setChatId] = useState(saved?.chatId ?? newId)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [unseen, setUnseen] = useState(false)
  const stop = useRef(null)
  const box = useRef(null)
  const log = useRef(null)
  const bubble = useRef(null)
  const [eg, setEg] = useState(0)

  useEffect(() => { try { sessionStorage.setItem(SAVED, JSON.stringify({ chatId, messages: messages.filter((m) => !m.pending) })) } catch { /* private mode */ } }, [chatId, messages])
  useEffect(() => { if (open) box.current?.focus() }, [open])
  useEffect(() => {   // the placeholder shows a different example every few seconds while the box is empty
    if (!open || text) return undefined
    const t = setInterval(() => setEg((n) => (n + 1) % EXAMPLES.length), 3500)
    return () => clearInterval(t)
  }, [open, text])
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }) }, [messages, open])
  useEffect(() => {   // the box grows with what is typed, up to about six lines
    const t = box.current
    if (t) { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 150)}px` }
  }, [text, open])
  useEffect(() => {
    if (!open) return undefined
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); bubble.current?.focus() } }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [open])

  const patch = useCallback((id, p) => setMessages((all) => all.map((m) => (m.id === id ? { ...m, ...p } : m))), [])

  const send = useCallback(async (q) => {
    const message = (q ?? text).trim()
    if (!message || busy) return
    const reply = newId()
    const history = messages.filter((m) => !m.pending && !m.error).slice(-8).map((m) => ({ role: m.role, text: m.text.slice(0, 1500) }))
    setMessages((all) => [...all, { id: newId(), role: 'user', text: message }, { id: reply, role: 'assistant', text: '', pending: true }])
    setText('')
    setBusy(true)
    const ctl = new AbortController()
    stop.current = ctl
    try {
      const answer = await askAgent({ message, chatId, page: pathname, history }, { signal: ctl.signal, onText: (t) => patch(reply, { text: t }) })
      patch(reply, { text: answer || 'I have nothing to add to that.', pending: false })
    } catch (e) {
      if (e.name === 'AbortError') patch(reply, { pending: false, stopped: true })
      else patch(reply, { pending: false, error: e instanceof AgentError ? e.kind : 'failed', text: e.message || 'Something went wrong. Try again.' })
    } finally {
      stop.current = null
      setBusy(false)
      setUnseen((u) => u || !document.querySelector('.agent-card'))
    }
  }, [text, busy, messages, chatId, pathname, patch])

  const again = (id) => {   // try the question before a failed answer once more
    const i = messages.findIndex((m) => m.id === id)
    const q = messages[i - 1]
    if (!q || busy) return
    setMessages((all) => all.filter((m) => m.id !== id && m.id !== q.id))
    send(q.text)
  }
  const fresh = () => { stop.current?.abort(); setMessages([]); setChatId(newId()); setText(''); setBusy(false); box.current?.focus() }
  const onKey = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() } }

  // a question typed elsewhere in the app (the Home page): open the card and send it
  const sendRef = useRef(send)
  useEffect(() => { sendRef.current = send }, [send])
  useEffect(() => {
    const ask = (e) => { const m = e.detail?.message; if (m) { setOpen(true); setUnseen(false); sendRef.current(m) } }
    window.addEventListener('agent:ask', ask)
    return () => window.removeEventListener('agent:ask', ask)
  }, [])

  const empty = messages.length === 0
  return (
    <div className="agent noprint">
      {open && (
        <div className={`agent-card${big ? ' big' : ''}${empty ? ' empty' : ''}`} role="dialog" aria-label="Assistant">
          <div className="agent-top">
            <b><Icon name="spark" />Assistant</b>
            <span className="grow" />
            {!empty && <button type="button" className="icon-btn" onClick={fresh} title="Start a new chat" aria-label="Start a new chat"><Icon name="plus" /></button>}
            <button type="button" className="icon-btn hide-s" onClick={() => setBig(!big)} title={big ? 'Make narrower' : 'Make wider'} aria-label={big ? 'Make narrower' : 'Make wider'} aria-pressed={big}><Icon name={big ? 'shrink' : 'expand'} /></button>
            <button type="button" className="icon-btn" onClick={() => { setOpen(false); bubble.current?.focus() }} title="Close" aria-label="Close"><Icon name="x" /></button>
          </div>
          <div className="agent-log" ref={log} aria-live="polite">
            {empty && (
              <div className="agent-hello">
                <span className="agent-mark"><Icon name="spark" /></span>
                <h2>What shall we do?</h2>
                <p className="muted">Tell me what happened, or ask a question. I can log harvests, record payments, change orders and book time away.</p>
                <div className="agent-hints">{hintsFor(pathname).map((h) => <button key={h} type="button" onClick={() => { if (DO.ask.includes(h)) send(h); else { setText(h); box.current?.focus() } }}>{h}</button>)}</div>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`agent-msg ${m.role}${m.error ? ' bad' : ''}`}>
                {m.role === 'user' ? <p>{m.text}</p> : m.pending && !m.text ? <span className="agent-dots" role="status" aria-label="Thinking"><i /><i /><i /></span> : <Said text={m.text} live={m.pending} />}
                {m.stopped && <small className="muted">Stopped.</small>}
                {m.error && m.error !== 'off' && m.error !== 'tokens' && <button type="button" className="agent-again" onClick={() => again(m.id)}><Icon name="repeat" />Try again</button>}
              </div>
            ))}
          </div>
          <form className="agent-box" onSubmit={(e) => { e.preventDefault(); send() }}>
            <div className="agent-field" onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); box.current?.focus() } }}>
              <textarea ref={box} rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={`${EXAMPLES[eg]}…`} aria-label="Your question" maxLength={4000} />
              {busy
                ? <button type="button" className="agent-go stop" onClick={() => stop.current?.abort()} aria-label="Stop"><Icon name="stop" /></button>
                : <button type="submit" className="agent-go" disabled={!text.trim()} aria-label="Send"><Icon name="send" /></button>}
            </div>
          </form>
        </div>
      )}
      <button type="button" ref={bubble} className={`agent-bubble${open ? ' on' : ''}`} hidden={open || pathname === '/'} onClick={() => { setOpen(!open); setUnseen(false) }} aria-expanded={open} aria-label={open ? 'Close the assistant' : 'Open the assistant'}>
        <Icon name={open ? 'down' : 'spark'} />
        {unseen && !open && <span className="agent-new" aria-hidden="true" />}
      </button>
    </div>
  )
}
