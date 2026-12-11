import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { deliver } from './actions.jsx'
import Icon from './art/icons.jsx'
import { CropArt, ProductArt, shortName } from './art/art.jsx'
import { keys, load, useResource, write } from './data.jsx'
import { Btn, Chips, Empty, Head, Panel, Tag, Wait, tryTo } from './kit.jsx'
import { NONE, dayName, fmt, fmtLong, grams, isoToday, num, plural, sum, gone, toLeave } from './lib.js'
import { Tabs } from './nav.jsx'
import Handover from './Handover.jsx'
import { OrderPanel } from './Orders.jsx'
import { BreakBanner } from './Breaks.jsx'
import './Orders.css'

const LOOK_AGAIN_MS = 12000                        // what another phone ticked shows up by itself

/**
 * The checklist is saved to the farm, one line at a time, so two people ticking different lines never undo each other. A tick remembers what the
 * line said, so a line that has changed since says so instead of looking done.
 */
function useTicks(day, key, ticks) {
  const [sent, setSent] = useState({})                         // shown straight away, until the farm's copy catches up
  useEffect(() => {
    const look = () => { if (document.visibilityState === 'visible') load(key) }
    const t = setInterval(look, LOOK_AGAIN_MS)
    window.addEventListener('focus', look)
    document.addEventListener('visibilitychange', look)
    return () => { clearInterval(t); window.removeEventListener('focus', look); document.removeEventListener('visibilitychange', look) }
  }, [key])
  const state = (item, seen) => {
    const mine = sent[`${day}|${item}`]
    if (mine !== undefined) return mine ? 'on' : 'off'
    const t = ticks.find((x) => x.item === item)
    return !t ? 'off' : t.seen === seen ? 'on' : 'changed'
  }
  const flip = async (item, seen, label) => {
    const on = state(item, seen) !== 'on'                      // a changed line is ticked afresh, not unticked
    const k = `${day}|${item}`
    setSent((s) => ({ ...s, [k]: on }))
    await tryTo(async () => { await write('/api/packing/tick', { body: { day, item, on, seen, label } }); await load(key) })
    setSent((s) => { const next = { ...s }; delete next[k]; return next })
  }
  return [state, flip]
}

