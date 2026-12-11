import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useOwed } from './actions.jsx'
import Icon from './art/icons.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Chips, Empty, Head, More, Tag, Wait, useSome } from './kit.jsx'
import { NONE, dayName, fmtShort, isoToday, money, num, plural } from './lib.js'
import { Tabs } from './nav.jsx'
import { isCurrent } from './OrderForm.jsx'
import Person, { NewPerson } from './Person.jsx'
import { NEXT, PIPELINE, QUIET, STAGES, about, gist, isCustomer, makeCustomer, matches, moveTo, stageName } from './stages.js'
import './Customers.css'

/** What both pages share: everyone, the search words (kept when you hop to the other page), and the panel for whoever ?id= names. */
function usePeople() {
  const res = useResource(keys.customers)
  const people = res.data?.items ?? NONE
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState(params.get('q') ?? '')
  const [adding, setAdding] = useState(false)
  const show = (id) => setParams(id ? { id } : {}, { replace: true })
  const open = people.find((c) => String(c.id) === params.get('id'))
  return { res, people, q, setQ, adding, setAdding, show, open }
}
const Search = ({ q, setQ, children }) => <label className="searchbox"><Icon name="search" /><input type="search" placeholder="Name or town" aria-label={children} value={q} onChange={(e) => setQ(e.target.value)} /></label>
const Elsewhere = ({ n, to, name, q }) => (n > 0 ? <p className="muted elsewhere">{plural(n, 'match', 'matches')} under <Link to={`${to}?q=${encodeURIComponent(q.trim())}`}>{name}</Link></p> : null)

// The people who buy from you. Tap one for everything about them: call, take an order, get paid, change their standing order or prices.
export default function Customers() {
  const { res, people, q, setQ, adding, setAdding, show, open } = usePeople()
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const summary = useResource(keys.customerSummary).data?.customers ?? NONE
  const rota = useResource(keys.rota).data?.items ?? NONE
  const owed = useOwed()
  const today = isoToday()
  const words = q.trim()
  const customers = people.filter(isCustomer)
  const sold = new Map(summary.map((s) => [s.customer_id, s]))
  const found = customers.filter((c) => matches(c, q)).sort((a, b) => (sold.get(b.id)?.total_sold ?? 0) - (sold.get(a.id)?.total_sold ?? 0) || a.name.localeCompare(b.name))
  const active = found.filter((c) => c.active), paused = found.filter((c) => !c.active)
  const others = words ? people.filter((c) => !isCustomer(c) && matches(c, q)).length : 0

  const card = (c) => {
    const due = owed.find((x) => x.customer_id === c.id)
    const next = orders.filter((o) => o.customer_id === c.id && o.delivery_date >= today && (o.status === 'confirmed' || o.status === 'draft')).map((o) => o.delivery_date).sort()[0]
    const weekly = rota.some((r) => r.customer_id === c.id && isCurrent(r)), last = sold.get(c.id)?.last_delivery
    return (
      <button key={c.id} type="button" className={`card cust${c.active ? '' : ' off'}`} onClick={() => show(c.id)}>
        <b>{c.name}</b>
        <small>{about(c)}</small>
        <span className="row wrap cust-tags">
          {next && <Tag tone="blue" icon="deliver">{dayName(next)}</Tag>}
          {c.active && weekly && <Tag icon="repeat">Standing</Tag>}
          {!next && !(c.active && weekly) && sold.has(c.id) && <Tag icon="history">{last ? `Last ${fmtShort(last)}` : 'No orders yet'}</Tag>}
          {due && <Tag tone={due.overdue > 0 ? 'bad' : 'plum'} icon="paid">{money(due.owed)}{due.overdue > 0 ? ' late' : ''}</Tag>}
        </span>
      </button>
    )
  }
  const grid = (list) => <div className="grid" style={{ '--w': '236px' }}>{list.map(card)}</div>
  const start = <Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>New customer</Btn>
  return (
    <>
      <Head title="Customers"><Tabs of="/customers" />{start}</Head>
      {people.length > 8 && <div className="row wrap people-bar"><Search q={q} setQ={setQ}>Find a customer</Search><span className="muted">{plural(active.length, 'customer')}</span></div>}
      <Wait res={res} />
      {res.data && !customers.length && !words && <Empty art={<Icon name="customers" size={56} />} title="No customers yet" action={start}>A name is enough to start.</Empty>}
      {words && !found.length && <Empty art={<Icon name="search" size={48} />} title="No customer matches" />}
      {grid(active)}
      {paused.length > 0 && <div className="paused"><More key={words ? 'found' : 'all'} label={`Paused (${paused.length})`} open={!!words}>{grid(paused)}</More></div>}
      <Elsewhere n={others} to="/customers/prospects" name="Prospects" q={q} />
      {open && <Person key={open.id} c={open} onClose={() => show(null)} />}
      {adding && <NewPerson onClose={() => setAdding(false)} onOpen={(id) => { setAdding(false); show(id) }} />}
    </>
  )
}

