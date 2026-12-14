import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Icon from './art/icons.jsx'
import { api, authHeader } from './auth.jsx'
import { invalidate, useResource } from './data.jsx'
import { Btn, Chips, Empty, Err, Field, Form, Head, More, Panel, Seg, Sheet, Tag, Wait, ask, toast, tryTo, useSave, useSome } from './kit.jsx'
import { NONE, addDays, fmtDay, isoToday, plural } from './lib.js'
import { download } from './pdf.js'
import './Memory.css'
import { at } from './base.js'

// What the assistant remembers, laid out to read and change. The words say "notes", "pages" and "folders"; the rules are the server's
// (server/agent/memory/), so the assistant and this page can never disagree. Every change here is listed under "Recent changes" with an Undo.

const BASE = '/api/agent/memory'
const enc = encodeURIComponent
const STATUS = { live: 'Current', done: 'Finished', dropped: 'Dropped', archived: 'Archived' }
const WHO = { agent: 'The assistant', owner: 'You', tidy: 'The weekly tidy', undo: 'Undo' }
const SLOTS = [
  ['farm', 'The farm', 'house', 'Who you are, what you grow, who you sell to and how the week runs. The assistant reads this in every chat.', { path: '/farm/the-farm', title: 'The farm' }],
  ['rules', 'Rules and preferences', 'note', 'What it must never get wrong, and how you like things done. Also read in every chat.', { path: '/farm/rules', title: 'Rules and preferences' }],
]

/** Change something, then refresh everything on this page. Throws Error(message) with .code when the server says no. */
async function send(path, method, body) {
  const r = await api(`${BASE}${path}`, { method, body })
  if (!r.ok) throw Object.assign(new Error(r.error || 'That did not save. Try again.'), { code: r.code })
  invalidate(BASE)
  return r
}
/** Put back the change with this number. (There is nothing to undo about an undo, so this says nothing more.) */
const undoOnly = (id) => send('/undo', 'POST', { change_id: id })
/** Say what was done, with an Undo if the change can be undone. */
const said = (r) => toast(r.summary ?? 'Saved', r.changeId ? { undo: () => undoOnly(r.changeId) } : undefined)
/** Run a change from a button: say what was done, or say why not. */
async function go(fn) {
  try { const r = await fn(); if (r?.summary) said(r); return r ?? true } catch (e) { toast(e.message || 'That did not save. Try again.', { bad: true }) }
}
/** The same, for a folder: a look-alike folder asks first ("there is already /shops/") and goes ahead only if you say so. */
async function withForce(path, body) {
  try { return await send(path, 'POST', body) } catch (e) {
    if (e.code === 'similar_exists' && await ask({ title: 'Make it anyway?', text: e.message, yes: 'Yes, go ahead', no: 'No' })) return send(path, 'POST', { ...body, force: true })
    throw e
  }
}

const slug = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
const nameOf = (folder) => folder.slice(0, -1).split('/').pop()
const pretty = (folder) => { const w = nameOf(folder).replace(/-/g, ' '); return w.charAt(0).toUpperCase() + w.slice(1) }
const when = (at) => new Date(at).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const flatten = (folders) => folders.flatMap((f) => [{ path: f.path, description: f.description }, ...flatten(f.folders)])

async function downloadAll() {
  const get = () => fetch(at(`${BASE}/export`), { headers: authHeader() })
  let r = await get()
  if (r.status === 401) { await api(BASE); r = await get() }                    // api() renews a sign-in that has run out
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'The download did not work. Try again.')
  download(new File([await r.blob()], `farm-memory-${isoToday()}.zip`, { type: 'application/zip' }))
}

