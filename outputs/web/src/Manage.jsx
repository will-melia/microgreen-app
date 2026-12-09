import { useMemo, useState } from 'react'
import { useResource, write } from './data.jsx'
import { Card, Err, Status, useAction, useMore } from './ui.jsx'

// A list with an add form, inline edit and delete, driven by a description of the fields. Used for customers, prices, the rota,
// cost items, purchases, recipes, equipment and overheads. Data comes from the shared cache (so it is on screen instantly) and
// every change refreshes the cache in the background.
//
//   a field may also have: when(form) => show it only then (a hidden field is saved empty); from(row) => its value when editing;
//   must: may be left blank when adding (the database fills it in) but not when editing;
//   nameOf(value) => label for a chosen option that is no longer offered (a retired product, say)
//   fields: [{ key, label, type: text|number|date|select|checkbox|textarea, options: [[value, label]], required, step, wide, hint, edit: false }]
//   pageSize: show this many rows, with a button to load as many again; sort(a, b): an order other than the server's
//   columns: [{ key, label, render?(row), right? }]

const shownIn = (form) => (f) => !f.when || f.when(form)
const blankOf = (fields) => Object.fromEntries(fields.map((f) => [f.key, f.type === 'checkbox' ? !!f.default : f.default ?? '']))

function Input({ f, value, onChange, editing }) {
  const needed = f.required || (editing && f.must)
  const common = { required: needed, 'aria-label': f.label }
  if (f.type === 'select') {
    const gone = value !== '' && value != null && !f.options.some(([v]) => String(v) === String(value))   // keep the saved choice visible
    return (
      <select {...common} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{needed ? 'Choose…' : '—'}</option>
        {gone && <option value={value}>{f.nameOf?.(value) ?? 'Current choice'}</option>}
        {f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    )
  }
  if (f.type === 'checkbox') return <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} aria-label={f.label} />
  if (f.type === 'textarea') return <textarea {...common} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} />
  return <input {...common} type={f.type || 'text'} step={f.type === 'number' ? f.step ?? 'any' : undefined} min={f.type === 'number' ? 0 : undefined}
    maxLength={f.type === 'text' || !f.type ? f.max ?? 200 : undefined} value={value} onChange={(e) => onChange(e.target.value)} />
}

function FormFields({ fields, form, setForm, editing }) {
  return fields.filter(shownIn(form)).map((f) => (
    <label key={f.key} className={`${f.wide ? 'wide' : ''}${f.type === 'checkbox' ? ' inline' : ''}`}>
      {f.label}
      <Input f={f} editing={editing} value={form[f.key]} onChange={(v) => setForm({ ...form, [f.key]: v })} />
      {f.hint && <small className="muted">{f.hint}</small>}
    </label>
  ))
}

export default function Manage({ title, path, listPath = path, listKey = 'items', fields, columns, refresh = [], empty, intro, noun = 'row', canAdd = true, canDelete = true, canEdit = true, extraActions, filter, aside, addLabel, deleteMessage, pageSize, sort }) {
  const res = useResource(listPath)
  const [mode, setMode] = useState(null)               // null | 'new' | row id
  const [form, setForm] = useState(() => blankOf(fields))
  const [run, busy, err, setErr] = useAction()
  const rows = useMemo(() => {
    const out = (res.data?.[listKey] ?? []).filter((r) => (filter ? filter(r) : true))
    return sort ? out.sort(sort) : out
  }, [res.data, listKey, filter, sort])
  const [shown, more] = useMore(rows, pageSize)
  const reload = [path, listPath, ...refresh]

  const open = (row) => {
    setErr(null)
    if (!row) { setForm(blankOf(fields)); setMode('new'); return }
    setForm(Object.fromEntries(fields.map((f) => {
      const v = f.from ? f.from(row) : row[f.key]
      return [f.key, v == null ? (f.type === 'checkbox' ? false : '') : f.type === 'date' ? String(v).slice(0, 10) : v]
    })))
    setMode(row.id)
  }
  const save = (e) => {
    e.preventDefault()
    run(async () => {
      const body = {}
      for (const f of fields) {
        if (mode !== 'new' && f.edit === false) continue
        const v = shownIn(form)(f) ? form[f.key] : f.type === 'checkbox' ? false : ''
        if (v === '' || v == null) { if (mode !== 'new') body[f.key] = null; continue }       // emptied on purpose: clear it
        body[f.key] = v
      }
      if (mode === 'new') await write(path, { method: 'POST', body }, reload)
      else await write(`${path}/${mode}`, { method: 'PATCH', body }, reload)
      setMode(null)
    })
  }
  const del = (row) => {
    if (!confirm(deleteMessage?.(row) ?? `Delete this ${noun}? This cannot be undone.`)) return
    run(() => write(`${path}/${row.id}`, { method: 'DELETE' }, reload))
  }

  const formEl = (
    <form className="mform" onSubmit={save}>
      <FormFields fields={fields.filter((f) => mode === 'new' || f.edit !== false)} form={form} setForm={setForm} editing={mode !== 'new'} />
      <div className="mform-act">
        <button type="submit" className="primary" disabled={busy}>{mode === 'new' ? (addLabel ?? `Add ${noun}`) : 'Save'}</button>
        <button type="button" onClick={() => setMode(null)}>Cancel</button>
      </div>
    </form>
  )

  return (
    <Card id={`m-${path}`} title={title} aside={<>{aside}{canAdd && mode !== 'new' && <button type="button" className="primary" onClick={() => open(null)}>{addLabel ?? `Add ${noun}`}</button>}</>}>
      {intro && <p className="lede">{intro}</p>}
      {mode === 'new' && formEl}
      <Err msg={err} />
      <Status res={res} empty={res.data && rows.length === 0} emptyText={empty ?? `No ${noun}s yet.`} />
      {rows.length > 0 && (
        <div className="scroll"><table className="tbl">
          <thead><tr>{columns.map((c) => <th key={c.key} className={c.right ? 'r' : ''}>{c.label}</th>)}<th /></tr></thead>
          <tbody>{shown.map((r) => (mode === r.id ? (
            <tr key={r.id}><td colSpan={columns.length + 1}>{formEl}</td></tr>
          ) : (
            <tr key={r.id}>
              {columns.map((c) => <td key={c.key} className={c.right ? 'r mono' : ''}>{c.render ? c.render(r) : r[c.key] ?? '—'}</td>)}
              <td className="r act">
                {extraActions?.(r)}
                {canEdit && <button type="button" className="plain linkbtn" onClick={() => open(r)}>Edit</button>}
                {canDelete && <button type="button" className="plain linkbtn danger" onClick={() => del(r)}>Delete</button>}
              </td>
            </tr>
          )))}</tbody>
        </table></div>
      )}
      {more}
    </Card>
  )
}
