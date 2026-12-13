import { useState } from 'react'
import { Link } from 'react-router-dom'
import Icon from './art/icons.jsx'
import { BagArt, CropArt, shortName, useCropMap } from './art/art.jsx'
import { CHANGES, invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Empty, Err, Field, Form, Head, More, Sheet, Tag, Wait, ask, toast, tryTo, useSave } from './kit.jsx'
import { NONE, day10, fmtShort, grams, groupBy, money, moneySign, num, numOrNull, plural, sum } from './lib.js'
import { Tabs, useAdd } from './nav.jsx'
import { saveOnce } from './once.js'

const STATE = { TRACKING: ['Open', 'good'], 'WAITING TO START': ['Not opened', 'blue'], FINISHED: ['Empty', ''], IGNORED: ['Not counted', ''] }
const leftOf = (b) => (b.status === 'WAITING TO START' ? b.bought_g : b.left_g)

// Seed on the shelf, one card per crop. Sowing uses up the open bag and opens the next one by itself.
export default function Seed() {
  const res = useResource(keys.seed)
  const bags = res.data?.batches ?? NONE
  const cropOf = useCropMap()
  const [open, setOpen] = useState(null)
  const add = useAdd()
  const stock = [...groupBy(bags, (b) => b.crop_id ?? b.crop_name).values()].map((all) => {
    const live = all.filter((b) => b.status === 'TRACKING' || b.status === 'WAITING TO START')
    const left = sum(live, (b) => leftOf(b) ?? 0), full = sum(live, (b) => b.bought_g ?? 0)
    const rate = all.map((b) => (b.trays_left > 0 && b.left_g > 0 ? b.left_g / b.trays_left : null)).find(Boolean)
    const trays = live.some((b) => b.trays_left != null) ? sum(live, (b) => b.trays_left ?? (rate ? Math.floor((leftOf(b) ?? 0) / rate) : 0)) : null
    return { id: all[0].crop_id, name: all[0].crop_name, all, live, left, level: full ? Math.min(1, left / full) : 0, trays, known: live.some((b) => leftOf(b) != null) }
  }).sort((a, b) => (b.live.length > 0) - (a.live.length > 0) || a.left - b.left)
  const inStock = stock.filter((s) => s.live.length), out = stock.filter((s) => !s.live.length)
  const uncounted = bags.filter((b) => b.purchase_id == null && b.bought_g != null && b.cost != null && b.purchased_on)
  const count = async () => { if (await tryTo(() => write('/api/seed-batches/record-purchases', {}, CHANGES.costs), `${plural(uncounted.length, 'bag')} now in your costs`)) invalidate(...CHANGES.trays) }
  const s = stock.find((x) => (x.id ?? x.name) === open)
  const card = (x) => (
    <button key={x.id ?? x.name} type="button" className={`card bagcard${x.live.length ? '' : ' off'}`} onClick={() => setOpen(x.id ?? x.name)}>
      <BagArt crop={cropOf(x.id)} level={x.known ? x.level : x.live.length ? null : 0} size={74} />
      <span><b>{shortName(x.name)}</b><span className="big mono">{x.live.length ? (x.known ? grams(x.left) : '?') : 'None'}</span><small>{x.live.length ? [x.trays != null && `${plural(x.trays, 'tray')}`, x.live.length > 1 && `${x.live.length} bags`].filter(Boolean).join(' · ') : 'Out of seed'}</small></span>
    </button>
  )
  return (
    <>
      <Head title="Seed"><Tabs of="/trays" /><Link className="btn" to="/trays/seed/record"><Icon name="print" /><span>Inspection record</span></Link><Btn icon="plus" kind="primary" onClick={() => add('buy', { kind: 'seed' })}>Bought seed</Btn></Head>
      <Wait res={res} />
      {uncounted.length > 0 && <p className="say warn mb">{plural(uncounted.length, 'bag')} worth {money(sum(uncounted, (b) => b.cost))} {uncounted.length === 1 ? 'is' : 'are'} missing from your costs.<button type="button" onClick={count}>Count {uncounted.length === 1 ? 'it' : 'them'}</button></p>}
      {res.data && !bags.length && <Empty art={<BagArt level={0.8} size={110} />} title="No seed yet" action={<Btn kind="primary" icon="plus" onClick={() => add('buy', { kind: 'seed' })}>Bought seed</Btn>}>Add each bag you buy. The app takes what you sow out of it and says when it is running low.</Empty>}
      <div className="grid" style={{ '--w': '230px' }}>{inStock.map(card)}</div>
      {out.length > 0 && <More label={`Out of seed (${out.length})`}><div className="grid" style={{ '--w': '230px' }}>{out.map(card)}</div></More>}
      {s && (
        <Sheet tone="harvest" title={`${shortName(s.name)} seed`} art={<CropArt crop={cropOf(s.id)} size={44} />} sub={s.live.length ? `${grams(s.left)} left` : 'Out of seed'} onClose={() => setOpen(null)}
          foot={<Btn kind="tone" icon="plus" onClick={() => { setOpen(null); add('buy', { kind: 'seed', crop_id: s.id }) }}>Bought more</Btn>}>
          {[...s.live, ...s.all.filter((b) => !s.live.includes(b))].map((b) => <Bag key={b.id} b={b} />)}
        </Sheet>
      )}
    </>
  )
}

