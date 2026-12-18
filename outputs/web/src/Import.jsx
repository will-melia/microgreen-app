import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Said } from './Agent.jsx'
import { at } from './base.js'
import { authHeader, refreshOnce } from './auth.jsx'
import { invalidate, useResource, write } from './data.jsx'
import { Btn, Err, Field, Head, Panel, Wait, useSave } from './kit.jsx'
import { fmtDay, money, num, plural } from './lib.js'
import './Import.css'

// Bring in your spreadsheets: choose the files, the assistant reads them and says what it would add, then you say yes.
const KEY = '/api/import'
const THINGS = {
  itemised_sales: ['past sale with its items filled in', 'past sales with their items filled in'],
  customers: ['customer', 'customers'], orders: ['sale or order', 'sales and orders'], payments: ['payment', 'payments'], products: ['product', 'products'],
  prices: ['price', 'prices'], recipe_lines: ['mix ingredient', 'mix ingredients'], crop_settings: ['crop’s growing settings', 'crops’ growing settings'],
  new_crops: ['new crop of your own', 'new crops of your own'], sowings: ['sowing', 'sowings'], harvests: ['harvest', 'harvests'], losses: ['lost tray record', 'lost tray records'],
  standing_orders: ['standing order line', 'standing order lines'], cost_items: ['cost item', 'cost items'], purchases: ['purchase', 'purchases'],
  overheads: ['running cost', 'running costs'], equipment: ['piece of equipment', 'pieces of equipment'], dormant_customers: ['customer marked as not buying lately', 'customers marked as not buying lately'],
}
const things = (o) => Object.entries(o ?? {}).filter(([, n]) => n).map(([k, n]) => `${num(n)} ${(THINGS[k] ?? [k, k])[n === 1 ? 0 : 1]}`)

const asData = (file) => new Promise((done, fail) => {
  const r = new FileReader()
  r.onload = () => done({ name: file.name, data: String(r.result).split(',')[1] ?? '' })
  r.onerror = () => fail(new Error(`I could not open ${file.name}.`))
  r.readAsDataURL(file)
})

/** Ask the assistant to read the upload, saying what it is doing as it goes. */
async function read(id, message, onActivity) {
  const request = () => fetch(at(`/api/import/${id}/read`), { method: 'POST', headers: { 'content-type': 'application/json', ...authHeader() }, body: JSON.stringify({ message }) })
  let r = await request()
  if (r.status === 401 && await refreshOnce()) r = await request()
  if (!r.ok || !r.headers.get('content-type')?.includes('ndjson')) throw new Error((await r.json().catch(() => ({}))).error || 'That did not work. Try again.')
  let buffer = ''
  for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop()
    for (const line of lines.filter((l) => l.trim())) {
      const event = JSON.parse(line)
      if (event.activity) onActivity(event.activity)
      if (event.error) throw new Error(event.error)
      if (event.done) return event.done
    }
  }
  throw new Error('The connection ended early. Nothing was saved; try again.')
}

