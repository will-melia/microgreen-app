import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Icon from './art/icons.jsx'
import { shortName } from './art/art.jsx'
import MoveDay from './MoveDay.jsx'
import LogoPicker from './Logo.jsx'
import { BreakList } from './Breaks.jsx'
import Account from './Account.jsx'
import { keys, useResource, write } from './data.jsx'
import { Btn, Err, Field, Form, Head, Panel, Switch, Wait, toast, tryTo, useSave } from './kit.jsx'
import { DAY_LONG, NONE, WEEKDAYS, plural } from './lib.js'

// The few things the app needs to know once. Days save as you tap them; everything else shows Save when you change it.
const CURRENCIES = [['GBP', '£ pounds'], ['EUR', '€ euros'], ['USD', '$ dollars'], ['AUD', 'A$ Australia'], ['CAD', 'C$ Canada'], ['NZD', 'NZ$ New Zealand']]
const KINDS = [['owner', 'Owner'], ['family', 'Family'], ['employee', 'Employee'], ['seasonal', 'Seasonal'], ['volunteer', 'Volunteer'], ['contractor', 'Contractor']]

export default function Setup({ user, signOut, reloadUser }) {
  const meR = useResource(keys.me), setR = useResource(keys.settings)
  const me = meR.data, s = setR.data?.settings
  if (!me || !s) return <><Head title="Setup" /><Wait res={me ? setR : meR} /></>
  const fresh = !me.farm
  return (
    <>
      <Head title={fresh ? 'Welcome' : 'Setup'} sub={fresh ? 'Your farm’s details and logo go on invoices. Fill these in and you are ready.' : null}><span className="muted">{user?.email}</span><Btn icon="signout" onClick={signOut}>Sign out</Btn></Head>
      {fresh && <Spreadsheets fresh />}
      <div className="setup">
        <Farm farm={me.farm} />
        {!fresh && <Spreadsheets />}
        <Panel title="Your plan" icon="paid"><p className="muted">Your free trial or subscription, what you have used, and a download of your data.</p><p><Link className="textlink" to="/setup/billing">Plan and payments</Link></p></Panel>
        {!fresh && <Days s={s} />}
        {!fresh && <ForecastSettings s={s} />}
        {!fresh && <Panel title="Time off" icon="calendar"><p className="muted">A holiday or any days closed. Standing orders skip those days and carry on afterwards. For one customer going away, open them under Customers.</p><BreakList /></Panel>}
        {!fresh && <Invoices s={s} />}
        <You me={me.me} onSaved={reloadUser} />
        {!fresh && <Team farm={me.farm} staff={me.staff} />}
        {!fresh && <Notes farm={me.farm} />}
        <Account />
      </div>
    </>
  )
}

/** The way in for records kept elsewhere. A new account sees it first, across the top. */
function Spreadsheets({ fresh }) {
  return (
    <Panel title={fresh ? 'Already keep records in spreadsheets?' : 'Your spreadsheets'} icon="upload" className={fresh ? 'setup-first' : ''}>
      <p className="muted">Upload your Excel or CSV files and the assistant brings them in: customers, sales, sowings and costs.{fresh && ' You see what it found before anything is added.'}</p>
      <p><Link className={fresh ? 'btn primary' : 'btn'} to="/setup/import"><Icon name="upload" />Upload your spreadsheets</Link></p>
    </Panel>
  )
}

/** A panel of boxes that shows Save only once something has changed. */
function Box({ title, icon, start, onSave, children, className, begin }) {
  const [f, setF] = useState(start)
  const [run, busy, err] = useSave()
  const dirty = JSON.stringify(f) !== JSON.stringify(start)
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const save = () => run(async () => { await onSave(f); toast('Saved') })
  return (
    <Panel title={title} icon={icon} className={className} aside={dirty && !begin && <Btn className="small" kind="primary" icon="check" busy={busy} onClick={save}>Save</Btn>}>
      <Form onSave={() => dirty && save()}>{children(f, set, setF)}<Err msg={err} />{begin && <Btn kind="primary" icon="check" className="full" busy={busy} disabled={!dirty} onClick={save}>{begin}</Btn>}<button type="submit" hidden /></Form>
    </Panel>
  )
}