function Bag({ b }) {
  const [edit, setEdit] = useState(false)
  const [weigh, setWeigh] = useState(false)
  const [word, tone] = STATE[b.status]
  const left = leftOf(b)
  return (
    <div className="panel">
      <div className="row">
        <span className="grow"><b>{b.status === 'WAITING TO START' || b.status === 'FINISHED' || left == null ? (b.bought_g ? grams(b.bought_g) : 'Size not known') : b.bought_g ? `${grams(left)} of ${grams(b.bought_g)}` : `${grams(left)} left`}</b>
          <small className="muted" style={{ display: 'block' }}>{[`batch ${b.batch_ref}`, b.purchased_on && `bought ${fmtShort(b.purchased_on)}`, b.supplier, b.cost != null && money(b.cost), b.trays_sown > 0 && `${plural(b.trays_sown, 'tray')} sown`].filter(Boolean).join(' · ')}</small></span>
        <Tag tone={tone}>{word}</Tag>
        <Btn className="small" icon="edit" onClick={() => setEdit(!edit)} aria-expanded={edit}>Change</Btn>
      </div>
      {b.status === 'TRACKING' && !weigh && <div className="hand-row"><Btn className="small" icon="scales" onClick={() => setWeigh(true)}>Weighed what is left</Btn>{b.weighed_on && <small className="muted">Counting from {fmtShort(b.weighed_on)}</small>}</div>}
      {b.status === 'FINISHED' && b.tracking === 'tracking' && !weigh && <div><button type="button" className="textlink" onClick={() => setWeigh(true)}>Still some in it? Weigh it</button></div>}
      {weigh && <Weigh b={b} onDone={() => setWeigh(false)} />}
      {b.weighings.length > 0 && <Weighings b={b} />}
      {edit && <BagForm b={b} onDone={() => setEdit(false)} />}
    </div>
  )
}

/** What the scales say. Shows the estimate it replaces and what the bag will say after. */
function Weigh({ b, onDone }) {
  const [g, setG] = useState('')
  const [reason, setReason] = useState('')
  const [run, busy, err] = useSave()
  const typed = g !== '' && Number(g) >= 0
  const diff = typed && b.left_g != null ? Number(g) - b.left_g : null
  const save = () => run(async () => {
    if (!typed) throw new Error('Type what the scales say. Zero is fine.')
    const r = await saveOnce(`/api/seed-batches/${b.id}/weigh`, { grams: Number(g), reason: reason || null })
    await invalidate(...CHANGES.trays)
    toast(`${grams(Number(g))} left in the bag`, { undo: async () => { await write(`/api/seed-batches/${b.id}/weighings/${r.weighing_id}`, { method: 'DELETE' }); invalidate(...CHANGES.trays) } })
    onDone()
  })
  return (
    <div style={{ marginTop: 14 }}><Form onSave={save}>
      <div className="two">
        <Field label="Weighed what is left" suffix="g"><input type="number" inputMode="decimal" step="any" min="0" value={g} onChange={(e) => setG(e.target.value)} autoFocus /></Field>
        <Field label="Why (if you like)"><input type="text" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. spilled some" /></Field>
      </div>
      <p style={{ margin: 0 }}>The app thinks <b>{b.left_g == null ? 'it does not know' : grams(b.left_g)}</b>. {typed ? <>It will say <b>{grams(Number(g))}</b>{diff ? ` (${grams(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'})` : ''}{Number(g) === 0 ? ', and the bag is empty' : ''}. Later sowings count down from there.</> : null}</p>
      <Err msg={err} />
      <div className="row"><Btn kind="primary" icon="check" busy={busy} disabled={!typed} onClick={save}>Save weight</Btn><Btn onClick={onDone}>Cancel</Btn></div>
      <button type="submit" hidden />
    </Form></div>
  )
}