export default function Import() {
  const res = useResource(KEY)
  const [files, setFiles] = useState([])
  const [doing, setDoing] = useState([])
  const [note, setNote] = useState('')
  const [again, setAgain] = useState(false)                                  // start over with other files
  const [run, busy, err] = useSave()
  const upload = again ? null : res.data?.upload
  const refresh = () => invalidate(KEY)
  const say = (a) => setDoing((all) => (all.at(-1) === a ? all : [...all, a]))

  const readNow = async (id, message) => {
    setDoing(['Reading your tabs'])
    try {
      await read(id, message, say)
      setNote('')
      await refresh()
    } finally { setDoing([]) }
  }
  const start = () => run(async () => {
    setDoing(['Sending your files'])
    try {
      const { id } = await write(KEY, { body: { files: await Promise.all(files.map(asData)) } })
      await refresh()
      setAgain(false)
      await readNow(id)
    } finally { setDoing([]) }
  })
  const load = () => run(async () => {
    await write(`${KEY}/${upload.id}/load`, {})
    invalidate()
  })

  if (!res.data) return <><Head title="Bring in your spreadsheets" /><Wait res={res} /></>
  const report = upload?.report
  const loaded = upload?.status === 'loaded'
  const ready = upload?.status === 'planned' && report && !report.problems?.length
  const working = doing.length > 0

  return (
    <>
      <Head title="Bring in your spreadsheets" sub="The assistant reads what you keep now and shows you what it would add. Nothing is saved until you say." />
      <div className="import stack">
        {(!upload || upload.status === 'new') && !working && (
          <Panel title="Your files" icon="money">
            <Field label="Excel (.xlsx) or CSV files" hint="Choose several at once if your records are in several places.">
              <input type="file" multiple accept=".xlsx,.csv" onChange={(e) => setFiles([...e.target.files])} />
            </Field>
            <HowToGetFiles />
            <p className="muted">What is in the files is sent to the AI service that runs the assistant, so it can work out what each column means. It is not used for training.</p>
            <Btn kind="primary" icon="spark" className="full" disabled={!files.length} busy={busy} onClick={start}>Read my files</Btn>
            {upload && <Btn className="full" busy={busy} onClick={() => run(() => readNow(upload.id))}>Try reading {upload.files.join(' and ')} again</Btn>}
          </Panel>
        )}
        {working && (
          <Panel title="Working on it" icon="spark">
            <ul className="import-doing" role="status">{doing.map((a, i) => <li key={i} className={i === doing.length - 1 ? 'on' : ''}>{a}</li>)}</ul>
            <p className="muted">A few minutes for a few years of records. Keep this page open.</p>
          </Panel>
        )}
        <Err msg={err} />
        {!working && upload && report && (
          <>
            {loaded
              ? <Panel title="Added to your farm" icon="check"><p>{things(report.created).join(', ') || 'Nothing new: it was all there already.'}</p><p><Link className="textlink" to="/money">Money</Link> · <Link className="textlink" to="/customers">Customers</Link> · <Link className="textlink" to="/trays">Trays</Link> · <Link className="textlink" to="/crops">Crops</Link></p></Panel>
              : <Panel title="What I found" icon="spark"><div className="import-said"><Said text={upload.summary ?? ''} /></div></Panel>}
            <Report report={report} loaded={loaded} />
            {!loaded && (
              <Panel title="Happy with it?" icon="check">
                <Btn kind="primary" icon="check" className="full" disabled={!ready} busy={busy} onClick={load}>Add to my farm</Btn>
                {!ready && <p className="muted">It is not ready to add. Tell me what to change below.</p>}
                <Field label="Or tell me what to change, or answer a question above"><textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} placeholder="e.g. Blanks in the paid column mean paid" /></Field>
                <Btn icon="repeat" disabled={!note.trim()} busy={busy} onClick={() => run(() => readNow(upload.id, note))}>Look again</Btn>
              </Panel>
            )}
            <p><button type="button" className="textlink" onClick={() => { setFiles([]); setAgain(true) }}>Choose other files</button></p>
          </>
        )}
      </div>
    </>
  )
}

/** Where each kind of spreadsheet keeps its download. Excel (.xlsx) is best: it brings every tab. A CSV holds one tab, so repeat for each. */
const WAYS = [
  ['Google Sheets', ['On a computer, open the sheet.', 'Choose File, then Download, then Microsoft Excel (.xlsx). That saves every tab in one file.', 'Or choose Comma-separated values (.csv). That saves only the tab you are looking at, so repeat for each tab.']],
  ['Microsoft Excel', ['If the file ends in .xlsx, upload it as it is.', 'If it ends in .xls or .xlsm, choose File, then Save As, and pick Excel Workbook (.xlsx).', 'Excel on the web (OneDrive): choose File, then Save As, then Download a Copy.']],
  ['Apple Numbers', ['Choose File, then Export To, then Excel.', 'Click Next, then name the file and save it.']],
  ['LibreOffice or OpenOffice', ['Choose File, then Save As.', 'Set the file type to Excel 2007-365 (.xlsx) and save.']],
  ['Somewhere else', ['Look for Export, Download or Save As, and pick Excel (.xlsx) or CSV.', 'Photos, PDFs and Word files cannot be read.']],
]
function HowToGetFiles() {
  return (
    <details className="more">
      <summary>How do I get my spreadsheet as a file?</summary>
      <div className="import-ways">
        {WAYS.map(([name, steps]) => <div key={name}><b>{name}</b><ol>{steps.map((t) => <li key={t}>{t}</li>)}</ol></div>)}
        <p className="muted">Using a phone? It is easier on a computer. Save the file there, then upload it from that computer.</p>
      </div>
    </details>
  )
}