export default function Memory() {
  const [params, setParams] = useSearchParams()
  const open = params.get('page')
  const [making, setMaking] = useState(null)                                    // { page: { slot? } } or { folder: true }
  const [saving, setSaving] = useState(false)
  const res = useResource(BASE)
  const o = res.data
  const flat = o ? flatten(o.folders) : NONE
  const openPage = (path) => setParams({ page: path })
  const save = async () => { setSaving(true); await tryTo(downloadAll, 'Your notes are in your downloads'); setSaving(false) }
  return (
    <>
      <Head title="Memory" sub="What the assistant remembers about your farm. Read it, change it or delete it."><Btn icon="note" busy={saving} onClick={save}><span className="hide-s">Download everything</span><span className="only-s">Download</span></Btn></Head>
      <Wait res={res} />
      {o && <>
        <Search onOpen={openPage} />
        <div className="memory">
          <Always o={o} onOpen={openPage} onNew={(slot) => setMaking({ page: { slot } })} />
          <Plans plans={o.plans} onOpen={openPage} />
          <Reminders />
          <Folders o={o} flat={flat} onOpen={openPage} onNewPage={() => setMaking({ page: {} })} onNewFolder={() => setMaking({ folder: true })} />
          <Changes changes={o.changes} />
        </div>
      </>}
      {open && <PageSheet key={open} path={open} onClose={() => setParams({})} onOpen={openPage} />}
      {making?.page && <NewPage flat={flat} preset={making.page} onClose={() => setMaking(null)} onOpen={openPage} />}
      {making?.folder && <NewFolder flat={flat} onClose={() => setMaking(null)} />}
    </>
  )
}

// ---- find ---------------------------------------------------------------------------------------------------------------

function Search({ onOpen }) {
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [old, setOld] = useState(false)
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(t) }, [q])
  const ready = term.length >= 2
  const res = useResource(ready ? `${BASE}/search?q=${enc(term)}${old ? '&archive=1' : ''}` : null)
  const rows = res.data?.results ?? NONE
  return (
    <div className="mem-search">
      <label className="searchbox"><Icon name="search" /><input type="search" placeholder="Search what the assistant remembers" aria-label="Search what the assistant remembers" value={q} maxLength={200} onChange={(e) => setQ(e.target.value)} /></label>
      {ready && (
        <Panel title="Found" icon="search" aside={<Seg label="Which pages" value={old ? 'old' : 'now'} onChange={(v) => setOld(v === 'old')} options={[['now', 'Current'], ['old', 'Old']]} />}>
          <Wait res={res} />
          {!res.loading && !res.error && rows.length === 0 && <p className="muted">Nothing found for “{term}”.{old ? '' : ' Try one word, or look under Old pages.'}</p>}
          <ul className="rows">{rows.map((p) => (
            <li key={p.path}><button type="button" className="rowhit" onClick={() => onOpen(p.path)}><span className="grow"><b>{p.title}</b><small>{p.summary || p.path}</small></span>{p.status !== 'live' && <Tag>{STATUS[p.status]}</Tag>}</button></li>
          ))}</ul>
          {rows.length >= 5 && <p className="muted">Showing the best 5. Add another word to narrow it down.</p>}
        </Panel>
      )}
    </div>
  )
}

// ---- always in view, plans, reminders -----------------------------------------------------------------------------------

function Always({ o, onOpen, onNew }) {
  return SLOTS.map(([slot, title, icon, hint]) => {
    const pages = o[slot]
    return (
      <Panel key={slot} title={title} icon={icon} aside={<Btn className="small" icon={pages.length ? 'plus' : 'edit'} onClick={() => onNew(slot)}>{pages.length ? 'Add a page' : 'Write it'}</Btn>}>
        <p className="muted">{hint}</p>
        {pages.length > 0
          ? <ul className="rows">{pages.map((p) => <li key={p.path}><button type="button" className="rowhit" onClick={() => onOpen(p.path)}><span className="grow"><b>{p.title}</b><small className="mem-clamp">{p.text}</small></span><Icon name="edit" label={`Change ${p.title}`} /></button></li>)}</ul>
          : <p className="mem-none">Nothing written yet. The assistant fills this in as you talk, or you can write it yourself.</p>}
      </Panel>
    )
  })
}

