import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { body, bool, id as idOf, num, oneOf, text } from './input.js'

// Crops = the shared catalogue (user_id null, read-only) plus this user's own custom crops. Row-level security means
// every query here only ever sees those two sets; changing or deleting a catalogue crop simply finds nothing.
export const router = Router()
router.use(scoped)

export const CATEGORIES = ['brassica', 'mustard', 'legume', 'herb', 'root/leaf', 'flower', 'grain/grass', 'shoot', 'mix']
export const ALLERGENS = ['celery', 'gluten', 'crustaceans', 'eggs', 'fish', 'lupin', 'milk', 'molluscs',
  'mustard', 'nuts', 'peanuts', 'sesame', 'soya', 'sulphites']
import { startingFigures } from './starters.js'

const SELECT = `select id, slug, name, crop_group, category, is_mix, allergens, allergen_notes, allergen_verified,
                       seed_sources, notes, (user_id is not null) as is_custom,
                       exists (select 1 from growing_crops g where g.crop_id = crops.id and g.user_id = app_user()) as growing
                  from crops`

router.get('/crops', async (req, res) => {
  const { q, category, group, allergen, custom, growing } = req.query
  const where = []
  const params = []
  const add = (sql, v) => { params.push(v); where.push(sql.replaceAll('$?', `$${params.length}`)) }
  if (typeof q === 'string' && q) add('(name ilike $? or crop_group ilike $?)', `%${q}%`)
  if (typeof category === 'string' && category) add('category = $?', category)
  if (typeof group === 'string' && group) add('crop_group = $?', group)
  if (allergen === 'none') where.push("allergens = '{}'")
  else if (typeof allergen === 'string' && allergen) add('$? = any(allergens)', allergen)
  if (custom === 'true') where.push('user_id is not null')
  if (custom === 'false') where.push('user_id is null')
  if (growing === 'true') where.push('exists (select 1 from growing_crops g where g.crop_id = crops.id and g.user_id = app_user())')
  const { rows } = await req.db.query(`${SELECT} ${where.length ? 'where ' + where.join(' and ') : ''} order by crop_group, name`, params)
  res.json({ ok: true, count: rows.length, crops: rows })
})

const slugify = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'crop'

function cropFields(b, prev = {}) {
  const has = (k) => k in b
  const name = has('name') ? text(b.name, 'Name', 120) : prev.name
  if (!name) throw new HttpError(400, 'Name is required.')
  const group = has('crop_group') ? text(b.crop_group, 'Crop group', 80) : prev.crop_group
  if (!group) throw new HttpError(400, 'Crop group is required, e.g. Radish.')
  const category = has('category') ? oneOf(b.category, CATEGORIES, 'Category') : prev.category
  if (!category) throw new HttpError(400, `Category is required: ${CATEGORIES.join(', ')}.`)
  let allergens = prev.allergens ?? []
  if (has('allergens')) {
    if (!Array.isArray(b.allergens)) throw new HttpError(400, 'Allergens must be a list.')
    allergens = [...new Set(b.allergens.map((a) => oneOf(a, ALLERGENS, 'Allergen')))]
  }
  return {
    name, crop_group: group, category, allergens,
    is_mix: has('is_mix') ? bool(b.is_mix, 'Is a mix') : (prev.is_mix ?? category === 'mix'),
    allergen_notes: has('allergen_notes') ? text(b.allergen_notes, 'Allergen notes', 2000) : prev.allergen_notes ?? null,
    notes: has('notes') ? text(b.notes, 'Notes', 2000) : prev.notes ?? null,
  }
}

// Switch a crop on or off as one you grow. Only these are offered in the app's crop dropdowns; switching one off changes nothing already logged.
router.put('/crops/:id/growing', async (req, res) => {
  const cid = idOf(req.params.id, 'crop')
  const on = bool(body(req).growing, 'Growing')
  const { rowCount } = await req.db.query('select 1 from crops where id = $1', [cid])
  if (!rowCount) throw new HttpError(404, 'Crop not found.')
  await req.db.query(on ? 'insert into growing_crops (user_id, crop_id) values ($1,$2) on conflict do nothing' : 'delete from growing_crops where user_id = $1 and crop_id = $2', [req.auth.userId, cid])
  if (on) await startingFigures(req.db, req.auth.userId, cid)
  res.json({ ok: true, growing: on })
})

