import { grams, plural, sum } from './lib.js'

// What went on the scales: a box for every tray, because no two weigh the same. Or one box, if they were weighed together.

/** A weight being typed in: { each: a box per tray, together: one box instead, total: what is in it, n: how many trays it is for (null = all) }. */
export const NO_WEIGHT = { each: [], together: false, total: '', n: null }
/** The same, for a harvest already logged. */
export const weightOf = (h) => {
  if (h.yield_g == null) return NO_WEIGHT
  if (h.tray_weights) return { ...NO_WEIGHT, each: h.tray_weights.map(String) }
  const g = String(Number(h.yield_g))
  return h.trays === 1 ? { ...NO_WEIGHT, each: [g] } : { ...NO_WEIGHT, together: true, total: g, n: h.weighed_trays < h.trays ? h.weighed_trays : null }
}
const NOTHING = { grams: null, weighed: null, each: null }
/** The total, how many trays it is for, and each tray's own weight if they were weighed one by one. Empty boxes = not weighed. */
export function readWeight(w, trays) {
  if (w.together && trays > 1) return w.total === '' ? NOTHING : { grams: Number(w.total), weighed: Math.min(w.n ?? trays, trays), each: null }
  const each = w.each.slice(0, trays).filter((x) => x != null && x !== '').map(Number)
  return each.length ? { grams: Math.round(sum(each, (x) => x) * 1000) / 1000, weighed: each.length, each } : NOTHING
}

export function Weight({ value: w, onChange, trays }) {
  const together = w.together && trays > 1, { grams: g, weighed } = readWeight(w, trays)
  const box = (key, label, hint, v, set) => (
    <span className="with-suffix" key={key}><input type="number" inputMode="decimal" min="0" step="any" placeholder={hint} aria-label={`${label}, in grams`} value={v} onChange={(e) => set(e.target.value)} /><i>g</i></span>
  )
  const title = trays === 1 ? 'What did it weigh?' : together ? `What did ${w.n && w.n < trays ? `${w.n} of the ${trays}` : `all ${trays}`} trays weigh together?` : 'What did each tray weigh?'
  return (
    <div className="group">
      <h3>{title}</h3>
      <div className="tray-weights">
        {together ? box('total', `Weight of ${plural(w.n ?? trays, 'tray')} together`, 'Total', w.total, (total) => onChange({ ...w, total }))
          : Array.from({ length: trays }, (_, i) => box(i, `Weight of tray ${i + 1}`, trays > 1 ? `Tray ${i + 1}` : 'Weight', w.each[i] ?? '', (v) => onChange({ ...w, each: Array.from({ length: trays }, (_, k) => (k === i ? v : w.each[k] ?? '')) })))}
      </div>
      <p className="muted">{g == null ? 'Leave empty if not weighed.' : weighed > 1 || trays > 1 ? `${grams(g)} from ${plural(weighed, 'tray')}${weighed > 1 ? `, ${grams(g / weighed)} a tray` : ''}` : ''}</p>
      {trays > 1 && <button type="button" className="textlink" onClick={() => onChange({ ...w, together: !together, n: null })}>{together ? 'Weigh each tray instead' : 'I weighed them together'}</button>}
    </div>
  )
}
