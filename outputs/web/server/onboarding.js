import { Router } from 'express'
import { audit } from './auth/audit.js'
import { noStore, requireAuth } from './auth/middleware.js'
import { HttpError, normEmail, normName, normPhone } from './auth/validate.js'
import { pool, tx } from './db.js'

// One login = one farm. This is the signed-in user's own profile: about them, about their farm, their team list (names only,
// staff do not sign in) and the notes the AI assistant reads. Every query is keyed by the token's user id; nothing accepts
// a user id or farm id from the client.
export const router = Router()
router.use(noStore, requireAuth)

const KINDS = ['owner', 'family', 'employee', 'seasonal', 'volunteer', 'contractor']

/** Optional single-line text: '' / null => null; strips control chars. */
function line(v, field, max) {
  if (v == null || v === '') return null
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text.`)
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim()
  if (t.length > max) throw new HttpError(400, `${field} must be at most ${max} characters.`)
  return t || null
}
/** Optional multi-line text (keeps newlines). Stored and shown as plain text only. */
function para(v, field, max) {
  if (v == null || v === '') return null
  if (typeof v !== 'string') throw new HttpError(400, `${field} must be text.`)
  const t = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  if (t.length > max) throw new HttpError(400, `${field} must be at most ${max} characters.`)
  return t || null
}
const required = (v, field) => { if (!v) throw new HttpError(400, `${field} is required.`); return v }

async function currentUser(req) {
  const { rows: [u] } = await pool.query("select * from users where id=$1 and status='active'", [req.auth.userId])
  if (!u) throw new HttpError(401, 'Invalid or expired token.')
  return u
}
const farmView = (f) => !f ? null : ({
  name: f.name, addressLine1: f.address_line1, addressLine2: f.address_line2, town: f.town, county: f.county,
  postcode: f.postcode, country: f.country, phone: f.phone, website: f.website, farmType: f.farm_type,
  teamSize: f.team_size, about: f.about, aiNotes: f.ai_notes,
  legalName: f.legal_name, email: f.email, vatNumber: f.vat_number, companyNumber: f.company_number,
})

router.get('/', async (req, res) => {
  const u = await currentUser(req)
  const [farm, staff] = await Promise.all([
    pool.query('select * from farm_profile where user_id=$1', [u.id]).then((r) => farmView(r.rows[0])),
    pool.query('select name, job, kind from farm_staff where user_id=$1 order by id', [u.id]).then((r) => r.rows),
  ])
  res.json({
    ok: true, needsOnboarding: !u.onboarded_at,
    me: { displayName: u.display_name, jobTitle: u.job_title, aboutMe: u.about_me, phone: u.phone },
    farm, staff,
  })
})

router.put('/me', async (req, res) => {
  const u = await currentUser(req)
  const b = req.body || {}
  const name = normName(b.displayName)
  if (!name) throw new HttpError(400, 'Please enter your name.')
  const phone = b.phone ? normPhone(b.phone) : ''
  if (phone === null) throw new HttpError(400, 'Please enter a valid phone number.')
  await pool.query('update users set display_name=$2, job_title=$3, about_me=$4, phone=$5 where id=$1',
    [u.id, name, line(b.jobTitle, 'Job title', 80), para(b.aboutMe, 'About you', 4000), phone || null])
  res.json({ ok: true })
})

// Create or update your farm profile.
router.put('/farm', async (req, res) => {
  const u = await currentUser(req)
  const b = req.body || {}
  const phone = b.phone ? normPhone(b.phone) : ''
  if (phone === null) throw new HttpError(400, 'Please enter a valid phone number.')
  let website = line(b.website, 'Website', 200)
  if (website && !/^[a-z][a-z0-9+.-]*:/i.test(website)) website = `https://${website}`          // "mysite.co.uk" -> https://mysite.co.uk
  if (website && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(website)) throw new HttpError(400, 'Website must start with http:// or https://')
  const country = (line(b.country, 'Country', 2) || 'GB').toUpperCase()
  if (!/^[A-Z]{2}$/.test(country)) throw new HttpError(400, 'Country must be a 2-letter code, e.g. GB.')
  const team = b.teamSize === '' || b.teamSize == null ? null : Number(b.teamSize)
  if (team !== null && (!Number.isInteger(team) || team < 0 || team > 1000)) throw new HttpError(400, 'Team size must be a whole number.')
  // What goes on invoices: left as it is when not sent, so a change to the address alone never wipes it.
  const { rows: [was] } = await pool.query('select * from farm_profile where user_id=$1', [u.id])
  const kept = (key, column, parse) => (key in b ? parse(b[key]) : was?.[column] ?? null)
  const email = kept('email', 'email', (x) => {
    if (x == null || x === '') return null
    const e = normEmail(x)
    if (!e) throw new HttpError(400, 'Please enter a valid email address for invoices.')
    return e
  })
  const extra = [
    kept('legalName', 'legal_name', (x) => line(x, 'Business name', 160)), email,
    kept('vatNumber', 'vat_number', (x) => line(x, 'VAT number', 20)), kept('companyNumber', 'company_number', (x) => line(x, 'Company number', 20)),
  ]
  const v = [
    required(line(b.name, 'Farm name', 120), 'Farm name'), required(line(b.addressLine1, 'Address', 120), 'Address'),
    line(b.addressLine2, 'Address line 2', 120), required(line(b.town, 'Town or city', 80), 'Town or city'),
    line(b.county, 'County', 80), line(b.postcode, 'Postcode', 12), country, phone || null, website,
    line(b.farmType, 'What you grow', 200), team, para(b.about, 'About the farm', 2000),
  ]
  const { rows: [farm] } = await pool.query(
    `insert into farm_profile (user_id, name, address_line1, address_line2, town, county, postcode, country, phone, website, farm_type, team_size, about, legal_name, email, vat_number, company_number)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     on conflict (user_id) do update set name=excluded.name, address_line1=excluded.address_line1, address_line2=excluded.address_line2,
       town=excluded.town, county=excluded.county, postcode=excluded.postcode, country=excluded.country, phone=excluded.phone,
       website=excluded.website, farm_type=excluded.farm_type, team_size=excluded.team_size, about=excluded.about,
       legal_name=excluded.legal_name, email=excluded.email, vat_number=excluded.vat_number, company_number=excluded.company_number
     returning *, (xmax = 0) as created`, [u.id, ...v, ...extra])
  await audit(farm.created ? 'farm_created' : 'farm_updated', { req, userId: u.id })
  res.json({ ok: true, farm: farmView(farm) })
})

