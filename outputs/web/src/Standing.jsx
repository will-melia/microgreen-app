import { useState } from 'react'
import Icon from './art/icons.jsx'
import { ProductArt, shortName } from './art/art.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Empty, Head, Wait } from './kit.jsx'
import { DAY_LONG, NONE, WEEKDAYS, addDays, fmtShort, groupBy, isoDow, isoToday, plural } from './lib.js'
import { Tabs, useAdd } from './nav.jsx'
import OrderForm, { isCurrent, nextFortnight } from './OrderForm.jsx'
import './Orders.css'

// Who gets what, every week. Tap a box to change it, an empty one to start. Everything here turns into orders by itself, four weeks ahead.
export default function Standing() {
  const res = useResource(keys.rota)
  const customers = useResource(keys.customers).data?.items ?? NONE
  const products = useResource(keys.products).data?.items ?? NONE
  const settings = useResource(keys.settings).data?.settings
  const [edit, setEdit] = useState(null)
  const add = useAdd()
  const lines = (res.data?.items ?? NONE).filter(isCurrent)
  const used = new Set(lines.map((l) => l.weekday))
  const days = WEEKDAYS.filter(([d]) => used.has(d) || (settings?.delivery_days ?? NONE).includes(d) || (!used.size && !settings?.delivery_days?.length))
  const rows = customers.filter((c) => (c.stage ?? 'customer') === 'customer' && lines.some((l) => l.customer_id === c.id)).sort((a, b) => b.active - a.active || a.name.localeCompare(b.name))
  const open = (c, weekday, cycle) => setEdit({ customer_id: c.id, day: cycle ? null : days.length ? nextOn(weekday) : null, repeat: 'every', was: cycle ? { weekday, cycle } : undefined, key: `${c.id}${weekday}${cycle}` })
  return (
    <>
      <Head title="Standing orders" sub={<span className="hide-s">They carry on every week until you end them. The next four weeks are already orders.</span>}><Tabs of="/orders" /><Btn icon="plus" kind="primary" onClick={() => add('order', { repeat: 'every' })}><span className="hide-s">New standing order</span><span className="only-s">New</span></Btn></Head>
      <Wait res={res} />
      {res.data && !rows.length && <Empty art={<Icon name="repeat" size={56} />} title="No standing orders" action={<Btn kind="primary" icon="plus" onClick={() => add('order', { repeat: 'every' })}>New standing order</Btn>}>For customers who have the same thing every week. Set it once and the orders, sowing and packing follow.</Empty>}
      {rows.length > 0 && (
        <div className="scroll-x"><table className="stand">
          <thead><tr><th>Customer</th>{days.map(([d]) => <th key={d}>{DAY_LONG[d]}</th>)}</tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.id} className={c.active ? '' : 'off'}>
              <th scope="row">{c.name}<small>{c.active ? c.town : 'Paused'}</small></th>
              {days.map(([d, short]) => {
                const here = [...groupBy(lines.filter((l) => l.customer_id === c.id && l.weekday === d), (l) => l.cycle)].sort(([a], [b]) => (b === 'every') - (a === 'every') || a.localeCompare(b))
                return (
                  <td key={d} data-day={short}><div className="scells">
                    {here.map(([cycle, ls]) => (
                      <button key={cycle} type="button" className="scell has" onClick={() => open(c, d, cycle)} title={ls.map((l) => `${l.qty} ${shortName(products.find((p) => p.id === l.product_id)?.name)}`).join(', ')}>
                        <span className="olines">{ls.map((l) => <span key={l.id}><ProductArt crops={products.find((p) => p.id === l.product_id)?.crops} size={34} /><i>{l.qty}</i></span>)}</span>
                        {cycle !== 'every' && <small><Icon name="repeat" />every 2 weeks{settings?.rota_week1_start && nextFortnight(settings.rota_week1_start, cycle, d) ? `, next ${fmtShort(nextFortnight(settings.rota_week1_start, cycle, d))}` : ''}</small>}
                        {ls.every((l) => l.valid_from > isoToday()) && <small>from {fmtShort(ls.map((l) => l.valid_from).sort()[0])}</small>}
                        {ls.some((l) => l.valid_to) && <small>until {fmtShort(ls.find((l) => l.valid_to).valid_to)}</small>}
                      </button>
                    ))}
                    {!here.length && <button type="button" className="scell" aria-label={`Add ${c.name} on ${short}`} onClick={() => open(c, d)}><Icon name="plus" /></button>}
                  </div></td>
                )
              })}
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {rows.length > 0 && <p className="muted" style={{ marginTop: 10 }}>{plural(rows.filter((c) => c.active).length, 'customer')} on a standing order.</p>}
      {edit && <OrderForm {...edit} onClose={() => setEdit(null)} />}
    </>
  )
}
const nextOn = (weekday) => { for (let i = 0; i < 7; i++) { const d = addDays(isoToday(), i); if (isoDow(d) === weekday) return d } return null }