function Plans({ plans, onOpen }) {
  return (
    <Panel title="Current plans" icon="calendar">
      <p className="muted">Goals the assistant is helping with. It checks each one on its date and keeps it in mind when it gives advice.</p>
      {plans.length > 0
        ? <ul className="rows">{plans.map((p) => (
          <li key={p.path}><button type="button" className="rowhit" onClick={() => onOpen(p.path)}>
            <span className="grow"><b>{p.title}</b>{p.summary && <small>{p.summary}</small>}</span>
            {p.due ? <Tag tone="warn" icon="alert">Check now</Tag> : p.check_on ? <Tag icon="calendar">Check {fmtDay(p.check_on)}</Tag> : null}
            <Tag tone="good">Live</Tag>
          </button></li>
        ))}</ul>
        : <p className="mem-none">No plans yet. Tell the assistant about something you are working towards, like cutting costs or a new crop, and it keeps a plan here.</p>}
    </Panel>
  )
}

function Reminders() {
  const res = useResource(`${BASE}/reminders?ended=1`)
  const all = res.data?.reminders ?? NONE
  const running = all.filter((r) => r.state !== 'ended').sort((a, b) => a.ends_on.localeCompare(b.ends_on))
  const ended = all.filter((r) => r.state === 'ended')
  const [text, setText] = useState('')
  const [until, setUntil] = useState('')
  const [run, busy, err] = useSave()
  const add = () => text.trim() && run(async () => { said(await send('/reminders', 'POST', { action: 'add', text, ends_on: until || undefined })); setText(''); setUntil('') })
  return (
    <Panel title="Reminders" icon="alert">
      <p className="muted">Things that only matter for a while. The assistant brings them up in chat, and each one ends by itself on its date.</p>
      <Wait res={res} />
      {running.length > 0 && <ul className="rows">{running.map((r) => <ReminderRow key={r.id} r={r} />)}</ul>}
      {!res.loading && running.length === 0 && <p className="mem-none">No reminders running.</p>}
      <Form onSave={add}>
        <Field label="Add a reminder"><input type="text" maxLength={500} placeholder="e.g. Ring the council about the polytunnel" value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <Field label="Until" hint="Leave it empty and it lasts 7 days."><input type="date" min={isoToday()} value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
        <Err msg={err} />
        <div><Btn kind="primary" icon="plus" busy={busy} disabled={!text.trim()} onClick={add}>Add</Btn></div>
        <button type="submit" hidden />
      </Form>
      {ended.length > 0 && <More label={`Ended (${ended.length})`}><ul className="rows">{ended.map((r) => <ReminderRow key={r.id} r={r} />)}</ul></More>}
    </Panel>
  )
}

function ReminderRow({ r }) {
  const gone = r.state === 'ended'
  const [edit, setEdit] = useState(false)
  const [day, setDay] = useState(addDays(gone ? isoToday() : r.ends_on, 7))
  const note = gone ? (r.ended_early ? 'Ended early' : `Ended ${fmtDay(r.ends_on)}`) : `${r.state === 'upcoming' ? `Starts ${fmtDay(r.starts_on)}, ` : ''}until ${fmtDay(r.ends_on)}`
  return (
    <li className="mem-rem">
      <span className="grow"><b>{r.text}</b><small>{note}</small></span>
      {edit
        ? <><input type="date" aria-label="New end date" value={day} min={r.starts_on} onChange={(e) => e.target.value && setDay(e.target.value)} /><Btn className="small" kind="primary" icon="check" onClick={async () => { if (await go(() => send('/reminders', 'POST', { action: 'extend', id: r.id, ends_on: day }))) setEdit(false) }}>Save</Btn></>
        : <><Btn className="small" onClick={() => setEdit(true)}>{gone ? 'Run again' : 'Extend'}</Btn>{!gone && <Btn className="small" onClick={() => go(() => send('/reminders', 'POST', { action: 'end', id: r.id }))}>End</Btn>}</>}
    </li>
  )
}

// ---- folders and pages --------------------------------------------------------------------------------------------------

function Folders({ o, flat, onOpen, onNewPage, onNewFolder }) {
  return (
    <Panel title="Folders and pages" icon="list" className="mem-folders" aside={<div className="row"><Btn className="small" icon="plus" onClick={onNewPage}>Page</Btn><Btn className="small" icon="plus" onClick={onNewFolder}>Folder</Btn></div>}>
      {o.folders.length > 0
        ? <><p className="muted">{plural(o.pages, 'page')} saved. Tap a folder to open it.</p><ul className="mem-tree">{o.folders.map((f) => <FolderNode key={f.path} f={f} flat={flat} onOpen={onOpen} />)}</ul></>
        : <Empty art={<Icon name="note" size={44} />} title="Nothing saved yet">The assistant writes here as you talk to it.</Empty>}
    </Panel>
  )
}

