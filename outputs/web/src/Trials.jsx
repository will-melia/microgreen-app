import { useState } from 'react'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { invalidate, keys, useResource, write } from './data.jsx'
import { Btn, Empty, Err, Field, Form, Head, Seg, Sheet, Stepper, Tag, Wait, ask, toast, tryTo, useSave } from './kit.jsx'
import { NONE, fmtShort, grams, isoToday, numOrNull, plural } from './lib.js'
import { Tabs } from './nav.jsx'

// Trials: change one thing, grow the trays side by side, weigh them, and the app says which won.
const AFTER = ['/api/experiments', '/api/experiment-trays']

export default function Trials() {
  const res = useResource(keys.trials)
  const list = res.data?.items ?? NONE
  const [open, setOpen] = useState(null)
  const [adding, setAdding] = useState(false)
  const t = list.find((x) => x.id === open)
  return (
    <>
      <Head title="Trials"><Tabs of="/crops" /><Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>New trial</Btn></Head>
      <Wait res={res} />
      {res.data && !list.length && <Empty art={<Icon name="beaker" size={56} />} title="No trials yet" action={<Btn icon="plus" kind="primary" onClick={() => setAdding(true)}>New trial</Btn>}>Wonder if 25 g of seed beats 20 g? Grow both, weigh both, and see which wins.</Empty>}
      <div className="grid" style={{ '--w': '280px' }}>{list.map((x) => (
        <button key={x.id} type="button" className="card trial" onClick={() => setOpen(x.id)}><CropArt id={x.crop_id} size={56} /><span><b>{x.title}</b><small>{x.variable} · from {fmtShort(x.started_on)}</small>{x.status === 'finished' ? <Tag tone="good" icon="check">Finished</Tag> : x.status === 'abandoned' ? <Tag>Stopped</Tag> : <Tag tone="blue">Running</Tag>}</span></button>
      ))}</div>
      {t && <Trial t={t} onClose={() => setOpen(null)} />}
      {adding && <NewTrial onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); setOpen(id) }} />}
    </>
  )
}

