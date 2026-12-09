import { useEffect, useState } from 'react'
import { api } from './auth.jsx'
import { invalidate } from './data.jsx'
import { Field, KINDS, rules } from './ProfileForm.jsx'
import './FarmProfile.css'

const kindLabel = (k) => KINDS.find(([v]) => v === k)?.[1] ?? k

function Pen() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  )
}

/** A read-only row: label + value, or a muted "Not set". */
function Row({ label, children, text }) {
  const empty = (children == null || children === '') && !text   // `text` = free text that keeps its line breaks
  return (
    <div className="fp-row">
      <dt>{label}</dt>
      <dd className={empty ? 'fp-empty' : text ? 'fp-text' : undefined}>{empty ? 'Not set' : text || children}</dd>
    </div>
  )
}

/** A card with a pen button. While editing it shows `form` with Save / Cancel instead of the read-only `view`. */
function Section({ title, editing, canEdit, onEdit, onCancel, onSave, busy, banner, view, form }) {
  return (
    <section className="fp-card" aria-label={title}>
      <header className="fp-head">
        <h2>{title}</h2>
        {!editing && (
          <button type="button" className="plain fp-pen" aria-label={`Edit ${title.toLowerCase()}`} title="Edit" disabled={!canEdit} onClick={onEdit}><Pen /></button>
        )}
      </header>
      {editing ? (
        <form noValidate className="fp-form" onSubmit={(e) => { e.preventDefault(); onSave() }}>
          {banner && <p className="ob-banner" role="alert">{banner}</p>}
          {form}
          <div className="fp-actions">
            <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
            <button className="ob-btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      ) : view}
    </section>
  )
}

export default function FarmProfile({ onSaved }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [editing, setEditing] = useState(null)   // 'me' | 'farm' | 'team' | 'notes' | null
  // The form JSX is built on every render (shown only while editing), so the draft needs safe empty values up front.
  const [draft, setDraft] = useState({ me: {}, farm: {}, staff: [], notes: '' })
  const [errors, setErrors] = useState({})
  const [banner, setBanner] = useState(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    const d = await api('/api/onboarding')
    if (!d.ok) return setError(d.error)
    setData(d)
  }
  useEffect(() => { load() }, [])
  // First visit with no farm yet: open the farm card straight away.
  useEffect(() => {
    if (data && !data.farm) { setDraft({ me: { ...data.me }, farm: {}, staff: data.staff.map((p) => ({ ...p })), notes: '' }); setEditing('farm') }
  }, [data])

  if (!data) return <section className="fp">{error ? <p className="ob-banner" role="alert">{error}</p> : <p>Loading…</p>}</section>
  const { me, staff } = data
  const farm = data.farm ?? {}
  const hasFarm = !!data.farm   // a brand-new account has no farm record until the Your farm card is saved once

  function edit(section) {
    setBanner(null); setErrors({})
    setDraft({ me: { ...me }, farm: { ...farm }, staff: staff.map((p) => ({ ...p })), notes: farm.aiNotes ?? '' })
    setEditing(section)
  }
  const cancel = () => { setEditing(null); setBanner(null); setErrors({}) }
  const set = (key) => (k, v) => { setDraft((d) => ({ ...d, [key]: { ...d[key], [k]: v } })); setErrors((e) => ({ ...e, [k]: undefined })) }
  const bind = (key, k) => ({ value: draft[key]?.[k] ?? '', onChange: (e) => set(key)(k, e.target.value) })

  async function save() {
    setBanner(null)
    const rule = { me: 'About you', farm: 'Your farm', team: 'Your team' }[editing]
    const found = rule ? rules[rule]({ me: draft.me, farm: draft.farm, staff: draft.staff }) : {}
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      let r
      if (editing === 'me') r = await api('/api/onboarding/me', { method: 'PUT', body: draft.me })
      else if (editing === 'farm') r = await api('/api/onboarding/farm', { method: 'PUT', body: draft.farm })
      else if (editing === 'team') {
        r = await api('/api/onboarding/farm', { method: 'PUT', body: draft.farm })
        if (r.ok) r = await api('/api/onboarding/staff', { method: 'PUT', body: { staff: draft.staff.filter((p) => p.name?.trim()) } })
      } else r = await api('/api/onboarding/farm/notes', { method: 'PUT', body: { aiNotes: draft.notes } })
      if (!r.ok) return setBanner(r.error)
      await load()
      invalidate('/api/onboarding')   // so the farm name in the top bar updates too
      setEditing(null)
      onSaved?.()
    } finally { setBusy(false) }
  }

  const setPerson = (i, k, v) => { setDraft((d) => ({ ...d, staff: d.staff.map((p, j) => (j === i ? { ...p, [k]: v } : p)) })); setErrors((e) => ({ ...e, [`staff${i}`]: undefined })) }
  const common = (id) => ({ editing: editing === id, canEdit: !editing && (hasFarm || id === 'me' || id === 'farm'), onEdit: () => edit(id), onCancel: cancel, onSave: save, busy, banner })

  const address = [farm.addressLine1, farm.addressLine2, [farm.town, farm.county].filter(Boolean).join(', '), farm.postcode].filter(Boolean)

  return (
    <section className="fp">
      <h1>Farm profile</h1>
      <p className="fp-sub">Everything your AI assistant knows about you and the farm. Use the pen to change any section.</p>

      <Section title="About you" {...common('me')}
        view={<dl className="fp-list">
          <Row label="Name">{me.displayName}</Row>
          <Row label="Job on the farm">{me.jobTitle}</Row>
          <Row label="Phone">{me.phone}</Row>
          <Row label="About you" text={me.aboutMe} />
        </dl>}
        form={<>
          <Field label="Your name" error={errors.displayName}><input {...bind('me', 'displayName')} maxLength={80} autoComplete="name" /></Field>
          <Field label="Your job on the farm (optional)" hint="e.g. Owner and head grower"><input {...bind('me', 'jobTitle')} maxLength={80} /></Field>
          <Field label="Phone (optional)" error={errors.phone}><input {...bind('me', 'phone')} inputMode="tel" autoComplete="tel" maxLength={30} /></Field>
          <Field label="About you (optional)" hint="Your experience, what matters to you, how you like to work."><textarea rows={5} maxLength={4000} {...bind('me', 'aboutMe')} /></Field>
        </>} />

      <Section title="Your farm" {...common('farm')}
        view={<dl className="fp-list">
          <Row label="Farm name">{farm.name}</Row>
          <Row label="Address">{address.length ? address.map((l, i) => <span key={i} className="fp-line">{l}</span>) : null}</Row>
          <Row label="Farm phone">{farm.phone}</Row>
          <Row label="Website">{farm.website}</Row>
          <Row label="About the farm" text={farm.about} />
        </dl>}
        form={<>
          <Field label="Farm name" error={errors.name}><input {...bind('farm', 'name')} maxLength={120} /></Field>
          <Field label="Address" error={errors.addressLine1}><input {...bind('farm', 'addressLine1')} maxLength={120} autoComplete="address-line1" /></Field>
          <Field label="Address line 2 (optional)"><input {...bind('farm', 'addressLine2')} maxLength={120} autoComplete="address-line2" /></Field>
          <div className="ob-row2">
            <Field label="Town or city" error={errors.town}><input {...bind('farm', 'town')} maxLength={80} /></Field>
            <Field label="County (optional)"><input {...bind('farm', 'county')} maxLength={80} /></Field>
          </div>
          <Field label="Postcode (optional)"><input {...bind('farm', 'postcode')} maxLength={12} style={{ maxWidth: 160 }} /></Field>
          <div className="ob-row2">
            <Field label="Farm phone (optional)" error={errors.phone}><input {...bind('farm', 'phone')} inputMode="tel" maxLength={30} /></Field>
            <Field label="Website (optional)" error={errors.website}><input {...bind('farm', 'website')} inputMode="url" maxLength={200} placeholder="mysite.co.uk" /></Field>
          </div>
          <Field label="About the farm (optional)" hint="Size, setup, history, goals."><textarea rows={4} maxLength={2000} {...bind('farm', 'about')} /></Field>
        </>} />

      <Section title="Your team" {...common('team')}
        view={<dl className="fp-list">
          <Row label="Team size">{farm.teamSize}</Row>
          <Row label="People">
            {staff.length ? <ul className="fp-people">{staff.map((p, i) => <li key={i}><strong>{p.name}</strong>{p.job ? ` · ${p.job}` : ''} <span className="fp-kind">{kindLabel(p.kind)}</span></li>)}</ul> : null}
          </Row>
        </dl>}
        form={<>
          <Field label="How many people work on the farm, including you?" error={errors.teamSize}>
            <input {...bind('farm', 'teamSize')} inputMode="numeric" maxLength={4} style={{ maxWidth: 120 }} />
          </Field>
          <div className="ob-field"><span className="ob-label">Who are they and what do they do?</span><span className="ob-hint">Only add people who are happy to be listed.</span></div>
          {draft.staff.map((p, i) => (
            <div key={i}>
              <div className="ob-person">
                <Field><input aria-label="Name" placeholder="Name" value={p.name ?? ''} onChange={(e) => setPerson(i, 'name', e.target.value)} maxLength={80} /></Field>
                <Field><input aria-label="Job" placeholder="Job" value={p.job ?? ''} onChange={(e) => setPerson(i, 'job', e.target.value)} maxLength={80} /></Field>
                <Field><select aria-label="Type" value={p.kind ?? 'employee'} onChange={(e) => setPerson(i, 'kind', e.target.value)}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                <button type="button" className="ob-btn icon" aria-label={`Remove person ${i + 1}`} onClick={() => setDraft((d) => ({ ...d, staff: d.staff.filter((_, j) => j !== i) }))}>✕</button>
              </div>
              {errors[`staff${i}`] && <span className="ob-error" role="alert">{errors[`staff${i}`]}</span>}
            </div>
          ))}
          <div><button type="button" className="ob-btn" onClick={() => setDraft((d) => ({ ...d, staff: [...d.staff, { name: '', job: '', kind: 'employee' }] }))}>+ Add a person</button></div>
        </>} />

      <Section title="For your AI assistant" {...common('notes')}
        view={<dl className="fp-list"><Row label="Notes" text={farm.aiNotes} /></dl>}
        form={<>
          <Field label="Anything else it should know?" hint="Customers and routines, what’s hard, how you like things done, equipment, suppliers, goals. Plain text.">
            <textarea rows={12} maxLength={8000} value={draft.notes} onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))} />
          </Field>
          <span className="ob-hint">{draft.notes.length} / 8000</span>
        </>} />
    </section>
  )
}
