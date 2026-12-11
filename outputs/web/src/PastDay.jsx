import { Link } from 'react-router-dom'
import { HOW, orderWords } from './actions.jsx'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { OrderArt } from './Today.jsx'
import { reasonName } from './Trays.jsx'
import { canMove } from './MoveOrder.jsx'
import { keys, useResource } from './data.jsx'
import { Tag, Wait } from './kit.jsx'
import { NONE, gone, grams, groupBy, money, plural, sum } from './lib.js'

const history = <Link className="lane-add" to="/trays/history"><Icon name="history" />Correct in History</Link>

/**
 * A day that has gone: what was written down on it, not what was planned. All grey, nothing to tick. An order can still be opened to put it right
 * or moved to today or later, and sowings and harvests are corrected under History.
 */
export default function PastDay({ day, onOpen, onMove }) {
  const plantingsR = useResource(keys.plantings), harvestsR = useResource(keys.harvests), discardsR = useResource(keys.discards), ordersR = useResource(keys.orders)
  const loading = [plantingsR, harvestsR, discardsR, ordersR].find((r) => r.loading || r.error)
  if (loading) return <Wait res={loading} />
  const { sown, cut, lost, orders, paid } = recordOf(day, { plantings: plantingsR.data.plantings, harvests: harvestsR.data.harvests, discards: discardsR.data.discards, orders: ordersR.data.orders })
  const delivered = orders.filter(gone)

  return (
    <div className="lanes past">
      <Done tone="sow" icon="sow" title="Sown" n={plural(sum(sown, (r) => r.trays), 'tray')} count={sown.length} none="Nothing sown" extra={sown.length > 0 && history}>
        {sown.map((r) => <Crop key={r.crop_id} r={r} />)}
      </Done>

      <Done tone="harvest" icon="harvest" title="Harvested" n={plural(sum(cut, (r) => r.trays), 'tray')} count={cut.length + lost.length} none="Nothing harvested" extra={cut.length + lost.length > 0 && history}>
        {cut.map((r) => <Crop key={r.crop_id} r={r} words={r.weight ? grams(r.weight) : 'Not weighed'} />)}
        {lost.map((r) => <Crop key={`lost${r.id}`} r={r} words={`Thrown away · ${reasonName(r.reason)}`} />)}
      </Done>

      <Done tone="deliver" icon="deliver" title="Delivered" n={plural(delivered.length, 'order')} count={orders.length} none="No deliveries">
        {orders.map((o) => (
          <li key={o.id} className="drop">
            <button type="button" className="rowhit" onClick={() => onOpen({ order: o.id })}>
              <OrderArt o={o} />
              <span className="grow"><b>{o.customer_name}</b><small>{o.shop_stock ? 'Shop drop · ' : ''}{orderWords(o)}</small></span>
              <span className="mono">{o.shop_stock ? '' : money(o.total)}</span>
            </button>
            {o.missed_at ? <Tag icon="alert">Missed</Tag> : !gone(o) && <Tag>Not marked delivered</Tag>}
            {canMove(o) && <div className="sow-links"><button type="button" aria-label={`Move ${o.customer_name} to today or later`} onClick={() => onMove(o.id)}><Icon name="calendar" />Move</button></div>}
          </li>
        ))}
      </Done>

      <Done tone="money" icon="paid" title="Paid" n={money(sum(paid, (p) => p.amount))} count={paid.length} none="No payments">
        {paid.map((p) => (
          <li key={`${p.customer_id}|${p.method}`}>
            <span className="grow"><b>{p.name}</b><small>{plural(p.orders, 'order')} · {HOW.find(([k]) => k === p.method)?.[1].toLowerCase() ?? p.method}</small></span>
            <span className="mono">{money(p.amount)}</span>
          </li>
        ))}
      </Done>
    </div>
  )
}

/** What was written down on `day`: sowings and harvests added up by crop, losses, the orders of that day and the money that came in. */
function recordOf(day, { plantings = NONE, harvests = NONE, discards = NONE, orders = NONE }) {
  const byCrop = (rows) => [...groupBy(rows, (r) => r.crop_id).values()].map((g) => ({ crop_id: g[0].crop_id, crop_name: g[0].crop_name, trays: sum(g, (r) => r.trays), weight: sum(g, (r) => r.yield_g) }))
  const money_in = orders.flatMap((o) => (o.payments ?? NONE).filter((p) => p.paid_on === day).map((p) => ({ ...p, customer_id: o.customer_id, name: o.customer_name })))
  return {
    sown: byCrop(plantings.filter((p) => p.sown_on === day)),
    cut: byCrop(harvests.filter((h) => h.harvested_on === day)),
    lost: discards.filter((d) => d.discarded_on === day),
    orders: orders.filter((o) => o.delivery_date === day && (o.status !== 'cancelled' || o.missed_at) && !o.shop_bill_for),
    paid: [...groupBy(money_in, (p) => `${p.customer_id}|${p.method}`).values()].map((g) => ({ customer_id: g[0].customer_id, name: g[0].name, method: g[0].method, orders: g.length, amount: sum(g, (p) => p.amount) })),
  }
}

function Crop({ r, words }) {
  return (
    <li>
      <CropArt id={r.crop_id} />
      <span className="grow"><b>{shortName(r.crop_name)}</b>{words && <small>{words}</small>}</span>
      <span className="qty"><b>{r.trays}</b>{r.trays === 1 ? 'tray' : 'trays'}</span>
    </li>
  )
}

function Done({ tone, icon, title, n, count, none, extra, children }) {
  return (
    <section className={`lane tone-${tone}${count ? '' : ' quiet'}`}>
      <header><span className="lane-i"><Icon name={icon} /></span><h2>{title}</h2>{count > 0 && <span className="lane-n">{n}</span>}</header>
      {count > 0 ? <ul className="rows">{children}</ul> : <p className="lane-none">{none}</p>}
      {extra && <footer>{extra}</footer>}
    </section>
  )
}
