import { useMemo, useState } from 'react'
import Manage from './Manage.jsx'
import { keys, useResource } from './data.jsx'
import { Card, NONE, Status, day10, fmtDay, fmtShort, growingCrops, num } from './ui.jsx'

// Trials: change one thing, grow trays side by side, and see which did better.
const STATUS = [['planned', 'Planned'], ['running', 'Running'], ['finished', 'Finished'], ['abandoned', 'Abandoned']]
const PATHS = ['/api/experiments', '/api/experiment-trays']

function Results({ id }) {
  const res = useResource(`/api/experiments/${id}/results`)
  const rows = res.data?.variants ?? NONE
  const best = Math.max(0, ...rows.map((r) => r.yield_g_per_tray ?? 0))
  return (
    <Card id="tr-res" title="Result so far">
      <Status res={res} empty={res.data && rows.length === 0} emptyText="Add trays below for each version you are comparing." />
      {rows.length > 0 && <table className="tbl"><thead><tr><th>Version</th><th className="r">Trays</th><th className="r">Total yield</th><th className="r">Per tray</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.variant}><td className="cust">{r.variant}</td><td className="r mono">{r.trays}</td><td className="r mono">{r.yield_g == null ? '—' : `${num(r.yield_g)} g`}</td>
          <td className="r mono">{r.yield_g_per_tray == null ? 'not weighed yet' : <b>{num(r.yield_g_per_tray, 1)} g</b>}{rows.length > 1 && best > 0 && r.yield_g_per_tray === best && <span className="chip s-ok" style={{ marginLeft: 8 }}>Best</span>}</td></tr>)}</tbody></table>}
    </Card>
  )
}

export default function Trials() {
  const listR = useResource('/api/experiments')
  const crops = useResource(keys.crops).data?.crops ?? NONE
  const plantings = useResource(keys.plantings).data?.plantings ?? NONE
  const list = listR.data?.items ?? NONE
  const [openId, setOpenId] = useState(null)
  const open = list.find((x) => x.id === openId)
  const cName = useMemo(() => new Map(crops.map((c) => [c.id, c.name])), [crops])
  const plantText = (p) => `${p.crop_name} · sown ${fmtDay(day10(p.sown_on))} · ${p.trays} trays`
  const mine = plantings.filter((p) => !open?.crop_id || p.crop_id === open.crop_id).slice(0, 100)
  const ofOpen = useMemo(() => (r) => r.experiment_id === openId, [openId])
  return (
    <div className="dash">
      <Manage title="Trials" noun="trial" path="/api/experiments" refresh={PATHS} addLabel="New trial"
        intro="Change one thing at a time, such as seed weight or soak time, and compare the trays."
        deleteMessage={(r) => `Delete the trial “${r.title}” and its trays? This cannot be undone.`}
        fields={[
          { key: 'title', label: 'Name', required: true, max: 120 }, { key: 'variable', label: 'What you are changing', required: true, max: 200 },
          { key: 'crop_id', label: 'Crop', type: 'select', options: growingCrops(crops).map((c) => [c.id, c.name]), nameOf: (id) => cName.get(Number(id)) },
          { key: 'status', label: 'Status', type: 'select', options: STATUS, required: true, default: 'running' },
          { key: 'started_on', label: 'Started', type: 'date' }, { key: 'ended_on', label: 'Ended', type: 'date' },
          { key: 'hypothesis', label: 'What you expect', wide: true, max: 2000 }, { key: 'conclusion', label: 'What you learned', wide: true, max: 4000 },
        ]}
        columns={[
          { key: 'title', label: 'Trial', render: (r) => <><b>{r.title}</b>{r.conclusion && <small className="muted in-each">{r.conclusion}</small>}</> },
          { key: 'variable', label: 'Changing' }, { key: 'crop', label: 'Crop', render: (r) => cName.get(r.crop_id) ?? '—' },
          { key: 'started', label: 'Started', render: (r) => fmtShort(r.started_on) },
          { key: 'status', label: 'Status', render: (r) => STATUS.find(([k]) => k === r.status)?.[1] },
        ]}
        extraActions={(r) => <button type="button" className="plain linkbtn" onClick={() => setOpenId(openId === r.id ? null : r.id)}>{openId === r.id ? 'Close' : 'Trays and result'}</button>} />
      {open && <>
        <Results key={open.id} id={open.id} />
        <Manage key={`t${open.id}`} title={`Trays in “${open.title}”`} noun="trial tray" path="/api/experiment-trays" refresh={PATHS} addLabel="Add trays" filter={ofOpen}
          empty="No trays yet. Add at least two versions, for example “20 g” and “25 g”."
          fields={[
            { key: 'experiment_id', label: 'Trial', type: 'select', options: [[open.id, open.title]], required: true, default: open.id },
            { key: 'variant', label: 'Version', required: true, max: 80, hint: 'e.g. 25 g seed' }, { key: 'trays', label: 'Trays', type: 'number', step: 1, required: true, default: 1 },
            { key: 'yield_g', label: 'Total yield (g)', type: 'number', hint: 'Fill in after harvest' },
            { key: 'planting_id', label: 'From the tray log', type: 'select', options: mine.map((p) => [p.id, plantText(p)]), nameOf: (id) => { const p = plantings.find((x) => x.id === Number(id)); return p ? plantText(p) : 'Logged sowing' } },
            { key: 'notes', label: 'Notes', wide: true, max: 2000 },
          ]}
          columns={[{ key: 'variant', label: 'Version', render: (r) => <b>{r.variant}</b> }, { key: 'trays', label: 'Trays', right: true }, { key: 'yield_g', label: 'Yield', right: true, render: (r) => (r.yield_g == null ? '—' : `${num(r.yield_g)} g`) }, { key: 'notes', label: 'Notes' }]} />
      </>}
    </div>
  )
}
