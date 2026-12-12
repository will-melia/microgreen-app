import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Icon from './art/icons.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Chips, Empty, Head, Seg, Tag, Wait, useSome } from './kit.jsx'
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
  const show = (id) => setParams((previous) => {
    const next = new URLSearchParams(previous)
    if (id) next.set('id', id)
    else next.delete('id')
    return next
  }, { replace: true })
  const open = people.find((c) => String(c.id) === params.get('id'))
  return { res, people, q, setQ, adding, setAdding, show, open }
}
const Search = ({ q, setQ, children, placeholder = 'Name or town' }) => <label className="searchbox"><Icon name="search" /><input type="search" placeholder={placeholder} aria-label={children} value={q} onChange={(e) => setQ(e.target.value)} /></label>
const Elsewhere = ({ n, to, name, q }) => (n > 0 ? <p className="muted elsewhere">{plural(n, 'match', 'matches')} under <Link to={`${to}?q=${encodeURIComponent(q.trim())}`}>{name}</Link></p> : null)

const CUSTOMER_SCOPES = [['all', 'All'], ['active', 'Active'], ['paused', 'Paused']]
const OVERVIEW = [
  ['next', 'With an upcoming delivery', 'deliver', 'tone-deliver'],
  ['standing', 'On standing orders', 'repeat', 'tone-sow'],
  ['overdue', 'Overdue accounts', 'paid', 'customer-overdue'],
]
const inScope = (row, scope) => scope === 'all' || Boolean(row[scope])
const names = new Intl.Collator('en-GB', { sensitivity: 'base', numeric: true })
const byName = (a, b) => names.compare(a.c.name, b.c.name)

function CustomerRow({ row, show, ready }) {
  const { c, next, last, standing, balance, overdue, paused } = row
  const initials = c.name.trim().split(/\s+/).slice(0, 2).map((word) => [...word][0]).join('')
  return (
    <li>
      <button type="button" className="customer-row" onClick={() => show(c.id)} aria-label={`Open ${c.name}`} aria-describedby={`customer-details-${c.id}`}>
        <span className="customer-identity">
          <span className="customer-initials" data-type={c.customer_type} aria-hidden="true">{initials}</span>
          <span><strong>{c.name}</strong>{about(c) && <small>{about(c)}</small>}</span>
        </span>
        <span className="customer-status">
          <Tag tone={paused ? '' : 'good'} icon={paused ? 'pause' : undefined}>{paused ? 'Paused' : 'Active'}</Tag>
          {standing && <Tag icon="repeat">Standing</Tag>}
        </span>
        <span className="customer-order">
          {next ? <><Icon name="deliver" /><span>{dayName(next)}</span></> : <span className="muted">{last ? `Last ${fmtShort(last)}` : ready.next && ready.history ? 'No orders yet' : '—'}</span>}
        </span>
        <span className="customer-balance">
          {balance > 0 ? <><strong>{money(balance)}</strong>{overdue && <Tag tone="bad">Overdue</Tag>}</> : <span className="muted">—</span>}
        </span>
        <Icon name="right" className="customer-arrow" />
        <span id={`customer-details-${c.id}`} className="vh">
          {[about(c), paused ? 'Paused' : 'Active', standing && 'Standing order', next && `Next delivery ${dayName(next)}`,
            !next && last && `Last delivery ${fmtShort(last)}`, balance > 0 && `${money(balance)} outstanding`, overdue && 'Overdue'].filter(Boolean).join('. ')}
        </span>
      </button>
    </li>
  )
}

