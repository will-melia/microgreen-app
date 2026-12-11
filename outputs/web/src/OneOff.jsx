import Icon from './art/icons.jsx'
import { CropArt, ProductArt, shortName } from './art/art.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Field, More, Stepper } from './kit.jsx'
import { NONE, moneySign, sum } from './lib.js'
import { Pick } from './Products.jsx'

// Something sold just this once: typed straight into the order, never added to Products. value = [{ key, name, price, qty, crops: { [crop id]: grams } }]

const untouched = (x) => !x.name.trim() && x.price === '' && !Object.keys(x.crops).length
/** The ones filled in (an untouched blank one is ignored). */
export const started = (list) => list.filter((x) => !untouched(x))
/** What is still to fill in, in words, or null when they can be saved. */
export const oneOffGap = (list) => {
  const x = started(list).find((y) => !y.name.trim() || y.price === '' || !(Number(y.qty) > 0))
  if (!x) return null
  return !x.name.trim() ? 'Give the one-off product a name.' : x.price === '' ? `Type a price for ${x.name.trim()}.` : `Say how many ${x.name.trim()}.`
}
export const oneOffTotal = (list) => sum(started(list), (x) => (Number(x.qty) || 0) * (Number(x.price) || 0))
/** As order lines, ready to send. */
export const oneOffLines = (list) => started(list).map((x) => ({
  qty_ordered: Number(x.qty), unit_price: Number(x.price),
  one_off: { name: x.name.trim(), crops: Object.entries(x.crops).filter(([, g]) => Number(g) > 0).map(([id, g]) => ({ crop_id: Number(id), grams: Number(g) })) },
}))

export default function OneOffs({ value, onChange }) {
  const crops = useResource(keys.crops).data?.crops ?? NONE
  const growing = crops.filter((c) => c.growing).sort((a, b) => a.name.localeCompare(b.name))
  const set = (key, patch) => onChange(value.map((x) => (x.key === key ? { ...x, ...patch } : x)))
  const add = () => onChange([...value, { key: Math.max(0, ...value.map((x) => x.key)) + 1, name: '', price: '', qty: 1, crops: {} }])
  return (
    <div className="group">
      {value.map((x) => (
        <section key={x.key} className="oneoff" aria-label={x.name.trim() || 'One-off product'}>
          <div className="oneoff-top">
            <ProductArt crops={Object.keys(x.crops).map((id) => ({ crop_id: Number(id) }))} size={48} />
            <Field label="One-off product"><input type="text" maxLength={120} placeholder="e.g. Wedding tray" value={x.name} onChange={(e) => set(x.key, { name: e.target.value })} autoFocus={!x.name} /></Field>
            <Field label={`Price each (${moneySign()})`}><input type="number" inputMode="decimal" step="any" min="0" value={x.price} onChange={(e) => set(x.key, { price: e.target.value })} /></Field>
            <Stepper small min={1} value={x.qty} label={`How many ${x.name.trim() || 'of the one-off product'}`} onChange={(qty) => set(x.key, { qty })} />
            <button type="button" className="icon-btn" onClick={() => onChange(value.filter((y) => y.key !== x.key))}><Icon name="trash" label={`Remove ${x.name.trim() || 'one-off product'}`} /></button>
          </div>
          <More label="What is in one (so it counts in what to sow and cut)">
            {growing.length ? <Pick items={growing.map((c) => ({ id: c.id, name: shortName(c.name), full: c.name, art: <CropArt crop={c} size={46} /> }))} value={x.crops} onChange={(v) => set(x.key, { crops: v })} suffix="g" start={50} />
              : <p className="muted">Pick the crops you grow first, under Crops.</p>}
          </More>
        </section>
      ))}
      <div><Btn icon="plus" onClick={add}>{value.length ? 'Another one-off product' : 'One-off product'}</Btn></div>
    </div>
  )
}