function FolderNode({ f, flat, onOpen }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="mem-folder">
      <button type="button" className="mem-fhead" aria-expanded={open} onClick={() => setOpen(!open)} title={f.path}>
        <Icon name="down" /><span className="grow"><b>{pretty(f.path)}</b><small>{f.description || 'No description yet'}</small></span><Tag>{plural(f.pages, 'page')}</Tag>
      </button>
      {open && <FolderBody f={f} flat={flat} onOpen={onOpen} />}
    </li>
  )
}

function FolderBody({ f, flat, onOpen }) {
  const res = useResource(`${BASE}/folder?path=${enc(f.path)}&all=1`)
  const pages = res.data?.pages ?? NONE
  return (
    <div className="mem-fbody">
      <Wait res={res} />
      {!res.loading && !res.error && pages.length === 0 && <p className="muted">No pages straight in this folder.</p>}
      {pages.length > 0 && <ul className="rows">{pages.map((p) => (
        <li key={p.path}><button type="button" className="rowhit" onClick={() => onOpen(p.path)}><span className="grow"><b>{p.title}</b>{p.summary && <small>{p.summary}</small>}</span>{p.status !== 'live' && <Tag>{STATUS[p.status]}</Tag>}</button></li>
      ))}</ul>}
      {f.folders.length > 0 && <ul className="mem-tree">{f.folders.map((k) => <FolderNode key={k.path} f={k} flat={flat} onOpen={onOpen} />)}</ul>}
      <FolderTools f={f} flat={flat} />
    </div>
  )
}

/** Describe, rename, move, join or remove: each one a small box and a button. */
function FolderTools({ f, flat }) {
  const [desc, setDesc] = useState(f.description)
  const [name, setName] = useState(nameOf(f.path))
  const [into, setInto] = useState('/')
  const [join, setJoin] = useState('')
  const others = flat.filter((x) => !x.path.startsWith(f.path))                  // not itself, not anything inside it
  const empty = f.pages === 0 && f.folders.length === 0
  const act = (body) => go(() => withForce('/folder', { ...body, path: f.path }))
  const doJoin = async () => {
    if (!join || !(await ask({ title: `Join into ${pretty(join)}?`, text: `Every page in ${pretty(f.path)} moves to ${pretty(join)}, and this folder is removed. You can undo it straight afterwards.`, yes: 'Join them' }))) return
    go(() => send('/folder', 'POST', { action: 'join', from: f.path, into: join }))
  }
  const remove = async () => {
    if (await ask({ title: `Remove ${pretty(f.path)}?`, text: 'It is empty, so nothing is lost.', yes: 'Remove', danger: true })) go(() => send('/folder', 'POST', { action: 'remove', path: f.path }))
  }
  return (
    <More label="Change this folder">
      <div className="mem-tool"><Field label="What it is for"><input type="text" maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field><Btn className="small" disabled={desc === f.description} onClick={() => act({ action: 'describe', description: desc })}>Save</Btn></div>
      <div className="mem-tool"><Field label="Name"><input type="text" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></Field><Btn className="small" disabled={!slug(name) || slug(name) === nameOf(f.path)} onClick={() => act({ action: 'rename', name: slug(name) })}>Rename</Btn></div>
      <div className="mem-tool"><Field label="Put it inside"><select value={into} onChange={(e) => setInto(e.target.value)}><option value="/">Top level</option>{others.map((x) => <option key={x.path} value={x.path}>{x.path}</option>)}</select></Field><Btn className="small" onClick={() => act({ action: 'move', into })}>Move</Btn></div>
      {others.length > 0 && <div className="mem-tool"><Field label="Join into another folder"><select value={join} onChange={(e) => setJoin(e.target.value)}><option value="">Choose a folder</option>{others.map((x) => <option key={x.path} value={x.path}>{x.path}</option>)}</select></Field><Btn className="small" disabled={!join} onClick={doJoin}>Join</Btn></div>}
      {empty && <div><Btn className="small" kind="danger" icon="trash" onClick={remove}>Remove this empty folder</Btn></div>}
    </More>
  )
}