export default function Customers() {
  const { res, people, q, setQ, adding, setAdding, show, open } = usePeople()
  const orders = useResource(keys.orders)
  const summary = useResource(keys.customerSummary)
  const rota = useResource(keys.rota)
  const receivables = useResource(keys.receivables)
  const [scope, setScope] = useState('all')
  const [sort, setSort] = useState('name')
  const today = isoToday()
  const words = q.trim()
  const ready = { next: !!orders.data, standing: !!rota.data, overdue: !!receivables.data, history: !!summary.data }
  const upcoming = new Map()
  for (const o of orders.data?.orders ?? NONE) {
    if (!o.delivery_date || o.delivery_date < today || (o.status !== 'confirmed' && o.status !== 'draft')) continue
    const previous = upcoming.get(o.customer_id)
    if (!previous || o.delivery_date < previous) upcoming.set(o.customer_id, o.delivery_date)
  }
  const sold = new Map((summary.data?.customers ?? NONE).map((s) => [s.customer_id, s]))
  const standing = new Set((rota.data?.items ?? NONE).filter(isCurrent).map((r) => r.customer_id))
  const balances = new Map()
  const overdue = new Set()
  for (const r of receivables.data?.items ?? NONE) {
    balances.set(r.customer_id, (balances.get(r.customer_id) ?? 0) + Number(r.balance_owed))
    if (r.days_overdue > 0) overdue.add(r.customer_id)
  }
  const customers = people.filter(isCustomer).map((c) => ({
    c, active: c.active, paused: !c.active, next: upcoming.get(c.id), standing: c.active && standing.has(c.id),
    last: sold.get(c.id)?.last_delivery, sales: sold.get(c.id)?.total_sold ?? 0,
    balance: balances.get(c.id) ?? 0, overdue: overdue.has(c.id),
  }))
  const found = customers.filter((row) => inScope(row, scope) && matches(row.c, words))
  if (sort === 'sales') found.sort((a, b) => b.sales - a.sales || byName(a, b))
  else if (sort === 'delivery') found.sort((a, b) => (a.next ?? '9').localeCompare(b.next ?? '9') || byName(a, b))
  else found.sort(byName)
  const [shown, more] = useSome(found, 40, JSON.stringify([scope, sort, words]))
  const others = words ? people.filter((c) => !isCustomer(c) && matches(c, words)).length : 0

  const start = <Btn className="customer-add" icon="plus" kind="primary" onClick={() => setAdding(true)}>New customer</Btn>
  return (
    <>
      <Head title="Customers"><Tabs of="/customers" />{start}</Head>
      <Wait res={res} />
      {customers.length > 0 && <>
        <div className="customer-overview" role="group" aria-label="Filter by customer activity">
          {OVERVIEW.map(([key, label, icon, tone]) => (
            <button key={key} type="button" className={`customer-metric ${tone}`} aria-pressed={scope === key} disabled={!ready[key]} onClick={() => setScope(scope === key ? 'all' : key)}>
              <span className="customer-metric-icon"><Icon name={icon} /></span>
              <span className="customer-metric-copy"><strong>{ready[key] ? num(customers.filter((row) => inScope(row, key)).length) : '—'}</strong><span>{label}</span></span>
              <Icon name="right" className="customer-metric-arrow" />
            </button>
          ))}
        </div>
        <section className="customer-directory" aria-label="Customer directory">
          <div className="customer-tools">
            <Search q={q} setQ={setQ} placeholder="Name, town or postcode">Find a customer</Search>
            <Seg value={scope} onChange={setScope} options={CUSTOMER_SCOPES} label="Customer status" />
            <label className="customer-sort"><span className="vh">Sort customers</span><select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="name">Name A–Z</option>
              <option value="delivery" disabled={!ready.next}>Next delivery</option>
              <option value="sales" disabled={!ready.history}>Highest sales</option>
            </select></label>
          </div>
          <p className="customer-count" role="status">{num(found.length)} of {plural(customers.length, 'customer')}</p>
          {!found.length ? <Empty art={<Icon name="search" size={40} />} title="No customers match"
            action={<Btn onClick={() => { setQ(''); setScope('all') }}>Clear filters</Btn>} /> : <>
            <div className="customer-columns" aria-hidden="true">
              <span>Customer</span><span>Status</span><span>Delivery</span><span>Outstanding</span>
            </div>
            <ul className="customer-list">{shown.map((row) => <CustomerRow key={row.c.id} row={row} show={show} ready={ready} />)}</ul>
            {more}
          </>}
        </section>
      </>}
      {res.data && !customers.length && !words && <Empty art={<Icon name="customers" size={56} />} title="No customers yet" action={start}>A name is enough to start.</Empty>}
      {res.data && !customers.length && words && <Empty art={<Icon name="search" size={40} />} title="No customers match" action={<Btn onClick={() => setQ('')}>Clear search</Btn>} />}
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