function Farm({ farm }) {
  const navigate = useNavigate()
  const start = { name: '', addressLine1: '', addressLine2: '', town: '', county: '', postcode: '', phone: '', website: '', legalName: '', email: '', vatNumber: '', companyNumber: '', ...Object.fromEntries(Object.entries(farm ?? {}).map(([k, v]) => [k, v ?? ''])) }
  return (
    <Box key={JSON.stringify(start)} title="Your farm" icon="house" start={start} begin={farm ? null : 'Save and start'} onSave={async (f) => { await write('/api/onboarding/farm', { method: 'PUT', body: f }, [keys.me]); if (!farm) navigate('/crops') }}>
      {(f, set) => <>
        <LogoPicker />
        <Field label="Farm name"><input type="text" value={f.name} onChange={set('name')} required maxLength={120} autoFocus={!farm} /></Field>
        <Field label="Your name or company name, if different" hint="A sole trader’s own name, or a limited company’s registered name."><input type="text" value={f.legalName} onChange={set('legalName')} maxLength={160} /></Field>
        <Field label="Address"><input type="text" value={f.addressLine1} onChange={set('addressLine1')} maxLength={120} autoComplete="address-line1" /></Field>
        {f.addressLine2 && <Field label="Address, second line"><input type="text" value={f.addressLine2} onChange={set('addressLine2')} maxLength={120} /></Field>}
        <div className="three"><Field label="Town"><input type="text" value={f.town} onChange={set('town')} maxLength={80} /></Field><Field label="County"><input type="text" value={f.county} onChange={set('county')} maxLength={80} /></Field><Field label="Postcode"><input type="text" value={f.postcode} onChange={set('postcode')} maxLength={12} /></Field></div>
        <div className="two"><Field label="Phone"><input type="tel" value={f.phone} onChange={set('phone')} maxLength={30} /></Field><Field label="Website"><input type="text" inputMode="url" value={f.website} onChange={set('website')} maxLength={200} /></Field></div>
        <Field label="Email for invoices"><input type="email" value={f.email} onChange={set('email')} maxLength={254} autoComplete="email" /></Field>
        <div className="two"><Field label="VAT number, if registered"><input type="text" value={f.vatNumber} onChange={set('vatNumber')} maxLength={20} /></Field><Field label="Company number, if limited"><input type="text" value={f.companyNumber} onChange={set('companyNumber')} maxLength={20} /></Field></div>
      </>}
    </Box>
  )
}

function Days({ s }) {
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const [move, setMove] = useState(null)                                     // 'sow', 'harvest' or 'deliver'
  // crops that are sown on a day of their own, whatever is ticked here
  const own = WEEKDAYS.map(([d]) => [d, guide.filter((g) => g.sow_day === d).map((g) => shortName(g.name))]).filter(([, names]) => names.length)
  const flip = (k, d) => { const now = s[k] ?? NONE; tryTo(() => write('/api/settings', { method: 'PUT', body: { [k]: now.includes(d) ? now.filter((x) => x !== d) : [...now, d].sort() } }, ['/api/settings', '/api/forecast', '/api/harvest-plan', '/api/plantings', '/api/harvests'])) }
  return (
    <Panel title="Your week" icon="calendar">
      <div className="stack">{[['planting_days', 'Sow on', 'sow'], ['harvest_days', 'Harvest on', 'harvest'], ['delivery_days', 'Deliver on', 'deliver']].map(([k, label, tone]) => (
        <div key={k} className={`tone-${tone} weekdays`}><b><Icon name={tone} />{label}</b><div role="group" aria-label={label}>{WEEKDAYS.map(([d, t]) => <button key={d} type="button" aria-pressed={(s[k] ?? NONE).includes(d)} className={(s[k] ?? NONE).includes(d) ? 'on' : ''} onClick={() => flip(k, d)}>{t}</button>)}</div>{k === 'harvest_days' && <small className="muted" style={{ gridColumn: '1 / -1' }}>Leave this empty if you harvest on the delivery day itself. Set it if you cut the day before.</small>}
          {k === 'planting_days' && own.length > 0 && <small className="muted" style={{ gridColumn: '1 / -1' }}>Some crops have their own sowing day: {own.map(([d, names]) => `${DAY_LONG[d]} (${names.join(', ')})`).join('; ')}. Change one under Crops, or move the whole day below.</small>}
          <button type="button" className="textlink move-day" style={{ gridColumn: '1 / -1', justifySelf: 'start' }} onClick={() => setMove(tone)}>Move a {{ sow: 'sowing', harvest: 'harvest', deliver: 'delivery' }[tone]} day to another</button></div>
      ))}<p className="muted">Leave sowing or delivery empty if any day will do. The sowing plan and the harvest land on these days. To change just one week, use “Change day” on Today.</p></div>
      {move && <MoveDay kind={move} onClose={() => setMove(null)} />}
    </Panel>
  )
}

