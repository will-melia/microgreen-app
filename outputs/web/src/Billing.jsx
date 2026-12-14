// The plan and payments screen: /setup/billing, and on its own when a subscription has ended (so it asks for no farm data:
// those requests are refused then). Card details are never typed here: Stripe's own pages take them.
import { useEffect, useRef, useState } from 'react'
import { api, authHeader } from './auth.jsx'
import { invalidate, useResource } from './data.jsx'
import { Btn, Err, Head, Panel, Tag, Wait } from './kit.jsx'
import { isoToday } from './lib.js'
import { download } from './pdf.js'
import { APP_NAME, GRACE_DAYS, TRIAL, TRIAL_WARN } from '../shared/app.js'
import './Billing.css'
import { at } from './base.js'

const KEY = '/api/billing'
const TRIES = 20                                  // after Checkout: ask every 3 seconds for about a minute, then offer a button

const day = (at) => new Date(at).toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' })
const pounds = (pence) => `£${(pence / 100).toFixed(2)}`
const param = (name) => new URLSearchParams(window.location.search).get(name)

/** Ask the server to check with Stripe, then show what it says everywhere. */
async function refresh() {
  try { if ((await api(`${KEY}?refresh=1`)).ok) await invalidate(KEY) } catch { /* offline: the next try, or the button */ }
}

async function downloadData() {
  const get = () => fetch(at('/api/export'), { headers: authHeader() })
  let r = await get()
  if (r.status === 401) { await api(KEY); r = await get() }                     // api() renews a sign-in that has run out
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The download did not work. Try again.')
  download(new File([await r.blob()], `${APP_NAME.toLowerCase()}-data-${isoToday()}.zip`, { type: 'application/zip' }))
}

export default function Billing({ signOut }) {
  const res = useResource(KEY)
  const b = res.data
  const [back] = useState(() => param('checkout'))                              // coming back from Stripe
  const [fromPortal] = useState(() => param('portal') === 'return')
  const [tries, setTries] = useState(0)
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState(null)
  const refreshed = useRef(false)

  const subscribed = b?.provider === 'stripe' && b.via === 'subscription'
  const pending = back === 'success' && Boolean(b) && !subscribed && b.via !== 'staff'

  useEffect(() => { if (fromPortal) refresh() }, [fromPortal])
  useEffect(() => {
    if (!pending || tries >= TRIES) return undefined
    const t = setTimeout(async () => { await refresh(); setTries(tries + 1) }, tries ? 3000 : 0)
    return () => clearTimeout(t)
  }, [pending, tries])
  // paid: everything that was refused or counted against the trial is asked for again
  useEffect(() => { if (back === 'success' && subscribed && !refreshed.current) { refreshed.current = true; invalidate() } }, [back, subscribed])
  useEffect(() => {                                                             // the back button from Stripe restores a busy page
    const ready = () => setBusy(null)
    window.addEventListener('pageshow', ready)
    return () => window.removeEventListener('pageshow', ready)
  }, [])

  const run = async (what, fn) => {
    setBusy(what); setErr(null)
    try { await fn() } catch (e) { setErr(e.message || 'That did not work. Try again.'); setBusy(null) }
  }
  const goTo = (path, what) => run(what, async () => {
    const r = await api(path, { method: 'POST', body: {} })
    if (!r.ok) throw new Error(r.error || 'That did not work. Try again.')
    window.location.assign(r.url)
  })
  const save = () => run('download', async () => { await downloadData(); setBusy(null) })

  return (
    <div className="billing">
      <Head title="Plan and payments">{signOut && <Btn icon="signout" onClick={signOut}>Sign out</Btn>}</Head>
      <Wait res={res} />
      {b && <>
        {pending && (
          <div className="say warn billing-say" role="status">
            <p><b>Payment pending.</b> {tries < TRIES ? 'Waiting for the payment to be confirmed. This usually takes a few seconds.' : 'It has not been confirmed yet. If you paid, it can take a few minutes. Please do not pay again.'}</p>
            {tries >= TRIES && <Btn className="small" busy={busy === 'check'} onClick={() => run('check', async () => { await refresh(); setBusy(null) })}>Check again</Btn>}
          </div>
        )}
        {back === 'success' && subscribed && <p className="say billing-say" role="status">Thank you. Your payment has gone through.</p>}
        {back === 'cancelled' && !subscribed && <p className="say billing-say" role="status">Checkout closed. Nothing was taken.</p>}
        <div className="billing-grid">
          <Plan b={b} pending={pending} busy={busy} onSubscribe={() => goTo(`${KEY}/checkout`, 'checkout')} onManage={() => goTo(`${KEY}/portal`, 'portal')} err={err} />
          <Used b={b} />
          <Panel title="Your data" icon="list">
            <div className="stack">
              <p className="muted">Customers, orders, sowings, harvests, costs and payments, as spreadsheet files in one zip. Yours to take at any time, whatever your plan.</p>
              <div><Btn icon="note" busy={busy === 'download'} onClick={save}>Download my data</Btn></div>
            </div>
          </Panel>
        </div>
      </>}
    </div>
  )
}

