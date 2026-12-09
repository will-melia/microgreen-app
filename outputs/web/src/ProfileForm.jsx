import './ProfileForm.css'

export const KINDS = [['owner', 'Owner'], ['family', 'Family'], ['employee', 'Employee'], ['seasonal', 'Seasonal'], ['volunteer', 'Volunteer'], ['contractor', 'Contractor']]

// One labelled field with its own inline error. No browser-native validation bubbles anywhere:
// the forms are noValidate and every message below is ours.
export function Field({ label, hint, error, children }) {
  return (
    <div className={`ob-field${error ? ' bad' : ''}`}>
      <span className="ob-label">{label}</span>
      {children}
      {error ? <span className="ob-error" role="alert">{error}</span> : hint && <span className="ob-hint">{hint}</span>}
    </div>
  )
}

// Client-side checks per step. They mirror the server's rules; the server stays the authority.
export const rules = {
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