function ForecastSettings({ s }) {
  const info = useResource(s.forecast_enabled ? keys.plantingForecast : null).data
  const start = { forecast_enabled: s.forecast_enabled, forecast_margin: s.forecast_margin, forecast_days: s.forecast_days ?? '' }
  const estimate = info?.settings.spare_per_week
  const suggestion = info?.margin_suggestion
  return <Box key={JSON.stringify(start)} title="Planting forecast" icon="sow" start={start}
    onSave={(f) => write('/api/settings', { method: 'PUT', body: f }, ['/api/settings', '/api/forecast', '/api/planting-forecast'])}>
    {(f, set, setF) => <>
      <Switch on={f.forecast_enabled} onChange={() => setF({ ...f, forecast_enabled: !f.forecast_enabled })}>Predict orders</Switch>
      <div className="two">
        <Field label="Spare trays (%)"><input type="number" min="0" max="100" step="1" required value={f.forecast_margin} onChange={set('forecast_margin')} /></Field>
        <Field label="At most this far ahead (days)"><input type="number" min="7" max="42" step="1" placeholder="automatic" value={f.forecast_days} onChange={set('forecast_days')} /></Field>
      </div>
      <p className="muted">{Number(f.forecast_margin) && estimate != null && Number(f.forecast_margin) === s.forecast_margin
        ? `This adds about ${plural(estimate, 'spare tray')} across a forecast week.`
        : `Adds ${Number(f.forecast_margin) || 0}% to expected demand before it is rounded to whole trays.`} It only predicts as far as the last delivery your next sowing is for{info?.settings.days ? ` (${info.settings.days} days now)` : ''}; a number here can only shorten that.</p>
      {suggestion && <p>From {suggestion.weeks} weeks of checks, {suggestion.percentage}% would have covered {Math.round(suggestion.coverage * 100)}% of observed irregular demand.</p>}
    </>}
  </Box>
}