function Changes({ changes }) {
  const [shown, more] = useSome(changes, 8)
  return (
    <Panel title="Recent changes" icon="history">
      {changes.length === 0 && <p className="mem-none">No changes yet.</p>}
      <ul className="rows">{shown.map((c) => (
        <li key={c.id}>
          <span className="grow"><b>{c.summary}</b><small>{WHO[c.actor] ?? c.actor} · {when(c.at)}</small></span>
          {c.undone_at ? <Tag>Undone</Tag> : <Btn className="small" icon="undo" onClick={() => tryTo(() => undoOnly(c.id), 'Put back')}>Undo</Btn>}
        </li>
      ))}</ul>
      {more}
    </Panel>
  )
}

// ---- one page -----------------------------------------------------------------------------------------------------------

function PageSheet({ path, onClose, onOpen }) {
  const res = useResource(`${BASE}/page?path=${enc(path)}`)
  const page = res.data?.page
  if (page) return <PageEditor page={page} links={res.data.links} onClose={onClose} onOpen={onOpen} />
  return <Sheet wide title="Page" sub={path} onClose={onClose}><Wait res={res} /></Sheet>
}

function PageEditor({ page, links, onClose, onOpen }) {
  const start = { title: page.title, summary: page.summary, content: page.content, slot: page.prompt_slot ?? '', short: page.prompt_text ?? '', status: page.status, check_on: page.check_on ?? '' }
  const [f, setF] = useState(start)
  const [where, setWhere] = useState(page.path)
  // a new copy (after a save, a restore or an undo) starts the boxes again from what was saved, without closing the panel
  const version = `${page.id}-${page.updated_at}-${page.path}`
  const [seen, setSeen] = useState(version)
  if (seen !== version) { setSeen(version); setF(start); setWhere(page.path) }
  const [versions, setVersions] = useState(false)
  const [run, busy, err] = useSave()
  const dirty = JSON.stringify(f) !== JSON.stringify(start)
  const set = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e })
  const isPlan = page.path.startsWith('/plans/')
  const body = {
    path: page.path, title: f.title, summary: f.summary, content: f.content, status: f.status, check_on: f.check_on || null,
    prompt_slot: f.slot || null, prompt_text: f.slot ? (f.short.trim() ? f.short : null) : undefined,       // the short version is kept while "always in view" is off
  }
  const save = () => run(async () => said(await send('/page', 'PUT', body)))
  const archive = () => go(() => send('/page/archive', 'POST', { path: page.path }))
  const unarchive = () => go(() => send('/page', 'PUT', { path: page.path, status: 'live' }))
  const remove = async () => {
    if (!(await ask({ title: 'Delete this page?', text: `“${page.title}” leaves the assistant’s notes. Undo, here or under Recent changes, puts it back.`, yes: 'Delete', no: 'Keep it', danger: true }))) return
    go(async () => { const r = await send(`/page?path=${enc(page.path)}`, 'DELETE'); onClose(); return r })
  }
  const move = () => go(async () => { const r = await withForce('/page/move', { from: page.path, to: where }); onOpen(r.page.path); return r })
  return (
    <Sheet wide title={page.title} sub={page.path} onClose={onClose}
      foot={<>
        <Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn>
        {page.status === 'live' ? <Btn icon="shelf" onClick={archive} disabled={dirty}>Archive</Btn> : <Btn icon="undo" onClick={unarchive} disabled={dirty}>Bring back</Btn>}
        <Btn kind="primary" icon="check" busy={busy} disabled={!dirty || !f.title.trim()} onClick={save}>Save</Btn>
      </>}>
      <Form onSave={() => dirty && save()}>
        <Field label="Title"><input type="text" maxLength={120} value={f.title} onChange={set('title')} /></Field>
        <Field label="One line about it" hint="Shown in lists, so the assistant can tell what a page is about without opening it."><input type="text" maxLength={200} value={f.summary} onChange={set('summary')} /></Field>
        <Field label="The page" hint={`Plain text. Put [[another page]] in double brackets to link to it. ${f.content.length.toLocaleString('en-GB')} of 20,000 letters.`}><textarea className="mem-text" maxLength={20000} value={f.content} onChange={set('content')} /></Field>
        <div className="group">
          <h3><Icon name="spark" />Always in view</h3>
          <Seg label="Always in view" value={f.slot} onChange={(v) => setF({ ...f, slot: v })} options={[['', 'No'], ['farm', 'The farm'], ['rules', 'Rules']]} />
          <small className="muted">Pages marked here are read in every chat, so keep them short. Others are opened only when needed.</small>
          {f.slot && <Field label="Short version for every chat" hint={`Leave empty to use the whole page. ${f.short.length.toLocaleString('en-GB')} of 3,000 letters.`}><textarea maxLength={3000} value={f.short} onChange={set('short')} /></Field>}
        </div>
        <div className="group">
          <h3><Icon name="history" />Where it stands</h3>
          <Chips label="Where it stands" value={f.status} onChange={(v) => setF({ ...f, status: v })} options={Object.entries(STATUS)} />
          {isPlan && <Field label="Look at this plan again on"><input type="date" value={f.check_on} onChange={set('check_on')} /></Field>}
        </div>
        <Err msg={err} />
        <button type="submit" hidden />
      </Form>
      {links.length > 0 && (
        <div className="group">
          <h3><Icon name="link" />Links in this page</h3>
          <div className="mem-links">{links.map((l) => (l.path
            ? <button key={l.target} type="button" className="mem-link" onClick={() => onOpen(l.path)}><Icon name="link" />{l.title ?? l.target}</button>
            : <span key={l.target} className="tag" title="No page has this name yet">{l.target}: no page yet</span>))}</div>
          <small className="muted">As last saved.</small>
        </div>
      )}
      <p className="muted">{page.opened_count > 0 ? `The assistant has opened this ${plural(page.opened_count, 'time')}. ` : 'The assistant has not opened this yet. '}Last changed {when(page.updated_at)}.</p>
      <More label="Move or rename this page">
        <div className="mem-tool"><Field label="Where it lives" hint="Folder and name, like /customers/example-cafe. A folder that does not exist is made."><input type="text" maxLength={200} value={where} onChange={(e) => setWhere(e.target.value)} /></Field><Btn className="small" disabled={where.trim() === page.path || !where.trim()} onClick={move}>Move</Btn></div>
      </More>
      <div className="group">
        {versions ? <Versions path={page.path} /> : <Btn icon="history" onClick={() => setVersions(true)}>Show earlier versions</Btn>}
      </div>
    </Sheet>
  )
}

