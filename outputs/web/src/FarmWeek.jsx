import { useState } from 'react'
import { keys, useResource, write } from './data.jsx'
import { Card, Err, PageHead, Status, WEEKDAYS, useAction } from './ui.jsx'

// Farm settings: the working days the forecast uses, the week-1 anchor for alternate-week customers, tray size and selling unit.
const DAYS = ['planting_days', 'harvest_days', 'delivery_days']
const DAY_LABEL = { planting_days: 'Sowing days', harvest_days: 'Harvest days', delivery_days: 'Delivery days' }

export default function FarmWeek() {
  const res = useResource(keys.settings)
  const [draft, setDraft] = useState(null)
  const [saved, setSaved] = useState(false)
  const [run, busy, err] = useAction()
  const s = draft ?? res.data?.settings
  if (!s) return <div className="dash"><PageHead title="Farm week" /><Status res={res} /></div>
  const set = (k, v) => { setDraft({ ...s, [k]: v }); setSaved(false) }
  const toggle = (k, d) => set(k, s[k].includes(d) ? s[k].filter((x) => x !== d) : [...s[k], d].sort())
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const { currency, timezone, rota_week1_start, tray_name, tray_length_cm, tray_width_cm, default_unit } = s
      await write('/api/settings', { method: 'PUT', body: { currency, timezone, rota_week1_start, tray_name, tray_length_cm, tray_width_cm, default_unit, planting_days: s.planting_days, harvest_days: s.harvest_days, delivery_days: s.delivery_days } }, ['/api/settings', '/api/forecast', '/api/orders'])
      setDraft(null); setSaved(true)
    })
  }
  return (
    <div className="dash">
      <PageHead title="Farm week" sub="How your week works. The planting forecast and standing orders use these." />
      <Card id="set-h" title="Farm week">
        <form className="mform" onSubmit={save}>
          {DAYS.map((k) => (
            <fieldset key={k} className="days wide-all"><legend>{DAY_LABEL[k]}</legend>
              {WEEKDAYS.map(([d, l]) => <label key={d} className="inline"><input type="checkbox" checked={s[k].includes(d)} onChange={() => toggle(k, d)} />{l}</label>)}
            </fieldset>
          ))}
          <label>A date in “week 1”<input type="date" value={s.rota_week1_start ?? ''} onChange={(e) => set('rota_week1_start', e.target.value)} />
            <small className="muted">Needed only for customers on alternate weeks.</small></label>
          <label>Selling unit<input maxLength={20} required value={s.default_unit} onChange={(e) => set('default_unit', e.target.value)} /></label>
          <label>Tray name<input maxLength={60} value={s.tray_name ?? ''} onChange={(e) => set('tray_name', e.target.value)} /></label>
          <label>Tray length (cm)<input type="number" min="0" step="any" value={s.tray_length_cm ?? ''} onChange={(e) => set('tray_length_cm', e.target.value)} /></label>
          <label>Tray width (cm)<input type="number" min="0" step="any" value={s.tray_width_cm ?? ''} onChange={(e) => set('tray_width_cm', e.target.value)} /></label>
          <label>Currency<input maxLength={3} required value={s.currency} onChange={(e) => set('currency', e.target.value.toUpperCase())} /></label>
          <label>Timezone<input required value={s.timezone} onChange={(e) => set('timezone', e.target.value)} /></label>
          <div className="mform-act"><button type="submit" className="primary" disabled={busy || !draft}>Save settings</button>{saved && <span className="muted"> Saved.</span>}</div>
        </form>
        <Err msg={err} />
      </Card>
    </div>
  )
}