function Table({ head, rows }) {
  return (
    <div className="import-table"><table>
      <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  )
}
const Part = ({ title, children, open }) => <details className="more" open={open}><summary>{title}</summary><div>{children}</div></details>

function Report({ report: r, loaded }) {
  const t = r.totals
  const adding = things(r.created)
  return (
    <Panel title={loaded ? 'What was added' : 'What would be added'} icon="orders">
      {!loaded && (adding.length ? <ul className="import-list">{adding.map((a) => <li key={a}>{a}</li>)}</ul> : <p>Nothing new.</p>)}
      {Object.keys(r.already_there ?? {}).length > 0 && <p className="muted">Already in the app, so left as they are: {things(r.already_there).join(', ')}.</p>}
      {t.sales_rows > 0 && <p>Sales from {fmtDay(t.from)} {t.from.slice(0, 4)} to {fmtDay(t.to)} {t.to.slice(0, 4)}: <b>{money(t.sales)}</b>, of which <b>{money(t.owed)}</b> is still owed.</p>}
      {r.checks?.length > 0 && (
        <ul className="import-checks">{r.checks.map((c, i) => (
          <li key={i} className={c.ok ? 'ok' : 'off'}>
            <b>{c.ok ? '✓' : '✗'} {c.label}</b>
            <span>Your sheet: {typeof c.sheet_says === 'number' ? num(c.sheet_says) : c.sheet_says ?? 'no figure'} · In the app: {typeof c.app_has === 'number' ? num(c.app_has) : c.app_has}</span>
            {c.differ?.map((d) => <small key={d.week_ending}>Week ending {fmtDay(d.week_ending)}: sheet {money(d.sheet_says)}, app {money(d.app_has)}</small>)}
          </li>))}</ul>
      )}
      {r.standing?.length > 0 && <Part open title={`Standing orders found (${r.standing.length})`}><Table head={['Customer', 'When', 'Takes']} rows={r.standing.map((x) => [x.customer, x.often, x.takes])} /></Part>}
      {r.coming?.length > 0 && <Part open title={`Orders coming in the next week (${r.coming.length})`}><Table head={['Day', 'Customer', 'Order', 'Total']} rows={r.coming.map((x) => [fmtDay(x.date), x.customer, x.takes, money(x.total)])} /></Part>}
      {r.varies?.length > 0 && <Part title={`Regular, but not added as standing (${r.varies.length})`}><Table head={['Customer', 'When', 'Why']} rows={r.varies.map((x) => [x.customer, x.often, x.why])} /><p className="muted">To have the app estimate these each week, switch on <Link className="textlink" to="/setup">Predict orders in Setup</Link>.</p></Part>}
      {r.stopped?.length > 0 && <Part title={`Used to be regular (${r.stopped.length})`}><Table head={['Customer', 'When', 'Last delivery']} rows={r.stopped.map((x) => [x.customer, x.often, fmtDay(x.last)])} /></Part>}
      {r.notes?.length > 0 && r.notes.map((n) => <p key={n} className="muted">{n}</p>)}
      {r.owed_by_customer?.length > 0 && <Part title={`Who owes money (${r.owed_by_customer.length})`}><Table head={['Customer', 'Owed', 'Sales']} rows={r.owed_by_customer.map((x) => [x.customer, money(x.owed), x.sales])} /></Part>}
      {r.top_customers?.length > 0 && <Part title="Your biggest customers"><Table head={['Customer', 'Sales', 'Total']} rows={r.top_customers.map((x) => [x.customer, x.sales, money(x.total)])} /></Part>}
      {r.skipped_count > 0 && <Part title={`Left out: ${plural(r.skipped_count, 'row')}`}><Table head={['Where', 'Why']} rows={r.skipped.map((x) => [`${x.sheet}${x.row ? ` row ${x.row}` : ''}`, x.why])} /></Part>}
      {r.not_loaded?.length > 0 && <Part title={`Tabs not loaded (${r.not_loaded.length})`}><Table head={['Tab', 'Why']} rows={r.not_loaded.map((x) => [x.sheet, x.reason])} /></Part>}
      {r.problems?.length > 0 && <div role="alert">{r.problems.map((p, i) => <p key={i} className="say bad">{p}</p>)}</div>}
    </Panel>
  )
}