// Cut, fill, hand over. Worked out from the orders, so it is always up to date. Opens on the next delivery day; prints on one page.
export default function Pack() {
  const today = isoToday()
  const [params, setParams] = useSearchParams()
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const days = [...new Set(orders.filter((o) => o.status !== 'cancelled' && o.delivery_date >= today).map((o) => o.delivery_date))].sort().slice(0, 6)
  const day = params.get('day') ?? orders.find((o) => o.delivery_date === today && o.status === 'confirmed')?.delivery_date ?? days.find((d) => d > today || orders.some((o) => o.delivery_date === d && o.status !== 'delivered')) ?? today
  const key = `/api/packing?from=${day}&to=${day}`
  const res = useResource(key)
  const d = res.data?.days[0]
  const products = useResource(keys.products).data?.items ?? NONE
  const [state, flip] = useTicks(day, key, d?.ticks ?? NONE)
  const [hand, setHand] = useState(null)
  const [panel, setPanel] = useState(null)                     // the order opened from its stop, to change or move it
  const list = days.includes(day) ? days : [day, ...days].sort()
  const missing = d ? d.orders.filter((o) => !o.lines.length) : NONE
  const guessed = d ? d.orders.filter((o) => o.is_estimate) : NONE
  const part = d && (missing.length > 0 || d.unknown.length > 0)                // the totals below are only what is written down
  const total = (text) => <span className="mono muted">{part ? `at least ${text}` : text}</span>
  // lines that were ticked and are not on the list any more (cancelled, moved, taken off): somebody may have packed it already
  const here = new Set(d ? [...d.crops.map((c) => c.item), ...d.products.map((p) => p.item), ...d.orders.map((o) => o.item)] : [])
  const offList = (d?.ticks ?? NONE).filter((t) => !here.has(t.item))
  const changed = d ? [...d.crops, ...d.products, ...d.orders].filter((x) => state(x.item, x.seen) === 'changed') : NONE
  const stops = d?.orders ?? NONE
  const customers = [...new Set(stops.map((o) => o.customer_id))]
  const move = (customerId, by) => {
    const order = [...customers]
    const i = order.indexOf(customerId), j = i + by
    if (j < 0 || j >= order.length) return
    ;[order[i], order[j]] = [order[j], order[i]]
    return tryTo(async () => { await write('/api/packing/stops', { method: 'PUT', body: { day, customers: order } }); await load(key) })
  }
  const loaded = stops.filter((o) => state(o.item, o.seen) === 'on').length, delivered = stops.filter((o) => gone(o)).length
  return (
    <>
      <Head title="Pack"><Tabs of="/orders" /><Btn icon="print" onClick={() => window.print()} disabled={!d}>Print</Btn></Head>
      <div className="noprint mb"><Chips label="Delivery day" value={day} onChange={(x) => setParams({ day: x }, { replace: true })} options={list.map((x) => [x, dayName(x)])} /></div>
      <h2 className="only-print">{fmtLong(day)}</h2>
      <div className="noprint"><BreakBanner from={day} what="delivering" /></div>
      <Wait res={res} />
      {res.data && !d && <Empty art={<ProductArt size={96} />} title="Nothing to pack">No orders go out on {fmtLong(day)}.</Empty>}
      {d && <>
        {(changed.length > 0 || offList.length > 0) && <div className="say warn mb noprint pack-check" role="alert"><Icon name="alert" /><div className="grow">
          <b>Changed since it was ticked: check again.</b>
          {changed.length > 0 && <div>{changed.map((x) => x.customer ?? shortName(x.name)).join(', ')}</div>}
          {offList.map((t) => <div key={t.item}>No longer on the list: {t.label || t.item} <button type="button" className="textlink" onClick={() => tryTo(async () => { await write('/api/packing/tick', { body: { day, item: t.item, on: false } }); await load(key) })}>Seen it</button></div>)}
        </div></div>}
        {d.missed.length > 0 && <p className="say bad mb"><Icon name="alert" /><span><b>Missed:</b> {d.missed.map((o) => o.customer).join(', ')}. Not delivered, nothing owed.</span><Link to="/orders">Orders</Link></p>}
        {missing.length > 0 && <p className="say warn mb"><Icon name="alert" /><span><b>Totals are incomplete.</b> No items recorded for {missing.map((o) => o.customer).join(', ')}.</span><Link to="/orders">Add them</Link></p>}
        {guessed.length > 0 && <p className="say warn mb"><Icon name="alert" /><span>Estimated, not confirmed: {guessed.map((o) => o.customer).join(', ')}. Counted in the totals.</span></p>}
        {d.unknown.length > 0 && <p className="say warn mb"><Icon name="alert" />{d.unknown.map(shortName).join(', ')}: nobody has said what goes in it.<Link to="/products">Add it</Link></p>}
        <div className="pack">
          <Panel title="Cut" icon="harvest" tone="harvest" aside={total(grams(sum(d.crops, (c) => c.grams)))}>
            <ul className="rows">{d.crops.map((c) => <li key={c.crop_id}><Ticky state={state(c.item, c.seen)} flip={() => flip(c.item, c.seen, `${shortName(c.name)} ${grams(c.grams)} to cut`)}><CropArt id={c.crop_id} size={38} /><b className="grow">{shortName(c.name)}</b><span className="mono">{grams(c.grams)}</span></Ticky></li>)}</ul>
          </Panel>
          <Panel title="Fill" icon="products" tone="sow" aside={total(num(sum(d.products, (p) => p.qty)))}>
            <ul className="rows">{d.products.map((p) => <li key={p.key}><Ticky state={state(p.item, p.seen)} flip={() => flip(p.item, p.seen, `${num(p.qty)} ${shortName(p.name)} to fill`)}><ProductArt crops={products.find((x) => `p${x.id}` === p.key)?.crops ?? p.contents} size={46} /><span className="grow"><b>{shortName(p.name)}</b><small>{p.contents.map((c) => `${shortName(c.name)} ${grams(c.grams)}`).join(', ')}</small></span><span className="mono">× {num(p.qty)}</span></Ticky></li>)}</ul>
            {d.packaging.length > 0 && <p className="muted pack-kit"><Icon name="box" />{d.packaging.map((k) => `${num(k.qty, 1)} ${k.unit === 'each' ? '' : `${k.unit} `}${k.name}`).join(' · ')}</p>}
          </Panel>
          <Panel title="Deliver" icon="deliver" tone="deliver" aside={<span className="mono muted">{plural(stops.length, 'drop')}{loaded ? ` · ${loaded} loaded` : ''}{delivered ? ` · ${delivered} delivered` : ''}</span>}>
            <p className="muted noprint">Tick = loaded in the van. It is not delivered until you press Mark delivered. The arrows set the order you drive every {fmt(day, { weekday: 'long' })}.</p>
            <ol className="rows stops">{stops.map((o) => {
              const where = [o.address_line1, o.town, o.postcode].filter(Boolean).join(', ')
              const at = customers.indexOf(o.customer_id)
              const full = orders.find((x) => x.id === o.id)
              const open = (o.status === 'confirmed' || toLeave(o)) && day <= today
              return (
                <li key={o.id} className={gone(o) ? 'done' : ''}>
                  <span className="stop-no mono">{at + 1}</span>
                  <Ticky state={state(o.item, o.seen)} word="Loaded" flip={() => flip(o.item, o.seen, `${o.customer}'s stop`)}><span className="grow"><b>{o.customer}</b> {o.is_estimate ? <Tag tone="warn">Estimate</Tag> : o.status === 'draft' && !o.shop_stock && <Tag tone="warn">No price</Tag>} {o.shop_stock && <Tag>Shop drop</Tag>} {o.check_break && <Tag tone="warn">Time off: check</Tag>} {o.date_verified === false && <Tag>Date from the accounts</Tag>}<span className="drop-what">{o.lines.length ? o.lines.map((l) => `${num(l.qty)} ${shortName(l.name)}`).join(', ') : 'No items recorded'}</span>
                    <small>{[where, o.phone].filter(Boolean).join(' · ')}</small>{(o.delivery_notes || o.notes) && <small><b>{[o.delivery_notes, o.notes].filter(Boolean).join('. ')}</b></small>}</span></Ticky>
                  <div className="stop-do noprint">
                    {gone(o) && <Tag tone="blue" icon="check">{o.shop_stock ? 'Left at shop' : 'Delivered'}</Tag>}
                    {open && full && <><Btn className="small" kind="tone" icon="deliver" onClick={() => deliver([full]).then(() => load(key))}>{o.shop_stock ? 'Mark left' : 'Mark delivered'}</Btn><Btn className="small" icon="edit" onClick={() => setHand(o.id)}>Short or missed</Btn></>}
                    <span className="stop-icons">
                    {customers.length > 1 && <><button type="button" className="icon-btn" disabled={at === 0} onClick={() => move(o.customer_id, -1)}><Icon name="down" className="flip" label={`${o.customer}: earlier in the run`} /></button>
                      <button type="button" className="icon-btn" disabled={at === customers.length - 1} onClick={() => move(o.customer_id, 1)}><Icon name="down" label={`${o.customer}: later in the run`} /></button></>}
                    {where && <a className="icon-btn" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`} target="_blank" rel="noreferrer"><Icon name="pin" label={`Map to ${o.customer}`} /></a>}
                    <button type="button" className="icon-btn" onClick={() => setPanel(o.id)}><Icon name="edit" label={`Open ${o.customer}'s order`} /></button>
                    <Link className="icon-btn" to={`/orders/${o.id}/delivery-note`}><Icon name="note" label={`Delivery note for ${o.customer}`} /></Link>
                    </span>
                  </div>
                </li>
              )
            })}</ol>
          </Panel>
        </div>
      </>}
      {panel && <OrderPanel id={panel} onClose={() => { setPanel(null); load(key) }} />}
      {orders.filter((o) => o.id === hand).map((o) => <Handover key={o.id} o={o} onClose={() => { setHand(null); load(key) }} />)}
    </>
  )
}
const Ticky = ({ state, flip, word, children }) => (
  <button type="button" className={`ticky grow${state === 'on' ? ' on' : ''}${state === 'changed' ? ' changed' : ''}`} aria-pressed={state === 'on'} onClick={flip}>
    <span className="box"><Icon name="check" />{word && <i className="noprint">{word}</i>}</span>{children}{state === 'changed' && <Tag tone="warn">Changed</Tag>}
  </button>
)
