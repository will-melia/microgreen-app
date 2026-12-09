import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Manage from './Manage.jsx'
import { keys, useResource, write } from './data.jsx'
import { Card, Err, PageHead, Seg, Status, day10, isoToday, fmtShort, gbp, growingCrops, num, useAction } from './ui.jsx'

// Costs: everything that goes into the cost of a tray. Keep every purchase (never overwrite a price): each order and tray stores the
// cost it had on the day, so a new price only affects what you log from then on.
const CATS = ['seed', 'compost', 'packaging', 'label', 'tray', 'tool', 'light', 'shelving', 'electricity', 'water', 'rent', 'labour', 'delivery', 'other'].map((v) => [v, v])
const KINDS = [['consumable', 'Consumable (seed, compost, packaging)'], ['equipment', 'Equipment (lights, trays)'], ['overhead', 'Overhead (rent, power)']]
const REFRESH = ['/api/costs', '/api/profit', '/api/products', '/api/sales', '/api/seed-batches']
const TABS = [['items', 'Items'], ['purchases', 'Purchases'], ['recipes', 'Tray recipes'], ['equipment', 'Equipment'], ['overheads', 'Overheads'], ['settings', 'Settings']]

function PerTray() {
  const res = useResource(keys.perTray)
  const rows = res.data?.crops ?? []
  return (
    <Card id="pertray-h" title="What a tray costs today" aside={res.data && <span className="mono muted">overheads spread over {num(res.data.trays_sown_per_day_28d, 1)} trays/day</span>}>
      <Status res={res} empty={res.data && rows.length === 0} emptyText="Add a tray recipe to see what each crop costs." />
      {rows.length > 0 && (
        <div className="scroll"><table className="tbl">
          <thead><tr><th>Crop</th><th className="r">Ingredients</th><th className="r">Tray wear</th><th className="r">Overheads</th><th className="r">Per tray</th></tr></thead>
          <tbody>{rows.map((c) => (
            <tr key={c.crop_id}><td className="cust">{c.name}</td><td className="r mono">{gbp(c.consumables_per_tray)}</td><td className="r mono">{gbp(c.tray_depreciation)}</td>
              <td className="r mono">{c.overhead_per_tray == null ? '—' : gbp(c.overhead_per_tray)}</td>
              <td className="r mono">{c.total_per_tray == null ? <span className="chip wait">Needs a price</span> : <b>{gbp(c.total_per_tray)}</b>}</td></tr>
          ))}</tbody>
        </table></div>
      )}
      <p className="foot">This is today’s figure for planning. Trays and orders you have already logged keep the cost they were logged with.</p>
    </Card>
  )
}

function CostSettings() {
  const res = useResource('/api/costs/settings')
  const s = res.data?.settings
  const [run, busy, err] = useAction()
  const [saved, setSaved] = useState(false)
  const [draft, setDraft] = useState(null)
  const f = draft ?? s
  if (!f) return <Card id="cs-h" title="Cost settings"><Status res={res} /></Card>
  const save = (e) => { e.preventDefault(); run(async () => { await write('/api/costs/settings', { method: 'PUT', body: f }, REFRESH); setDraft(null); setSaved(true) }) }
  return (
    <Card id="cs-h" title="Cost settings">
      <form className="mform" onSubmit={save}>
        <label>How an ingredient is priced
          <select value={f.default_unit_cost_method} onChange={(e) => { setDraft({ ...f, default_unit_cost_method: e.target.value }); setSaved(false) }}>
            <option value="latest">Latest purchase price</option><option value="average_recent">Average of recent purchases</option>
          </select>
        </label>
        <label>Purchases to average<input type="number" min="1" max="50" step="1" value={f.average_recent_n} onChange={(e) => { setDraft({ ...f, average_recent_n: e.target.value }); setSaved(false) }} /></label>
        <label className="inline"><input type="checkbox" checked={f.include_labour} onChange={(e) => { setDraft({ ...f, include_labour: e.target.checked }); setSaved(false) }} />Count labour as a cost</label>
        <div className="mform-act"><button type="submit" className="primary" disabled={busy}>Save</button>{saved && <span className="muted"> Saved. New orders and trays use this; logged ones are unchanged.</span>}</div>
      </form>
      <Err msg={err} />
    </Card>
  )
}