// The logo, as a data address the page can show and put in a PDF. Only a small JPEG is kept: the browser shrinks and converts
// whatever was picked, and nothing else is accepted here.
const LOGO_PREFIX = 'data:image/jpeg;base64,'
const LOGO_MAX = 200000
router.get('/logo', async (req, res) => {
  const u = await currentUser(req)
  const { rows: [r] } = await pool.query('select image from farm_logo where user_id=$1', [u.id])
  res.json({ ok: true, logo: r ? LOGO_PREFIX + r.image.toString('base64') : null })
})
router.put('/logo', async (req, res) => {
  const u = await currentUser(req)
  const logo = req.body?.logo
  if (logo === null) {
    await pool.query('delete from farm_logo where user_id=$1', [u.id])
    return res.json({ ok: true })
  }
  const bad = () => new HttpError(400, 'That picture could not be used as a logo.')
  if (typeof logo !== 'string' || !logo.startsWith(LOGO_PREFIX)) throw bad()
  const image = Buffer.from(logo.slice(LOGO_PREFIX.length), 'base64')
  if (image.length > LOGO_MAX) throw new HttpError(400, 'That logo is too big. Try a simpler or smaller picture.')
  if (!(image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff && image.at(-2) === 0xff && image.at(-1) === 0xd9)) throw bad()
  await pool.query('insert into farm_logo (user_id, image) values ($1,$2) on conflict (user_id) do update set image=excluded.image', [u.id, image])
  res.json({ ok: true })
})

// Free text the future AI agent will read. Plain text only; never rendered as HTML.
router.put('/farm/notes', async (req, res) => {
  const u = await currentUser(req)
  const { rowCount } = await pool.query('update farm_profile set ai_notes=$2 where user_id=$1', [u.id, para(req.body?.aiNotes, 'Notes', 8000)])
  if (!rowCount) throw new HttpError(400, 'Please add your farm details first.')
  res.json({ ok: true })
})

// Replace the team list (names and jobs only; these people do not sign in).
router.put('/staff', async (req, res) => {
  const u = await currentUser(req)
  const list = req.body?.staff
  if (!Array.isArray(list) || list.length > 100) throw new HttpError(400, 'Team list must have at most 100 people.')
  const rows = list.map((p, i) => {
    const name = normName(p?.name)
    if (!name) throw new HttpError(400, `Person ${i + 1}: please enter a name.`)
    const kind = p?.kind ?? 'employee'
    if (!KINDS.includes(kind)) throw new HttpError(400, `Person ${i + 1}: unknown type.`)
    return [name, line(p?.job, `Person ${i + 1} job`, 80), kind]
  })
  await tx(async (c) => {
    await c.query('delete from farm_staff where user_id=$1', [u.id])
    for (const r of rows) await c.query('insert into farm_staff (user_id, name, job, kind) values ($1,$2,$3,$4)', [u.id, ...r])
  })
  res.json({ ok: true, count: rows.length })
})

router.post('/complete', async (req, res) => {
  const u = await currentUser(req)
  const { rowCount } = await pool.query('select 1 from farm_profile where user_id=$1', [u.id])
  if (!rowCount) throw new HttpError(400, 'Please add your farm details first.')
  if (!u.display_name) throw new HttpError(400, 'Please enter your name.')
  await pool.query('update users set onboarded_at=coalesce(onboarded_at, now()) where id=$1', [u.id])
  await audit('onboarding_completed', { req, userId: u.id })
  res.json({ ok: true })
})
