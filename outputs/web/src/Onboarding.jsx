import { useEffect, useState } from 'react'
import { api } from './auth.jsx'
import './Onboarding.css'

const KINDS = [['owner', 'Owner'], ['family', 'Family'], ['employee', 'Employee'], ['seasonal', 'Seasonal'], ['volunteer', 'Volunteer'], ['contractor', 'Contractor']]

// One labelled field with its own inline error. No browser-native validation bubbles anywhere:
// the form is noValidate and every message below is ours.
function Field({ label, hint, error, children }) {
  return (
    <div className={`ob-field${error ? ' bad' : ''}`}>
      <span className="ob-label">{label}</span>
      {children}
      {error ? <span className="ob-error" role="alert">{error}</span> : hint && <span className="ob-hint">{hint}</span>}
    </div>
  )
}

// Client-side checks per step. They mirror the server's rules; the server stays the authority.
const rules = {
  'About you': ({ me }) => {
    const e = {}
    if (!me.displayName?.trim()) e.displayName = 'Please enter your name.'
    if (me.phone?.trim() && me.phone.replace(/\D/g, '').length < 6) e.phone = 'That doesn’t look like a phone number.'
    return e
  },
  'Your farm': ({ farm }) => {
    const e = {}
    if (!farm.name?.trim()) e.name = 'Please enter your farm name.'
    if (!farm.addressLine1?.trim()) e.addressLine1 = 'Please enter the first line of your farm address.'
    if (!farm.town?.trim()) e.town = 'Please enter your town or city.'
    if (farm.phone?.trim() && farm.phone.replace(/\D/g, '').length < 6) e.phone = 'That doesn’t look like a phone number.'
    return e
  },
  'Your team': ({ farm, staff }) => {
    const e = {}
    const t = String(farm.teamSize ?? '').trim()
    if (t && !/^\d{1,4}$/.test(t)) e.teamSize = 'Enter a whole number, like 3.'
    staff.forEach((p, i) => { if ((p.job?.trim()) && !p.name?.trim()) e[`staff${i}`] = 'Add a name for this person.' })
    return e
  },
  'For your AI assistant': () => ({}),
}