export default function Costs() {
  const [params, setParams] = useSearchParams()
  const tab = TABS.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'items'
  const itemsR = useResource('/api/costs/items')
  const cropsR = useResource(keys.crops)
  const items = useMemo(() => itemsR.data?.items ?? [], [itemsR.data])
  const crops = useMemo(() => cropsR.data?.crops ?? [], [cropsR.data])
  const iName = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const opts = (kind) => items.filter((i) => i.kind === kind && !i.archived).map((i) => [i.id, `${i.name} (${i.unit})`])
  const itemName = (id) => iName.get(Number(id))?.name ?? 'Current item'
  const ofKind = (kind) => (r) => iName.get(r.item_id)?.kind === kind

  return (
    <div className="dash">
      <PageHead title="Costs" sub="What goes into a tray: ingredients, equipment and overheads.">
        <Seg label="Section" value={tab} onChange={(t) => setParams(t === 'items' ? {} : { tab: t }, { replace: true })} options={TABS} />
      </PageHead>
      {tab === 'items' && <>
        <PerTray />
        <Manage title="Cost items" noun="item" path="/api/costs/items" refresh={REFRESH} addLabel="Add item"
          intro="Things you buy or pay for. Add an item here, then record what you paid under Purchases. The current cost follows your purchases by itself, and a seed bag recorded as a purchase counts too."
          fields={[
            { key: 'name', label: 'Name', required: true, max: 120 },
            { key: 'kind', label: 'Kind', type: 'select', options: KINDS, required: true, edit: false },
            { key: 'unit', label: 'Unit (g, L, each…)', required: true, max: 20 },
            { key: 'category', label: 'Category', type: 'select', options: CATS },
            { key: 'archived', label: 'Archived', type: 'checkbox' },
          ]}
          columns={[
            { key: 'name', label: 'Item', render: (r) => <b>{r.name}</b> },
            { key: 'kind', label: 'Kind' }, { key: 'category', label: 'Category', render: (r) => r.category ?? '—' },
            { key: 'unit', label: 'Unit' },
            { key: 'unit_cost', label: 'Current cost', right: true, render: (r) => (r.kind !== 'consumable' ? '—' : r.unit_cost == null ? <span className="chip wait">No purchase</span> : `${gbp(r.unit_cost, 4)} / ${r.unit}`) },
          ]} />
      </>}
      {tab === 'purchases' && (
        <Manage title="Purchases" noun="purchase" path="/api/costs/purchases" refresh={REFRESH} addLabel="Add purchase"
          intro="Every time you buy something. Keep them all: a price change adds a row, it never overwrites. Pack size is how much of the item's unit you got (a 50 L bag = 50)."
          empty={items.some((i) => i.kind === 'consumable') ? 'No purchases yet.' : 'Add a consumable item first.'}
          fields={[
            { key: 'item_id', label: 'Item', type: 'select', options: opts('consumable'), required: true, nameOf: itemName },
            { key: 'purchased_on', label: 'Bought on', type: 'date', required: true, default: isoToday() },
            { key: 'price_paid', label: 'Price paid', type: 'number', required: true },
            { key: 'pack_size', label: 'Pack size', type: 'number', required: true },
            { key: 'supplier', label: 'Supplier' },
          ]}
          columns={[
            { key: 'on', label: 'Date', render: (r) => fmtShort(day10(r.purchased_on)) },
            { key: 'item', label: 'Item', render: (r) => <b>{iName.get(r.item_id)?.name ?? r.item_id}</b> },
            { key: 'supplier', label: 'Supplier', render: (r) => r.supplier ?? '—' },
            { key: 'price', label: 'Paid', right: true, render: (r) => gbp(r.price_paid) },
            { key: 'pack', label: 'Pack', right: true, render: (r) => `${Number(r.pack_size)} ${iName.get(r.item_id)?.unit ?? ''}` },
            { key: 'per', label: 'Per unit', right: true, render: (r) => `${gbp(r.price_paid / r.pack_size, 4)}` },
          ]} />
      )}
      {tab === 'recipes' && (
        <Manage title="Tray recipes" noun="recipe line" path="/api/costs/recipes" refresh={REFRESH} addLabel="Add ingredient"
          intro="What goes into ONE tray of a crop. Tick “seed from planting guide” to use the seed grams you entered there. To change an ingredient, end the old line (until) and add a new one from the next day, so past trays keep the old recipe."
          fields={[
            { key: 'crop_id', label: 'Crop', type: 'select', options: growingCrops(crops).map((c) => [c.id, c.name]), required: true, nameOf: (id) => crops.find((c) => c.id === Number(id))?.name, hint: 'Only crops you grow. Add more on the Crops page.' },
            { key: 'item_id', label: 'Ingredient', type: 'select', options: opts('consumable'), required: true, nameOf: itemName },
            { key: 'from_planting_guide', label: 'Seed from planting guide', type: 'checkbox' },
            { key: 'qty_per_tray', label: 'Amount per tray', type: 'number', from: (r) => r.qty_per_tray_entered, when: (x) => !x.from_planting_guide },
            { key: 'valid_from', label: 'From', type: 'date' }, { key: 'valid_to', label: 'Until', type: 'date' },
          ]}
          columns={[
            { key: 'crop', label: 'Crop', render: (r) => <b>{r.crop_name}</b> },
            { key: 'item', label: 'Ingredient', render: (r) => r.item_name },
            { key: 'qty', label: 'Per tray', right: true, render: (r) => (r.from_planting_guide ? 'from guide' : `${Number(r.qty_per_tray_entered)} ${r.unit}`) },
            { key: 'cost', label: 'Cost today', right: true, render: (r) => (!r.is_current ? '—' : r.cost_per_tray == null ? <span className="chip wait">{r.from_planting_guide && r.qty_per_tray == null ? 'Seed grams not set in planting guide' : 'No price'}</span> : gbp(r.cost_per_tray)) },
            { key: 'valid', label: 'Valid', render: (r) => (r.valid_to ? `${r.valid_from ? fmtShort(r.valid_from) : 'start'} – ${fmtShort(r.valid_to)}` : r.valid_from ? `from ${fmtShort(r.valid_from)}` : 'always') },
          ]} />
      )}
      {tab === 'equipment' && (
        <Manage title="Equipment" noun="equipment" path="/api/costs/equipment" refresh={REFRESH} addLabel="Add equipment"
          intro="Lights, shelving, trays. Straight line spreads the cost over its life in years; per use charges a little to every tray sown; expense now counts it all on the day you bought it."
          empty={items.some((i) => i.kind === 'equipment') ? 'No equipment yet.' : 'Add an item of kind Equipment first.'}
          fields={[
            { key: 'item_id', label: 'Item', type: 'select', options: opts('equipment'), required: true, nameOf: itemName },
            { key: 'purchased_on', label: 'Bought on', type: 'date', required: true, default: isoToday() },
            { key: 'quantity', label: 'How many', type: 'number', step: 1, default: 1, required: true },
            { key: 'price_each', label: 'Price each', type: 'number', required: true },
            { key: 'resale_each', label: 'Resale value each', type: 'number', default: 0, must: true },
            { key: 'method', label: 'Counted as', type: 'select', required: true, options: [['straight_line', 'Straight line over years'], ['per_use', 'Per tray sown'], ['expense_now', 'Expense now']] },
            { key: 'life_years', label: 'Life (years)', type: 'number', required: true, when: (x) => x.method === 'straight_line' }, { key: 'life_uses', label: 'Life (trays sown)', type: 'number', step: 1, required: true, when: (x) => x.method === 'per_use' },
            { key: 'retired_on', label: 'Retired on', type: 'date' },
          ]}
          columns={[
            { key: 'item', label: 'Item', render: (r) => <b>{iName.get(r.item_id)?.name ?? r.item_id}</b> },
            { key: 'on', label: 'Bought', render: (r) => fmtShort(day10(r.purchased_on)) },
            { key: 'quantity', label: 'Qty', right: true }, { key: 'price', label: 'Each', right: true, render: (r) => gbp(r.price_each) },
            { key: 'method', label: 'Counted as', render: (r) => r.method.replace('_', ' ') },
            { key: 'life', label: 'Life', render: (r) => (r.life_years ? `${Number(r.life_years)} yr` : r.life_uses ? `${num(r.life_uses)} uses` : '—') },
          ]} filter={ofKind('equipment')} />
      )}
      {tab === 'overheads' && (
        <Manage title="Overheads" noun="overhead" path="/api/costs/overheads" refresh={REFRESH} addLabel="Add overhead"
          intro="Costs that run whether or not you sow: rent, electricity, water. Enter a fixed amount per period, or watts x hours for lights. When a price changes, end the old one (until) and add a new one from the next day, or both are counted."
          empty={items.some((i) => i.kind === 'overhead') ? 'No overheads yet.' : 'Add an item of kind Overhead first.'}
          fields={[
            { key: 'item_id', label: 'Item', type: 'select', options: opts('overhead'), required: true, nameOf: itemName },
            { key: 'basis', label: 'How to work it out', type: 'select', required: true, default: 'amount', options: [['amount', 'A fixed amount'], ['estimate', 'Watts x hours (electricity)']] },
            { key: 'amount', label: 'Amount', type: 'number', required: true, when: (x) => x.basis !== 'estimate' },
            { key: 'frequency', label: 'How often', type: 'select', required: true, default: 'monthly', when: (x) => x.basis !== 'estimate', options: ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'].map((v) => [v, v]) },
            { key: 'watts', label: 'Watts', type: 'number', required: true, when: (x) => x.basis === 'estimate' }, { key: 'hours_per_day', label: 'Hours per day', type: 'number', required: true, when: (x) => x.basis === 'estimate' }, { key: 'price_per_kwh', label: 'Price per kWh', type: 'number', required: true, when: (x) => x.basis === 'estimate' },
            { key: 'valid_from', label: 'From', type: 'date', required: true, default: isoToday() }, { key: 'valid_to', label: 'Until', type: 'date' },
          ]}
          columns={[
            { key: 'item', label: 'Item', render: (r) => <b>{iName.get(r.item_id)?.name ?? r.item_id}</b> },
            { key: 'how', label: 'Cost', render: (r) => (r.basis === 'estimate' ? `${Number(r.watts)} W × ${Number(r.hours_per_day)} h @ ${gbp(r.price_per_kwh, 3)}/kWh` : `${gbp(r.amount)} ${r.frequency}`) },
            { key: 'valid', label: 'Valid', render: (r) => `${fmtShort(day10(r.valid_from))}${r.valid_to ? ` – ${fmtShort(day10(r.valid_to))}` : ' onwards'}` },
          ]} filter={ofKind('overhead')} />
      )}
      {tab === 'settings' && <CostSettings />}
    </div>
  )
}