function Invoices({ s }) {
  const start = { payment_details: s.payment_details ?? '', invoice_prefix: s.invoice_prefix ?? '', invoice_next_no: s.invoice_next_no, currency: s.currency, default_unit: s.default_unit }
  return (
    <Box key={JSON.stringify(start)} title="Invoices" icon="invoice" start={start} onSave={(f) => write('/api/settings', { method: 'PUT', body: f }, ['/api/settings'])}>
      {(f, set) => <>
        <Field label="How to pay you, printed on every invoice"><textarea value={f.payment_details} onChange={set('payment_details')} maxLength={1000} placeholder={'Account name\nSort code and account number'} /></Field>
        <div className="three"><Field label="Numbers start with"><input type="text" value={f.invoice_prefix} onChange={set('invoice_prefix')} maxLength={20} /></Field><Field label="Next number"><input type="number" min="1" step="1" value={f.invoice_next_no} onChange={set('invoice_next_no')} /></Field>
          <Field label="Money"><select value={f.currency} onChange={set('currency')}>{[...CURRENCIES, ...(CURRENCIES.some(([k]) => k === f.currency) ? [] : [[f.currency, f.currency]])].map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></Field></div>
        <small className="muted">The next one will be {f.invoice_prefix}{String(f.invoice_next_no).padStart(4, '0')}.</small>
      </>}
    </Box>
  )
}

function You({ me, onSaved }) {
  const start = { displayName: me.displayName ?? '', phone: me.phone ?? '', jobTitle: me.jobTitle ?? '', aboutMe: me.aboutMe ?? '' }
  return (
    <Box key={JSON.stringify(start)} title="You" icon="person" start={start} onSave={async (f) => { await write('/api/onboarding/me', { method: 'PUT', body: f }, [keys.me]); onSaved?.() }}>
      {(f, set) => <><div className="two"><Field label="Name"><input type="text" value={f.displayName} onChange={set('displayName')} required maxLength={80} autoComplete="name" /></Field><Field label="Phone"><input type="tel" value={f.phone} onChange={set('phone')} maxLength={30} autoComplete="tel" /></Field></div>
        <Field label="Your job on the farm"><input type="text" value={f.jobTitle} onChange={set('jobTitle')} maxLength={80} /></Field></>}
    </Box>
  )
}

function Team({ farm, staff }) {
  const start = { staff }
  return (
    <Box key={JSON.stringify(start)} title="Who works with you" icon="customers" start={start} onSave={async (f) => {
      const list = f.staff.filter((p) => p.name?.trim())
      await write('/api/onboarding/staff', { method: 'PUT', body: { staff: list } }, [keys.me])
      if ((farm.teamSize ?? 0) < list.length + 1) await write('/api/onboarding/farm', { method: 'PUT', body: { ...farm, teamSize: list.length + 1 } }, [keys.me])
    }}>
      {(f, _set, setF) => {
        const person = (i, k) => (e) => setF({ staff: f.staff.map((p, j) => (j === i ? { ...p, [k]: e.target.value } : p)) })
        return <>
          {f.staff.map((p, i) => <div key={i} className="row person"><input type="text" aria-label="Name" placeholder="Name" value={p.name ?? ''} onChange={person(i, 'name')} maxLength={80} /><input type="text" aria-label="Job" placeholder="Job" value={p.job ?? ''} onChange={person(i, 'job')} maxLength={80} /><select aria-label="Type" value={p.kind ?? 'employee'} onChange={person(i, 'kind')}>{KINDS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select><button type="button" className="icon-btn" onClick={() => setF({ staff: f.staff.filter((_, j) => j !== i) })}><Icon name="x" label={`Remove ${p.name || 'this person'}`} /></button></div>)}
          <div><Btn className="small" icon="plus" onClick={() => setF({ staff: [...f.staff, { name: '', job: '', kind: 'employee' }] })}>Add a person</Btn></div>
        </>
      }}
    </Box>
  )
}

function Notes({ farm }) {
  const start = { about: farm.about ?? '', aiNotes: farm.aiNotes ?? '' }
  return (
    <Box key={JSON.stringify(start)} title="Notes for your assistant" icon="note" start={start} onSave={async (f) => {
      if (f.about !== start.about) await write('/api/onboarding/farm', { method: 'PUT', body: { ...farm, about: f.about } })
      await write('/api/onboarding/farm/notes', { method: 'PUT', body: { aiNotes: f.aiNotes } }, [keys.me])
    }}>
      {(f, set) => <><Field label="About the farm"><textarea value={f.about} onChange={set('about')} maxLength={2000} /></Field><Field label="Anything else it should know"><textarea value={f.aiNotes} onChange={set('aiNotes')} maxLength={8000} placeholder="Customers, routines, how you like things done" /></Field></>}
    </Box>
  )
}