function tagOf(b) {
  if (b.via === 'staff') return ['', 'Staff']
  if (b.past_due) return ['bad', 'Payment failed']
  if (b.plan === 'trial') return ['blue', 'Free trial']
  if (b.plan === 'free') return ['bad', 'Ended']
  if (b.cancelling) return ['warn', 'Cancelling']
  return ['good', b.provider === 'stripe' ? 'Subscribed' : 'Paid']
}

function Status({ b }) {
  if (b.via === 'staff') return <p>You help run {APP_NAME}, so there is nothing to pay.</p>
  if (b.past_due) {
    return (
      <p className="say bad" role="alert">{b.access && b.paid_until
        ? `Your last payment did not go through. Update your card by ${day(Date.parse(b.paid_until) + GRACE_DAYS * 86400_000)} to keep using the app.`
        : 'Your last payment did not go through and access has stopped. Update your card to carry on. Your records are safe.'}</p>
    )
  }
  if (b.plan === 'trial') return <p>No time limit and no card needed. The trial ends when you have sown {TRIAL.trays} trays or made {TRIAL.orders} live orders.</p>
  if (b.plan === 'free') return <p className="say warn">Your subscription has ended. Your records are safe: subscribe to carry on, or download them.</p>
  if (b.provider !== 'stripe') return <p>{b.paid_until ? `You have access until ${day(b.paid_until)}. You can subscribe when it ends.` : 'Your access is set up. There is nothing to pay.'}</p>
  if (b.cancelling) return <p className="say warn">Cancelled. You keep full access until {b.paid_until ? day(b.paid_until) : 'the end of the paid month'}, and nothing more will be taken.</p>
  return <p>{b.paid_until ? `Your next payment is on ${day(b.paid_until)}.` : 'Your subscription is running.'}</p>
}

function Plan({ b, pending, busy, onSubscribe, onManage, err }) {
  const couldSubscribe = (b.plan === 'trial' || b.plan === 'free') && !b.past_due && !pending
  const manage = b.can_manage && (b.plan !== 'trial' || b.past_due) && !pending
  const [tone, tag] = tagOf(b)
  return (
    <Panel title="Your plan" icon="paid" aside={<Tag tone={tone}>{tag}</Tag>}>
      <div className="stack">
        <p className="billing-price"><b>£{b.price_gbp}</b> a month</p>
        {!pending && <Status b={b} />}
        {couldSubscribe && b.checkout_available && <p className="muted">Unlimited sowings and orders. Cancel whenever you like and keep access to the end of the month you paid for.</p>}
        {couldSubscribe && !b.checkout_available && <p className="say">Payments are not switched on yet.</p>}
        <div className="billing-go">
          {couldSubscribe && b.checkout_available && <Btn kind="primary" icon="paid" busy={busy === 'checkout'} onClick={onSubscribe}>{b.plan === 'trial' ? 'Upgrade' : 'Subscribe again'}</Btn>}
          {manage && <Btn kind={b.past_due ? 'primary' : ''} icon="invoice" busy={busy === 'portal'} onClick={onManage}>{b.past_due ? 'Update payment method' : 'Manage billing'}</Btn>}
        </div>
        <Err msg={err} />
        {manage && <p className="muted">Manage billing is where you change your card, get your receipts or cancel.</p>}
        <p className="muted">Cards are handled by Stripe. <a href={at('/legal/terms')} target="_blank" rel="noopener">Terms of use</a> · <a href={at('/legal/privacy')} target="_blank" rel="noopener">Privacy notice</a></p>
      </div>
    </Panel>
  )
}

function Used({ b }) {
  const { trays, orders, ai } = b.usage ?? {}
  const meters = []
  if (b.plan === 'trial' && trays?.limit != null) meters.push(<Meter key="trays" label="Trays sown" used={trays.used} limit={trays.limit} warn={TRIAL_WARN.trays} text={`${trays.used} of ${trays.limit}`} />)
  if (b.plan === 'trial' && orders?.limit != null) meters.push(<Meter key="orders" label="Live orders" used={orders.used} limit={orders.limit} warn={TRIAL_WARN.orders} text={`${orders.used} of ${orders.limit}`} note="An order counts once, when it is first delivered or invoiced." />)
  if (b.access && ai?.limit_pence) {
    meters.push(<Meter key="ai" label={ai.period === 'week' ? 'AI allowance this week' : 'AI allowance this month'} used={ai.used_pence} limit={ai.limit_pence} warn={ai.limit_pence * 0.8}
      text={`${pounds(ai.used_pence)} of ${pounds(ai.limit_pence)}`} note={ai.resets_on && `Starts again on ${day(ai.resets_on)}.`} />)
  }
  if (!meters.length) return null
  return <Panel title={b.plan === 'trial' ? 'Your free trial' : 'Used so far'} icon="chart"><div className="stack">{meters}</div></Panel>
}

function Meter({ label, used, limit, warn, text, note }) {
  return (
    <div className={`meter${used >= limit ? ' full' : used >= warn ? ' near' : ''}`}>
      <p><b>{label}</b><span>{text}</span></p>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)} aria-valuetext={text}>
        <i style={{ width: `${Math.min(100, (used / limit) * 100)}%` }} />
      </div>
      {note && <small className="muted">{note}</small>}
    </div>
  )
}
