import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Icon from './art/icons.jsx'
import { CropArt, ProductArt, shortName } from './art/art.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Chips, Empty, Head, Panel, Tag, Wait } from './kit.jsx'
import { NONE, dayName, fmtLong, grams, isoToday, num, plural, sum } from './lib.js'
import { Tabs } from './nav.jsx'
import './Orders.css'

// What you have ticked off today stays ticked on this device until the day is over.
const KEY = 'packed'
const read = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? {} } catch { return {} } }
function useTicks(day) {
  const [all, setAll] = useState(read)
  const mine = all[day] ?? NONE
  const flip = (k) => {
    const next = { ...Object.fromEntries(Object.entries(all).filter(([d]) => d >= isoToday())), [day]: mine.includes(k) ? mine.filter((x) => x !== k) : [...mine, k] }
    setAll(next)
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* private window: ticks last until the page closes */ }
  }
  return [(k) => mine.includes(k), flip]
}

// Cut, fill, hand over. Worked out from the orders, so it is always up to date. Opens on the next delivery day; prints on one page.
export default function Pack() {
  const today = isoToday()
  const [params, setParams] = useSearchParams()
  const orders = useResource(keys.orders).data?.orders ?? NONE
  const days = [...new Set(orders.filter((o) => o.status !== 'cancelled' && o.delivery_date >= today).map((o) => o.delivery_date))].sort().slice(0, 6)
  const day = params.get('day') ?? orders.find((o) => o.delivery_date === today && o.status === 'confirmed')?.delivery_date ?? days.find((d) => d > today || orders.some((o) => o.delivery_date === d && o.status !== 'delivered')) ?? today
  const res = useResource(`/api/packing?from=${day}&to=${day}`)
  const d = res.data?.days[0]
  const products = useResource(keys.products).data?.items ?? NONE
  const [on, flip] = useTicks(day)
  const list = days.includes(day) ? days : [day, ...days].sort()
  const missing = d ? d.orders.filter((o) => !o.lines.length) : NONE
  const guessed = d ? d.orders.filter((o) => o.is_estimate) : NONE
  const part = d && (missing.length > 0 || d.unknown.length > 0)                // the totals below are only what is written down
  const total = (text) => <span className="mono muted">{part ? `at least ${text}` : text}</span>
  return (
    <>
      <Head title="Pack"><Tabs of="/orders" /><Btn icon="print" onClick={() => window.print()} disabled={!d}>Print</Btn></Head>
      <div className="noprint mb"><Chips label="Delivery day" value={day} onChange={(x) => setParams({ day: x }, { replace: true })} options={list.map((x) => [x, dayName(x)])} /></div>
      <h2 className="only-print">{fmtLong(day)}</h2>
      <Wait res={res} />
      {res.data && !d && <Empty art={<ProductArt size={96} />} title="Nothing to pack">No orders go out on {fmtLong(day)}.</Empty>}
      {d && <>
        {missing.length > 0 && <p className="say warn mb"><Icon name="alert" /><span><b>Totals are incomplete.</b> No items recorded for {missing.map((o) => o.customer).join(', ')}.</span><Link to="/orders">Add them</Link></p>}
        {guessed.length > 0 && <p className="say warn mb"><Icon name="alert" /><span>Estimated, not confirmed: {guessed.map((o) => o.customer).join(', ')}. Counted in the totals.</span></p>}
        {d.unknown.length > 0 && <p className="say warn mb"><Icon name="alert" />{d.unknown.map(shortName).join(', ')}: nobody has said what goes in it.<Link to="/products">Add it</Link></p>}
        <div className="pack">
          <Panel title="Cut" icon="harvest" tone="harvest" aside={total(grams(sum(d.crops, (c) => c.grams)))}>
            <ul className="rows">{d.crops.map((c) => <li key={c.crop_id}><Ticky on={on(`c${c.crop_id}`)} flip={() => flip(`c${c.crop_id}`)}><CropArt id={c.crop_id} size={38} /><b className="grow">{shortName(c.name)}</b><span className="mono">{grams(c.grams)}</span></Ticky></li>)}</ul>
          </Panel>
          <Panel title="Fill" icon="products" tone="sow" aside={total(num(sum(d.products, (p) => p.qty)))}>
            <ul className="rows">{d.products.map((p) => <li key={p.key}><Ticky on={on(p.key)} flip={() => flip(p.key)}><ProductArt crops={products.find((x) => `p${x.id}` === p.key)?.crops ?? p.contents} size={46} /><span className="grow"><b>{shortName(p.name)}</b><small>{p.contents.map((c) => `${shortName(c.name)} ${grams(c.grams)}`).join(', ')}</small></span><span className="mono">× {num(p.qty)}</span></Ticky></li>)}</ul>
            {d.packaging.length > 0 && <p className="muted pack-kit"><Icon name="box" />{d.packaging.map((k) => `${num(k.qty, 1)} ${k.unit === 'each' ? '' : `${k.unit} `}${k.name}`).join(' · ')}</p>}
          </Panel>
          <Panel title="Deliver" icon="deliver" tone="deliver" aside={<span className="mono muted">{plural(d.orders.length, 'drop')}</span>}>
            <ul className="rows">{d.orders.map((o) => {
              const where = [o.address_line1, o.town, o.postcode].filter(Boolean).join(', ')
              return (
                <li key={o.id}><Ticky on={on(`o${o.id}`)} flip={() => flip(`o${o.id}`)}><span className="grow"><b>{o.customer}</b> {o.is_estimate ? <Tag tone="warn">Estimate</Tag> : o.status === 'draft' && <Tag tone="warn">No price</Tag>} {o.date_verified === false && <Tag>Date from the accounts</Tag>}<span className="drop-what">{o.lines.length ? o.lines.map((l) => `${num(l.qty)} ${shortName(l.name)}`).join(', ') : 'No items recorded'}</span>
                  <small>{[where, o.phone].filter(Boolean).join(' · ')}</small>{(o.delivery_notes || o.notes) && <small><b>{[o.delivery_notes, o.notes].filter(Boolean).join('. ')}</b></small>}</span></Ticky>
                  {where && <a className="icon-btn noprint" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`} target="_blank" rel="noreferrer"><Icon name="pin" label={`Map to ${o.customer}`} /></a>}
                  <Link className="icon-btn noprint" to={`/orders/${o.id}/delivery-note`}><Icon name="note" label={`Delivery note for ${o.customer}`} /></Link></li>
              )
            })}</ul>
          </Panel>
        </div>
      </>}
    </>
  )
}
const Ticky = ({ on, flip, children }) => <button type="button" className={`ticky grow${on ? ' on' : ''}`} aria-pressed={on} onClick={flip}><span className="box"><Icon name="check" /></span>{children}</button>