function Versions({ path }) {
  const res = useResource(`${BASE}/versions?path=${enc(path)}`)
  const list = res.data?.versions ?? NONE
  const [seeing, setSeeing] = useState(null)
  return (
    <>
      <h3><Icon name="history" />Earlier versions</h3>
      <Wait res={res} />
      {!res.loading && !res.error && list.length === 0 && <p className="muted">Nothing earlier. A version is kept each time the page changes.</p>}
      <ul className="rows mem-versions">{list.map((v) => (
        <li key={v.id}>
          <span className="grow"><b>{when(v.saved_at)}</b><small>Saved by {WHO[v.saved_by]?.toLowerCase() ?? v.saved_by} · {v.title}</small>
            {seeing === v.id && <pre>{v.content || '(empty)'}{v.truncated ? '\n…' : ''}</pre>}</span>
          <Btn className="small" onClick={() => setSeeing(seeing === v.id ? null : v.id)}>{seeing === v.id ? 'Hide' : 'Look'}</Btn>
          <Btn className="small" icon="undo" onClick={() => go(() => send('/restore', 'POST', { path, version_id: v.id }))}>Restore</Btn>
        </li>
      ))}</ul>
    </>
  )
}

// ---- making new ones ----------------------------------------------------------------------------------------------------

const NEW = '__new'
/** A folder to choose, or the name of a new one. Returns { value, field } where value is the folder path (ending in a slash). */
function FolderPick({ flat, folder, setFolder, fresh, setFresh }) {
  return (
    <>
      <Field label="Folder"><select value={folder} onChange={(e) => setFolder(e.target.value)}>
        {flat.map((x) => <option key={x.path} value={x.path}>{x.path}{x.description ? `: ${x.description}` : ''}</option>)}
        <option value={NEW}>A new folder…</option>
      </select></Field>
      {folder === NEW && <Field label="Name of the new folder" hint="One word or a few, like markets or polytunnel."><input type="text" maxLength={60} value={fresh} onChange={(e) => setFresh(e.target.value)} autoFocus /></Field>}
    </>
  )
}

