import { useEffect } from 'react'
import { dropSow, resetSow, setSowTrays, sow, wayName } from './actions.jsx'
import Icon from './art/icons.jsx'
import { CropArt, shortName } from './art/art.jsx'
import { keys, useResource } from './data.jsx'
import { Btn, Field, Stepper, Switch, Tick, tryTo } from './kit.jsx'
import { NONE, fmt, grams, num, plural } from './lib.js'

const BLANK = { trays: null, seed: '', medium: '', note: '' }

/** What this row's "do some differently" boxes add up to: only the ways with something filled in, never more trays than there are. */
export function sowing(row, st = {}) {
  const trays = Number(st.n) >= 1 ? Number(st.n) : row.trays
  let free = trays
  const ways = (st.ways ?? NONE).map((w) => {
    const n = Math.min(free, w.trays ?? free)
    if (!wayName(w) || n < 1) return null
    free -= n
    return { ...w, trays: n }
  }).filter(Boolean)
  return { ...row, trays, ways, trial: st.trial !== false }
}

/** Sow a row of the plan the way it is set up on screen. */
export const sowRows = (list) => tryTo(async () => {
  for (const [row, st] of list) if (st?.n >= 1 && st.n !== row.trays) await setSowTrays(row, Number(st.n))
  return sow(list.map(([row, st]) => sowing(row, st)))
})

/**
 * One crop to sow: change the number, tick it. "Change seed, compost, note" opens boxes for doing some (or all) of the trays differently.
 * `st` is what has been typed for this row; it is kept by the page, so "All sown" uses it too.
 */
export default function SowRow({ r, now, st = {}, onChange }) {
  const name = shortName(r.crop_name)
  const set = (patch) => onChange((was) => ({ ...was, ...patch }))
  const n = st.n ?? r.trays
  const plan = sowing(r, st)
  // a changed number is saved a moment after the last tap
  useEffect(() => {
    if (!(st.n >= 1) || Number(st.n) === r.trays) return
    const t = setTimeout(async () => {
      if (await tryTo(() => setSowTrays(r, Number(st.n)))) onChange((was) => (was.n === st.n ? { ...was, n: undefined } : was))
    }, 700)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new number is saved
  }, [st.n, r.trays])
  const small = [r.seed_each && `${grams(r.seed_each * (Number(n) || 0))} seed`, r.soak > 0 && r.soak < 6 && `soak ${num(r.soak)} h`, r.late && 'a bit late'].filter(Boolean).join(' · ') || `for ${fmt(r.deliveries[0].date, { weekday: 'short' })}`
  return (
    <li className="sowrow">
      <CropArt id={r.crop_id} />
      <span className="grow"><b>{name}</b><small>{small}</small></span>
      <Stepper small value={n} min={1} max={10000} label={`trays of ${name} to sow`} onChange={(v) => set({ n: v })} />
      {now && <Tick tone="sow" label={`${name}: ${plural(plan.trays, 'tray')} sown`} onDo={async () => { const ok = await sowRows([[r, st]]); if (ok) onChange(() => ({})); return ok }} />}
      <div className="sow-links">
        {now && <button type="button" aria-expanded={!!st.open} onClick={() => set({ open: !st.open, ways: st.ways ?? [BLANK] })}><Icon name="down" />Seed, compost, note</button>}
        <button type="button" onClick={async () => { if (await dropSow(r)) onChange(() => ({})) }}><Icon name="x" />Remove</button>
        {r.changed && r.trays !== r.planned && <button type="button" className="was" onClick={() => tryTo(async () => { await resetSow(r); onChange((was) => ({ ...was, n: undefined })) })}><Icon name="undo" />Plan said {r.planned}</button>}
      </div>
      {now && plan.ways.length > 0 && <p className="sow-plan">{plan.ways.map((w) => `${plural(w.trays, 'tray')}: ${wayName(w)}`).join(' · ')}{plan.trays > plan.ways.reduce((a, w) => a + w.trays, 0) ? ` · ${plan.trays - plan.ways.reduce((a, w) => a + w.trays, 0)} as usual` : ''}</p>}
      {now && st.open && <Ways r={r} trays={plan.trays} st={st} set={set} />}
    </li>
  )
}

function Ways({ r, trays, st, set }) {
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const plantings = useResource(keys.plantings).data?.plantings ?? NONE
  const items = useResource(keys.costItems).data?.items ?? NONE
  const mediums = [...new Set([...guide.map((g) => g.medium), ...plantings.map((p) => p.medium), ...items.filter((i) => i.category === 'compost' && !i.archived).map((i) => i.name)].filter(Boolean))].sort()
  const ways = st.ways ?? [BLANK]
  const edit = (i, patch) => set({ ways: ways.map((w, j) => (j === i ? { ...w, ...patch } : w)) })
  // the trays each way can still take, after the ones before it
  let free = trays
  const room = ways.map((w) => { const max = free; if (wayName(w)) free -= Math.min(max, w.trays ?? max); return max })
  const list = `mediums-${r.crop_id}`
  return (
    <div className="sow-ways">
      <datalist id={list}>{mediums.map((m) => <option key={m} value={m} />)}</datalist>
      {ways.map((w, i) => room[i] > 0 && (
        <div key={i} className="sow-way">
          <div className="row wrap">
            <Stepper small value={Math.min(room[i], w.trays ?? room[i])} min={1} max={room[i]} label="trays done differently" suffix={`of ${plural(trays, 'tray')}`} onChange={(v) => edit(i, { trays: v })} />
            {ways.length > 1 && <button type="button" className="icon-btn" onClick={() => set({ ways: ways.filter((_, j) => j !== i) })}><Icon name="x" label="Drop this change" /></button>}
          </div>
          <div className="two">
            <Field label="Seed per tray" suffix="g"><input type="number" inputMode="decimal" min="0" step="any" placeholder={r.seed_each ? String(r.seed_each) : ''} value={w.seed} onChange={(e) => edit(i, { seed: e.target.value })} /></Field>
            <Field label="Compost"><input type="text" list={list} maxLength={100} placeholder={r.medium} value={w.medium} onChange={(e) => edit(i, { medium: e.target.value })} /></Field>
          </div>
          <Field label="Note"><input type="text" maxLength={200} placeholder="e.g. top shelf, soaked longer" value={w.note} onChange={(e) => edit(i, { note: e.target.value })} /></Field>
        </div>
      ))}
      {free > 0 && ways.every(wayName) && <div><Btn className="small" icon="plus" onClick={() => set({ ways: [...ways, BLANK] })}>Change some others differently</Btn></div>}
      <Switch on={st.trial !== false} onChange={(trial) => set({ trial })}>Keep as a trial, to compare the weights</Switch>
    </div>
  )
}