// Everyone else: who to contact, who you are waiting on, who has tried it, and who stopped. Pick a stage, tap to move someone on.
export function Prospects() {
  const { res, people, q, setQ, adding, setAdding, show, open } = usePeople()
  const [pick, setPick] = useState(null)
  const words = q.trim()
  const all = people.filter((c) => !isCustomer(c))
  const count = (s) => all.filter((c) => c.stage === s).length
  const stage = pick ?? (count('follow_up') ? 'follow_up' : STAGES.find(([s]) => count(s))?.[0] ?? 'researched')
  // the ones with a date first, the oldest at the top, then by name
  const rows = all.filter((c) => (words ? matches(c, q) : c.stage === stage)).map((c) => ({ c, ...gist(c.notes) }))
    .sort((a, b) => (a.due ?? '9').localeCompare(b.due ?? '9') || a.c.name.localeCompare(b.c.name))
  const [shown, more] = useSome(rows, 40, words || stage)
  const others = words ? people.filter((c) => isCustomer(c) && matches(c, q)).length : 0
  const choose = (s) => { setPick(s); setQ('') }
  const chips = (list) => list.map(([s, name]) => [s, <span key={s}><i>{num(count(s))}</i>{name}</span>])
  return (
    <>
      <Head title="Prospects"><Tabs of="/customers" /><Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>New prospect</Btn></Head>
      <Wait res={res} />
      {res.data && !all.length && <Empty art={<Icon name="customers" size={56} />} title="No prospects yet" action={<Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>New prospect</Btn>}>Places you would like to sell to. Add one, then move them along as you get in touch.</Empty>}
      {all.length > 0 && <>
        <div className="stages"><Chips label="Stage" value={words ? null : stage} onChange={choose} options={chips(PIPELINE)} /></div>
        <div className="row wrap people-bar">
          <Search q={q} setQ={setQ}>Find a prospect</Search>
          <div className="stages-quiet"><Chips label="No longer in touch" value={words ? null : stage} onChange={choose} options={chips(QUIET)} /></div>
        </div>
        {words && rows.length > 0 && <p className="muted people-found">{plural(rows.length, 'match', 'matches')} in all stages</p>}
        {!rows.length && <Empty art={<Icon name={words ? 'search' : 'check'} size={48} />} title={words ? 'No prospect matches' : 'Nobody here'} />}
        {rows.length > 0 && <ul className="rows panel people">{shown.map(({ c, text, due }) => (
          <li key={c.id}>
            <button type="button" className="rowhit" onClick={() => show(c.id)}>
              <span className="grow"><b>{c.name}</b>{words && <Tag>{stageName(c)}</Tag>}<small className="people-about">{about(c)}{about(c) && due && ' · '}{due && <em>Due {fmtShort(due)}</em>}</small>{text && <span className="people-gist">{text}</span>}</span>
            </button>
            {NEXT[c.stage] && <MoveOn c={c} onMove={() => setPick(words ? pick : stage)} />}
          </li>
        ))}</ul>}
        {more}
      </>}
      <Elsewhere n={others} to="/customers" name="Customers" q={q} />
      {open && <Person key={open.id} c={open} onClose={() => show(null)} />}
      {adding && <NewPerson prospect onClose={() => setAdding(false)} onOpen={(id, s) => { setAdding(false); if (STAGES.some(([k]) => k === s)) choose(s); show(id) }} />}
    </>
  )
}

/** One tap to the next stage. The list stays where it is, so you can work down it. */
function MoveOn({ c, onMove }) {
  const [busy, setBusy] = useState(false)
  const to = NEXT[c.stage]
  const name = to === 'customer' ? 'Customer' : STAGES.find(([s]) => s === to)[1]
  const go = async () => { setBusy(true); onMove(); await (to === 'customer' ? makeCustomer(c) : moveTo(c, to)); setBusy(false) }
  return <Btn className="small" kind="soft" icon="right" busy={busy} aria-label={`Move ${c.name} to ${name}`} onClick={go}>{name}</Btn>
}
