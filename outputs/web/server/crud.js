// A small helper that turns a table description into list / get / create / change / delete routes.
//
//   crud(router, '/customers', { table: 'customers', fields: { name: f.text('Name', 120).req, ... }, order: 'name' })
//
// GET    /customers          list (optional ?col=value filters for the columns named in `filters`)
// GET    /customers/:id      one row
// POST   /customers          create (required fields must be present; omitted optional fields use the column default)
// PATCH  /customers/:id      change only the fields sent
// DELETE /customers/:id      delete
//
// Every query runs through req.db (row-level security as the signed-in user) and also names user_id explicitly.
// Rows come back as JSON straight from Postgres, so dates are 'YYYY-MM-DD' and numbers are numbers.
import { body, id as idOf } from './input.js'
import { HttpError } from './auth/validate.js'

const ident = (s) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`bad identifier ${s}`)
  return s
}

export function parseFields(fields, b, { partial }) {
  const out = {}
  for (const [key, fd] of Object.entries(fields)) {
    if (partial && !(key in b)) continue
    if (!partial && !(key in b) && !fd.required) continue
    const v = fd.parse(b[key])
    if (fd.required && v == null) throw new HttpError(400, `${fd.label} is required.`)
    out[key] = v
  }
  return out
}

export function crud(router, path, { table, fields, order = 'id', filters = [], list = true }) {
  ident(table)
  Object.keys(fields).forEach(ident)
  const orderBy = order.split(',').map((o) => { const [c, d] = o.trim().split(/\s+/); return `t.${ident(c)}${d === 'desc' ? ' desc' : ''}` }).join(', ')
  const row = `select to_jsonb(t) as j from ${table} t`

  if (list) router.get(path, async (req, res) => {
    const where = ['t.user_id = $1']
    const params = [req.auth.userId]
    for (const col of filters) {
      const v = req.query[col]
      if (typeof v === 'string' && v !== '') {
        if (!/^\d{1,15}$/.test(v) && !/^\d{4}-\d{2}-\d{2}$/.test(v) && !/^[\w -]{1,60}$/.test(v)) throw new HttpError(400, `Invalid ${col}.`)
        params.push(v)
        where.push(`t.${ident(col)}::text = $${params.length}`)
      }
    }
    const { rows } = await req.db.query(`${row} where ${where.join(' and ')} order by ${orderBy}`, params)
    res.json({ ok: true, count: rows.length, items: rows.map((r) => r.j) })
  })

  router.get(`${path}/:id`, async (req, res) => {
    const { rows: [r] } = await req.db.query(`${row} where t.id = $1 and t.user_id = $2`, [idOf(req.params.id), req.auth.userId])
    if (!r) throw new HttpError(404, 'Not found.')
    res.json({ ok: true, item: r.j })
  })

  router.post(path, async (req, res) => {
    const v = parseFields(fields, body(req), { partial: false })
    const cols = Object.keys(v)
    const { rows: [r] } = await req.db.query(
      `insert into ${table} (user_id${cols.map((c) => `, ${c}`).join('')})
       values ($1${cols.map((_, i) => `, $${i + 2}`).join('')})
       returning to_jsonb(${table}) as j`,
      [req.auth.userId, ...cols.map((c) => v[c])])
    res.status(201).json({ ok: true, id: r.j.id, item: r.j })
  })

  router.patch(`${path}/:id`, async (req, res) => {
    const v = parseFields(fields, body(req), { partial: true })
    const cols = Object.keys(v)
    if (!cols.length) throw new HttpError(400, 'Nothing to change.')
    const { rows: [r] } = await req.db.query(
      `update ${table} set ${cols.map((c, i) => `${c} = $${i + 3}`).join(', ')}
        where id = $1 and user_id = $2
        returning to_jsonb(${table}) as j`,
      [idOf(req.params.id), req.auth.userId, ...cols.map((c) => v[c])])
    if (!r) throw new HttpError(404, 'Not found.')
    res.json({ ok: true, item: r.j })
  })

  router.delete(`${path}/:id`, async (req, res) => {
    const { rowCount } = await req.db.query(`delete from ${table} where id = $1 and user_id = $2`, [idOf(req.params.id), req.auth.userId])
    if (!rowCount) throw new HttpError(404, 'Not found.')
    res.json({ ok: true })
  })
}
