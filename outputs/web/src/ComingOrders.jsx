// Every delivery that is coming, week by week: orders already made, standing orders not made yet, and what the forecast predicts.
// Each week and day is marked in that week's tag colour (tags.js), the colour of the trays grown for it.
import { useState } from 'react'
import { useAdd } from './nav.jsx'
import Icon from './art/icons.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Empty, Err, Panel, Wait } from './kit.jsx'
import { NONE, addDays, daysBetween, fmtDay, fmtShort, isoDow, isoToday, mondayOf, money, plural, sum } from './lib.js'
import OrderForm from './OrderForm.jsx'
import { OrderPanel, PlannedSheet, WeekDays } from './Orders.jsx'
import { WeekOutlook, PredictedKey, PredictedSheet, PredictionForm, cardsOf, setPrediction } from './Predicted.jsx'
import { tagger } from './tags.js'
import { WeekTag } from './WeekTag.jsx'

const weekTag = tagger([])                              // no sowings: every week gets its own colour, the one a single batch wears

export default function ComingOrders({ forecast, predicting }) {
  const res = useResource(keys.orders)
  const orders = res.data?.orders ?? NONE
  const today = isoToday()
  const cards = predicting ? cardsOf(forecast.rows) : NONE
  const live = orders.filter((o) => o.status !== 'cancelled' && !(o.status === 'draft' && !o.is_estimate && o.delivery_date < today))
  // at the weekend this week has nothing left to come, so start with next week
  const thisMonday = mondayOf(today)
  const left = [...live, ...cards].some((x) => x.delivery_date >= today && x.delivery_date <= addDays(thisMonday, 6))
  const first = left ? thisMonday : addDays(thisMonday, 7)
  // as far as the trays being sown now reach: the week of the furthest day the forecast looks to
  const weeks = Math.max(1, daysBetween(first, mondayOf(forecast.through)) / 7 + 1)
  const last = addDays(first, weeks * 7 - 1)
  // further ahead than real orders are made, the standing orders say what is coming
  const further = useResource(`/api/orders/planned?from=${first}&to=${last}`)
  const planned = further.data?.planned ?? NONE
  const add = useAdd()
  const [open, setOpen] = useState(null)
  const [plan, setPlan] = useState(null)
  const [edit, setEdit] = useState(null)
  const [guess, setGuess] = useState(null)
  const [adding, setAdding] = useState(false)
  const guessed = cards.find((c) => c.key === guess)
  const inRange = (x) => x.delivery_date >= first && x.delivery_date <= last
  const predicted = cards.filter(inRange)

  return <Panel title="Orders we expect" icon="orders" aside={predicting && <Btn className="small" icon="plus" onClick={() => setAdding(true)}>Add one I expect</Btn>}>
    {predicted.length > 0 && <PredictedKey cards={predicted} />}
    <Wait res={res} />
    <Err msg={further.error && 'Could not load the standing orders further ahead.'} />
    {res.data && ![...live, ...planned, ...cards].some(inRange) && <Empty title="Nothing is expected in these weeks." />}
    {res.data && Array.from({ length: weeks }, (_, i) => addDays(first, i * 7)).map((monday, i) => {
      const days = [0, 1, 2, 3, 4, 5, 6].map((d) => addDays(monday, d))
      const inWeek = (x) => x.delivery_date >= days[0] && x.delivery_date <= days[6]
      const made = live.filter(inWeek), standing = planned.filter(inWeek), maybe = cards.filter(inWeek)
      const tag = weekTag(0, monday, monday)
      const n = made.length + standing.length
      const total = sum(made, (o) => (o.shop_stock ? 0 : o.total)) + sum(standing, (p) => p.total)
      const weeksOn = Math.round((Date.parse(monday) - Date.parse(thisMonday)) / 604800000)
      return <details className="coming-week" key={monday} open={i === 0}>
        <summary><h3><Icon name="down" /><span>{weeksOn === 0 ? 'This week' : weeksOn === 1 ? 'Next week' : `Week of ${fmtShort(monday)}`}</span><WeekTag tag={tag} />
          <small className="muted mono">{`${plural(n, 'order')} · ${money(total)}${maybe.length ? `, plus ${maybe.length} predicted` : ''}`}</small></h3></summary>
        <WeekOutlook forecast={forecast} monday={monday} />
        <WeekDays days={days} orders={made} planned={standing} expected={maybe} colour={tag} onOrder={setOpen} onPlan={setPlan} onGuess={setGuess}
          tools={(d) => d >= today && <button type="button" className="icon-btn" onClick={() => add('order', { day: d })}><Icon name="plus" label={`Add an order for ${fmtDay(d)}`} /></button>} />
      </details>
    })}
    {open && <OrderPanel id={open} onClose={() => setOpen(null)} />}
    {plan && <PlannedSheet p={plan} onClose={() => setPlan(null)} onOrder={(id) => { setPlan(null); setOpen(id) }} onStanding={(cycle) => { setEdit({ customer_id: plan.customer_id, was: { weekday: isoDow(plan.delivery_date), cycle } }); setPlan(null) }} />}
    {edit && <OrderForm {...edit} onClose={() => setEdit(null)} />}
    {guessed && <PredictedSheet card={guessed} forecast={forecast} onClose={() => setGuess(null)} />}
    {adding && <PredictionForm prediction={{}} customers={forecast.customers} products={forecast.products} through={forecast.through}
      onClose={() => setAdding(false)} onSave={setPrediction} />}
  </Panel>
}