// Add your own crop (only you can see it). You made it to grow it, so it is switched on.
router.post('/crops', async (req, res) => {
  const f = cropFields(body(req))
  const base = slugify(f.name)
  for (let n = 1; n <= 6; n++) {
    const slug = n === 1 ? base : `${base}-${n}`
    try {
      const { rows: [c] } = await req.db.query(
        `insert into crops (user_id, slug, name, crop_group, category, is_mix, allergens, allergen_notes, notes)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [req.auth.userId, slug, f.name, f.crop_group, f.category, f.is_mix, f.allergens, f.allergen_notes, f.notes])
      await req.db.query('insert into growing_crops (user_id, crop_id) values ($1,$2) on conflict do nothing', [req.auth.userId, c.id])
      await startingFigures(req.db, req.auth.userId, c.id)
      return res.status(201).json({ ok: true, id: c.id })
    } catch (e) {
      if (e.code !== '23505' || n === 6) throw e              // slug taken by one of your own crops: try the next suffix
    }
  }
})

router.patch('/crops/:id', async (req, res) => {
  const cid = idOf(req.params.id, 'crop')
  await req.db.tx(async (c) => {
    const { rows: [prev] } = await c.query('select * from crops where id = $1 and user_id = $2 for update', [cid, req.auth.userId])
    if (!prev) throw new HttpError(404, 'Crop not found, or it is a catalogue crop (those cannot be changed).')
    const f = cropFields(body(req), prev)
    await c.query(
      `update crops set name=$3, crop_group=$4, category=$5, is_mix=$6, allergens=$7, allergen_notes=$8, notes=$9
        where id=$1 and user_id=$2`,
      [cid, req.auth.userId, f.name, f.crop_group, f.category, f.is_mix, f.allergens, f.allergen_notes, f.notes])
  })
  res.json({ ok: true })
})

// Fails with "still in use" while plantings, recipes, orders etc. refer to the crop.
router.delete('/crops/:id', async (req, res) => {
  const { rowCount } = await req.db.query('delete from crops where id = $1 and user_id = $2', [idOf(req.params.id, 'crop'), req.auth.userId])
  if (!rowCount) throw new HttpError(404, 'Crop not found, or it is a catalogue crop (those cannot be deleted).')
  res.json({ ok: true })
})

// ---- mixes ---------------------------------------------------------------------------------
router.get('/crops/:id/mix', async (req, res) => {
  const cid = idOf(req.params.id, 'crop')
  const { rows: [crop] } = await req.db.query('select id, name, is_mix from crops where id = $1', [cid])
  if (!crop) throw new HttpError(404, 'Crop not found.')
  const { rows } = await req.db.query(
    `select m.component_crop_id as crop_id, c.name, m.share_pct::float8 as share_pct
       from mix_components m join crops c on c.id = m.component_crop_id
      where m.user_id = $1 and m.mix_crop_id = $2 order by m.share_pct desc, c.name`, [req.auth.userId, cid])
  res.json({ ok: true, crop, components: rows, total_pct: rows.reduce((a, r) => a + r.share_pct, 0) })
})

// Replace the whole recipe of a mix: { components: [{ crop_id, share_pct }] }. Parts may add up to 100 or less.
router.put('/crops/:id/mix', async (req, res) => {
  const cid = idOf(req.params.id, 'crop')
  const list = body(req).components
  if (!Array.isArray(list) || list.length > 30) throw new HttpError(400, 'components must be a list of up to 30 crops.')
  const parts = list.map((p, i) => ({
    crop: idOf(p?.crop_id, `crop in row ${i + 1}`),
    pct: num(p?.share_pct, `Share in row ${i + 1}`, { min: 0, max: 100, exclusiveMin: true }),
  }))
  if (parts.some((p) => p.pct === null)) throw new HttpError(400, 'Every component needs a share_pct.')
  await req.db.tx(async (c) => {
    await c.query('delete from mix_components where user_id = $1 and mix_crop_id = $2', [req.auth.userId, cid])
    for (const p of parts) {
      await c.query('insert into mix_components (user_id, mix_crop_id, component_crop_id, share_pct) values ($1,$2,$3,$4)',
        [req.auth.userId, cid, p.crop, p.pct])
    }
  })
  res.json({ ok: true, count: parts.length })
})