const Weighings = ({ b }) => (
  <More label={`Weighed ${b.weighings.length === 1 ? 'once' : `${b.weighings.length} times`}`}>
    <ul className="rows">{b.weighings.map((w, i) => (
      <li key={w.id}><span className="grow">{fmtShort(w.on)}: {grams(w.left_g)} left<small>{[w.previous_g != null && `the app had ${grams(w.previous_g)}`, w.reason].filter(Boolean).join(' · ')}</small></span>
        {i === 0 && <button type="button" className="textlink" onClick={async () => { if (await tryTo(() => write(`/api/seed-batches/${b.id}/weighings/${w.id}`, { method: 'DELETE' }), 'Taken back')) invalidate(...CHANGES.trays) }}>Take back</button>}</li>
    ))}</ul>
  </More>
)

function BagForm({ b, onDone }) {
  const [f, setF] = useState({ bought_g: b.bought_g ?? '', cost: b.cost ?? '', supplier: b.supplier ?? '', purchased_on: day10(b.purchased_on), batch_ref: b.batch_ref, variety: b.variety ?? '', product_url: b.product_url ?? '', seed_g_per_tray: b.seed_g_per_tray ?? '', used_before_g: b.used_before_g || '', tracking: b.tracking, notes: b.notes ?? '' })
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const [run, busy, err] = useSave()
  const save = () => run(async () => {
    const body = { ...f, bought_g: numOrNull(f.bought_g), cost: numOrNull(f.cost), seed_g_per_tray: numOrNull(f.seed_g_per_tray), used_before_g: numOrNull(f.used_before_g), purchased_on: f.purchased_on || null }
    const buy = b.purchase_id == null && body.bought_g && body.cost != null
    await write(`/api/seed-batches/${b.id}`, { method: 'PATCH', body: { ...body, ...(buy ? { record_purchase: true } : {}) } }, CHANGES.costs)
    invalidate(...CHANGES.trays); toast('Saved'); onDone()
  })
  const remove = async () => {
    if (!(await ask({ title: 'Delete this bag?', text: b.trays_sown ? `${plural(b.trays_sown, 'tray')} sown from it stay in your history, but lose this batch number from your seed record. A used-up bag is best kept.` : 'It also comes out of your costs.', yes: 'Delete', danger: true }))) return
    if (await tryTo(() => write(`/api/seed-batches/${b.id}${b.trays_sown ? '' : '?purchase=true'}`, { method: 'DELETE' }, CHANGES.costs), 'Deleted')) invalidate(...CHANGES.trays)
  }
  return (
    <div style={{ marginTop: 14 }}><Form onSave={save}>
      <Field label="Batch number" hint="The number on the seed bag, for environmental health"><input type="text" maxLength={100} value={f.batch_ref} onChange={set('batch_ref')} required /></Field>
      <div className="two"><Field label="Bag size" suffix="g"><input type="number" step="any" min="0" value={f.bought_g} onChange={set('bought_g')} /></Field><Field label={`Paid (${moneySign()})`}><input type="number" step="any" min="0" value={f.cost} onChange={set('cost')} /></Field></div>
      <div className="two"><Field label="From"><input type="text" value={f.supplier} onChange={set('supplier')} /></Field><Field label="Bought on"><input type="date" value={f.purchased_on} onChange={set('purchased_on')} /></Field></div>
      <Field label="This bag is"><select value={f.tracking} onChange={set('tracking')}><option value="waiting">Not opened yet</option><option value="tracking">Open, count it down as I sow</option><option value="ignored">Not counted</option></select></Field>
      <More label="Variety, link, notes">
        <Field label="Variety"><input type="text" value={f.variety} onChange={set('variety')} /></Field>
        <div className="two"><Field label="Seed per tray from this bag" suffix="g" hint={f.seed_g_per_tray === '' ? 'Uses the crop’s usual amount' : null}><input type="number" step="any" min="0" value={f.seed_g_per_tray} onChange={set('seed_g_per_tray')} /></Field><Field label="Already used before" suffix="g"><input type="number" step="any" min="0" value={f.used_before_g} onChange={set('used_before_g')} /></Field></div>
        <Field label="Where to buy it again"><input type="url" placeholder="https://" value={f.product_url} onChange={set('product_url')} /></Field>
        {b.product_url && <a href={b.product_url} target="_blank" rel="noreferrer">Open the shop page</a>}
        <Field label="Notes"><textarea value={f.notes} onChange={set('notes')} /></Field>
      </More>
      <Err msg={err} />
      <div className="row"><Btn kind="primary" icon="check" busy={busy} onClick={save}>Save</Btn><Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn>{b.cost_per_g != null && <small className="muted">{money(b.cost_per_g * 1000)} a kilo{b.trays_left ? `, ${num(b.trays_left)} trays left` : ''}</small>}</div>
      <button type="submit" hidden />
    </Form></div>
  )
}