function NewTrial({ onClose, onDone }) {
  const crops = (useResource(keys.crops).data?.crops ?? NONE).filter((c) => c.growing && !c.is_mix)
  const [f, setF] = useState({ crop_id: '', variable: '', a: '', b: '', trays: 1 })
  const [run, busy, err] = useSave()
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const crop = crops.find((c) => String(c.id) === f.crop_id)
  const save = () => run(async () => {
    const r = await write('/api/experiments', { body: { title: `${crop ? `${shortName(crop.name)}: ` : ''}${f.a} or ${f.b}`.slice(0, 120), variable: f.variable || 'One thing', crop_id: crop?.id ?? null, status: 'running', started_on: isoToday() } })
    for (const v of [f.a, f.b]) await write('/api/experiment-trays', { body: { experiment_id: r.id, variant: v, trays: Number(f.trays) || 1 } })
    await invalidate(...AFTER)
    toast('Trial started'); onDone(r.id)
  })
  return (
    <Sheet title="New trial" tone="sow" onClose={onClose} foot={<Btn kind="primary" icon="check" busy={busy} disabled={!f.a.trim() || !f.b.trim() || f.a.trim() === f.b.trim()} onClick={save}>Start</Btn>}>
      <Form onSave={save}>
        <Field label="Crop"><select value={f.crop_id} onChange={set('crop_id')}><option value="">Any</option>{crops.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="What are you changing?"><input type="text" placeholder="e.g. Seed weight" value={f.variable} onChange={set('variable')} /></Field>
        <div className="two"><Field label="One way"><input type="text" placeholder="20 g" value={f.a} onChange={set('a')} /></Field><Field label="The other way"><input type="text" placeholder="25 g" value={f.b} onChange={set('b')} /></Field></div>
        <div className="field"><span>Trays of each</span><Stepper value={f.trays} min={1} label="trays" onChange={set('trays')} /></div>
        <Err msg={err} /><button type="submit" hidden />
      </Form>
    </Sheet>
  )
}

function Trial({ t, onClose }) {
  const trays = (useResource(`/api/experiment-trays?experiment_id=${t.id}`).data?.items ?? NONE)
  const results = useResource(`/api/experiments/${t.id}/results`).data?.variants ?? NONE
  const [f, setF] = useState({ title: t.title, conclusion: t.conclusion ?? '', status: t.status === 'planned' ? 'running' : t.status })
  const [extra, setExtra] = useState('')
  const [run, busy, err] = useSave()
  const best = Math.max(0, ...results.map((r) => r.yield_g_per_tray ?? 0))
  const save = () => run(async () => { await write(`/api/experiments/${t.id}`, { method: 'PATCH', body: { ...f, ended_on: f.status === 'running' ? null : t.ended_on ?? isoToday() } }, AFTER); toast('Saved'); onClose() })
  const remove = async () => { if (await ask({ title: 'Delete this trial?', text: 'Its results go too.', yes: 'Delete', danger: true }) && await tryTo(() => write(`/api/experiments/${t.id}`, { method: 'DELETE' }, AFTER), 'Deleted')) onClose() }
  const add = async () => { if (extra.trim() && await tryTo(() => write('/api/experiment-trays', { body: { experiment_id: t.id, variant: extra.trim(), trays: 1 } }, AFTER))) setExtra('') }
  return (
    <Sheet title={t.title} sub={t.variable} tone="sow" art={<CropArt id={t.crop_id} size={50} />} onClose={onClose} foot={<Btn kind="primary" icon="check" busy={busy} onClick={save}>Save</Btn>}>
      <ul className="rows panel">{trays.map((r) => {
        const v = results.find((x) => x.variant === r.variant)?.yield_g_per_tray
        return (
          <li key={r.id}><span className="grow"><b>{r.variant}</b><small>{plural(r.trays, 'tray')}{v != null ? ` · ${grams(v)} a tray` : ''}</small></span>{results.length > 1 && v != null && v === best && results.every((x) => x.yield_g_per_tray != null) && <Tag tone="good" icon="check">Best</Tag>}
            <Weight r={r} /><button type="button" className="icon-btn" onClick={() => tryTo(() => write(`/api/experiment-trays/${r.id}`, { method: 'DELETE' }, AFTER), 'Removed')}><Icon name="x" label={`Remove ${r.variant}`} /></button></li>
        )
      })}</ul>
      <form className="row" onSubmit={(e) => { e.preventDefault(); add() }}><input type="text" placeholder="Try another way" aria-label="Another way to try" value={extra} onChange={(e) => setExtra(e.target.value)} maxLength={80} /><Btn icon="plus" disabled={!extra.trim()} onClick={add}>Add</Btn></form>
      <Form onSave={save}>
        <Seg label="Status" value={f.status} onChange={(status) => setF({ ...f, status })} options={[['running', 'Running'], ['finished', 'Finished'], ['abandoned', 'Stopped']]} />
        <Field label="Name"><input type="text" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required /></Field>
        <Field label="What you learned"><textarea value={f.conclusion} onChange={(e) => setF({ ...f, conclusion: e.target.value })} /></Field>
        <Err msg={err} />
        <div><Btn kind="danger" icon="trash" onClick={remove}>Delete trial</Btn></div><button type="submit" hidden />
      </Form>
    </Sheet>
  )
}
function Weight({ r }) {
  const was = r.yield_g == null ? '' : Number(r.yield_g)
  const [v, setV] = useState(was)
  const done = () => String(v) !== String(was) && tryTo(() => write(`/api/experiment-trays/${r.id}`, { method: 'PATCH', body: { yield_g: numOrNull(v) } }, AFTER), 'Saved')
  return <form onSubmit={(e) => { e.preventDefault(); done() }}><span className="with-suffix" style={{ width: 110 }}><input type="number" inputMode="decimal" min="0" step="any" placeholder="Weight" aria-label={`Total weight of ${r.variant}`} value={v} onChange={(e) => setV(e.target.value)} onBlur={done} /><i>g</i></span></form>
}