function NewPage({ flat, preset, onClose, onOpen }) {
  const slot = preset.slot
  const hint = SLOTS.find((s) => s[0] === slot)?.[4]
  const [f, setF] = useState({ title: hint?.title ?? '', summary: '', content: '' })
  const [folder, setFolder] = useState(slot ? '/farm/' : flat[0]?.path ?? NEW)
  const [fresh, setFresh] = useState(slot ? 'farm' : '')
  const [run, busy, err] = useSave()
  const inFolder = folder === NEW ? (slug(fresh) ? `/${slug(fresh)}/` : '') : folder
  const path = inFolder && slug(f.title) ? `${inFolder}${slug(f.title)}` : ''
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = () => run(async () => {
    const there = await api(`${BASE}/page?path=${enc(path)}`)
    if (there.ok) {                                                                // never write over a page that is already there
      if (!slot) throw new Error(`There is already a page called “${there.page.title}” in that folder. Open it from the list instead, or choose another title.`)
      toast('That page is already there. Turn on “Always in view” in it.'); onClose(); onOpen(path); return
    }
    const r = await send('/page', 'PUT', { path, title: f.title, summary: f.summary, content: f.content, prompt_slot: slot ?? null })
    said(r); onClose(); onOpen(r.page.path)
  })
  return (
    <Sheet wide title={slot ? `Write ${slot === 'farm' ? 'about the farm' : 'your rules'}` : 'New page'} sub="One subject per page, written so that someone who was not in the chat would understand it." onClose={onClose}
      foot={<Btn kind="primary" icon="check" busy={busy} disabled={!path || !f.title.trim()} onClick={save}>Save the page</Btn>}>
      <Form onSave={save}>
        <Field label="Title"><input type="text" maxLength={120} value={f.title} onChange={set('title')} autoFocus /></Field>
        {!slot && <FolderPick flat={flat} folder={folder} setFolder={setFolder} fresh={fresh} setFresh={setFresh} />}
        <Field label="One line about it"><input type="text" maxLength={200} value={f.summary} onChange={set('summary')} /></Field>
        <Field label="The page" hint="Plain text. Put [[another page]] in double brackets to link to it."><textarea className="mem-text" maxLength={20000} value={f.content} onChange={set('content')} /></Field>
        {path && <small className="muted">It will be saved as {path}.</small>}
        <Err msg={err} />
        <button type="submit" hidden />
      </Form>
    </Sheet>
  )
}

function NewFolder({ flat, onClose }) {
  const [name, setName] = useState('')
  const [inside, setInside] = useState('/')
  const [about, setAbout] = useState('')
  const [run, busy, err] = useSave()
  const path = slug(name) ? `${inside}${slug(name)}/` : ''
  const save = () => run(async () => { said(await withForce('/folder', { action: 'make', path, description: about })); onClose() })
  return (
    <Sheet title="New folder" sub="A place for pages about one subject. Folders can go inside folders, up to three deep." onClose={onClose}
      foot={<Btn kind="primary" icon="check" busy={busy} disabled={!path} onClick={save}>Make the folder</Btn>}>
      <Form onSave={save}>
        <Field label="Name"><input type="text" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoFocus /></Field>
        <Field label="Inside"><select value={inside} onChange={(e) => setInside(e.target.value)}><option value="/">Top level</option>{flat.map((x) => <option key={x.path} value={x.path}>{x.path}</option>)}</select></Field>
        <Field label="What it is for" hint="One line, shown in the list of folders."><input type="text" maxLength={200} value={about} onChange={(e) => setAbout(e.target.value)} /></Field>
        {path && <small className="muted">It will be {path}</small>}
        <Err msg={err} />
        <button type="submit" hidden />
      </Form>
    </Sheet>
  )
}