export default function Onboarding({ firstTime, onDone, onCancel }) {
  const [data, setData] = useState(null)
  const [step, setStep] = useState(0)
  const [errors, setErrors] = useState({})
  const [banner, setBanner] = useState(null)
  const [busy, setBusy] = useState(false)
  const [me, setMe] = useState({})
  const [farm, setFarm] = useState({})
  const [staff, setStaff] = useState([])
  const [notes, setNotes] = useState('')

  useEffect(() => {
    api('/api/onboarding').then((d) => {
      if (!d.ok) return setBanner(d.error)
      setData(d); setMe(d.me); setFarm(d.farm ?? {}); setStaff(d.staff); setNotes(d.farm?.aiNotes ?? '')
    })
  }, [])

  if (!data) return <main className="ob">{banner ? <p className="ob-banner" role="alert">{banner}</p> : <p>Loading…</p>}</main>

  // One login = one farm: everyone sets up their own.
  const steps = ['About you', 'Your farm', 'Your team', 'For your AI assistant']
  const name = steps[step]
  const last = step === steps.length - 1
  const bind = (obj, set, k) => ({
    value: obj[k] ?? '',
    onChange: (e) => { set({ ...obj, [k]: e.target.value }); if (errors[k]) setErrors({ ...errors, [k]: undefined }) },
  })

  async function save() {
    if (name === 'About you') return api('/api/onboarding/me', { method: 'PUT', body: me })
    if (name === 'Your farm') return api('/api/onboarding/farm', { method: 'PUT', body: farm })
    if (name === 'Your team') {
      const a = await api('/api/onboarding/farm', { method: 'PUT', body: farm })          // saves team size
      if (!a.ok) return a
      return api('/api/onboarding/staff', { method: 'PUT', body: { staff: staff.filter((p) => p.name?.trim()) } })
    }
    return api('/api/onboarding/farm/notes', { method: 'PUT', body: { aiNotes: notes } })
  }

  async function submit(e) {
    e.preventDefault()
    setBanner(null)
    const found = rules[name]({ me, farm, staff })
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      const r = await save()
      if (!r.ok) return setBanner(r.error)
      if (!last) { setStep(step + 1); window.scrollTo(0, 0); return }
      const c = await api('/api/onboarding/complete', { method: 'POST', body: {} })
      if (!c.ok) return setBanner(c.error)
      onDone()
    } finally { setBusy(false) }
  }

  const setPerson = (i, k, v) => { setStaff(staff.map((p, j) => (j === i ? { ...p, [k]: v } : p))); setErrors({ ...errors, [`staff${i}`]: undefined }) }

  return (
    <main className="ob">
      <h1>{firstTime ? 'Welcome! Let’s set up your farm' : 'Farm profile'}</h1>
      <p className="ob-sub">Step {step + 1} of {steps.length}: {name}</p>
      <ol className="ob-steps" aria-hidden="true">{steps.map((s, i) => <li key={s} className={i < step ? 'done' : i === step ? 'now' : ''} />)}</ol>

      <form noValidate onSubmit={submit}>
        <div className="ob-card">
          {banner && <p className="ob-banner" role="alert">{banner}</p>}

          {name === 'About you' && <>
            <h2>About you</h2>
            <Field label="Your name" error={errors.displayName}><input {...bind(me, setMe, 'displayName')} maxLength={80} autoComplete="name" /></Field>
            <Field label="Your job on the farm (optional)" hint="e.g. Owner and head grower"><input {...bind(me, setMe, 'jobTitle')} maxLength={80} /></Field>
            <Field label="Phone (optional)" error={errors.phone}><input {...bind(me, setMe, 'phone')} inputMode="tel" autoComplete="tel" maxLength={30} /></Field>
            <Field label="Tell us about yourself (optional)" hint="Your experience, what matters to you, how you like to work. Your AI assistant will read this.">
              <textarea rows={5} maxLength={4000} {...bind(me, setMe, 'aboutMe')} />
            </Field>
          </>}

          {name === 'Your farm' && <>
            <h2>Your farm</h2>
            <Field label="Farm name" error={errors.name}><input {...bind(farm, setFarm, 'name')} maxLength={120} /></Field>
            <Field label="Address" error={errors.addressLine1}><input {...bind(farm, setFarm, 'addressLine1')} maxLength={120} autoComplete="address-line1" /></Field>
            <Field label="Address line 2 (optional)"><input {...bind(farm, setFarm, 'addressLine2')} maxLength={120} autoComplete="address-line2" /></Field>
            <div className="ob-row2">
              <Field label="Town or city" error={errors.town}><input {...bind(farm, setFarm, 'town')} maxLength={80} autoComplete="address-level2" /></Field>
              <Field label="County (optional)"><input {...bind(farm, setFarm, 'county')} maxLength={80} autoComplete="address-level1" /></Field>
            </div>
            <Field label="Postcode (optional)"><input {...bind(farm, setFarm, 'postcode')} maxLength={12} autoComplete="postal-code" style={{ maxWidth: 160 }} /></Field>
            <div className="ob-row2">
              <Field label="Farm phone (optional)" error={errors.phone}><input {...bind(farm, setFarm, 'phone')} inputMode="tel" maxLength={30} /></Field>
              <Field label="Website (optional)" error={errors.website}><input {...bind(farm, setFarm, 'website')} inputMode="url" maxLength={200} placeholder="mysite.co.uk" /></Field>
            </div>
            <Field label="About the farm (optional)" hint="Size, setup, history, goals.">
              <textarea rows={4} maxLength={2000} {...bind(farm, setFarm, 'about')} />
            </Field>
          </>}

          {name === 'Your team' && <>
            <h2>Your team</h2>
            <Field label="How many people work on the farm, including you?" error={errors.teamSize}>
              <input {...bind(farm, setFarm, 'teamSize')} inputMode="numeric" maxLength={4} style={{ maxWidth: 120 }} />
            </Field>
            <div className="ob-field">
              <span className="ob-label">Who are they and what do they do? (optional)</span>
              <span className="ob-hint">Only add people who are happy to be listed.</span>
            </div>
            {staff.map((p, i) => (
              <div key={i}>
                <div className="ob-person">
                  <Field error={errors[`staff${i}`] && ' '}><input aria-label="Name" placeholder="Name" value={p.name ?? ''} onChange={(e) => setPerson(i, 'name', e.target.value)} maxLength={80} /></Field>
                  <Field><input aria-label="Job" placeholder="Job" value={p.job ?? ''} onChange={(e) => setPerson(i, 'job', e.target.value)} maxLength={80} /></Field>
                  <Field><select aria-label="Type" value={p.kind ?? 'employee'} onChange={(e) => setPerson(i, 'kind', e.target.value)}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                  <button type="button" className="ob-btn icon" aria-label={`Remove person ${i + 1}`} onClick={() => setStaff(staff.filter((_, j) => j !== i))}>✕</button>
                </div>
                {errors[`staff${i}`] && <span className="ob-error" role="alert">{errors[`staff${i}`]}</span>}
              </div>
            ))}
            <div><button type="button" className="ob-btn" onClick={() => setStaff([...staff, { name: '', job: '', kind: 'employee' }])}>+ Add a person</button></div>
          </>}

          {name === 'For your AI assistant' && <>
            <h2>For your AI assistant</h2>
            <Field label="Anything else it should know?" hint="Customers and routines, what’s hard, how you like things done, equipment, suppliers, goals — anything. Plain text.">
              <textarea rows={12} maxLength={8000} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
            <span className="ob-hint">{notes.length} / 8000</span>
          </>}
        </div>

        <div className="ob-actions">
          <span style={{ display: 'flex', gap: 6 }}>
            {step > 0 && <button type="button" className="ob-btn" onClick={() => { setBanner(null); setErrors({}); setStep(step - 1) }}>Back</button>}
            {!firstTime && <button type="button" className="ob-btn" onClick={onCancel}>Cancel</button>}
          </span>
          <button className="ob-btn primary" disabled={busy}>{busy ? 'Saving…' : last ? (firstTime ? 'Finish' : 'Save') : 'Save and continue'}</button>
        </div>
      </form>
    </main>
  )
}
