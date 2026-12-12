import { ALLERGENS, CATEGORIES } from '../../../crops.js'
import { inverse } from '../actions.js'
import { bool, choice, list, name, number, object, text } from '../schema.js'
import { created, crudTools, fields, read, references, request, simple, without, write } from './helpers.js'
import { weekday } from './standing.js'

const group = 'crops'
const crop = {
  name: text(), crop_group: text(), category: choice(...CATEGORIES), allergens: list(choice(...ALLERGENS)),
  allergen_notes: text(), notes: text(), is_mix: bool,
}
const guide = {
  seed_g_per_tray: number, soak_hours: number, blackout_days: number, days_to_harvest: number,
  medium: text(), notes: text(), est_yield_g_per_tray: number, sow_day: weekday,
}
const cropId = (a, ctx) => ctx.resolve.pick('crop', a.crop)
const findCrop = async (key, ctx) => (await ctx.get('/api/crops')).crops.find(({ id }) => id === key)
const guideWrite = (tool, method, summary, keywords) => write(group, tool, method, '/guide/:cropId', summary, keywords,
  object({ crop: name, ...guide }, ['crop']), async (a, ctx) => {
    const id = await cropId(a, ctx)
    const { guide: rows } = await ctx.get('/api/guide')
    const before = rows.find((row) => row.crop_id === id)
    const body = without(a, 'crop')
    if (!Object.keys(body).length) throw new Error('Which growing details should change?')
    return { ...request(method, `/guide/${id}`, body), before: before && fields(before, Object.keys(guide)) }
  }, (r, a) => r.deleted ? `Cleared the growing guide for ${a.crop}.` : `Saved the growing guide for ${a.crop}.`,
  { undo: (_r, _a, p) => p.before ? inverse('PUT', p.path, p.before) : inverse('DELETE', p.path) })

export default [
  read(group, 'list_crops', '/crops', 'List the crop catalogue and the farm’s crops.',
    ['list crop catalogue', 'which crops are available', 'all crop varieties', 'show catalogue cropping'],
    object({ q: text(), category: choice(...CATEGORIES), group: text(), allergen: choice('none', ...ALLERGENS), custom: bool, growing: bool })),
  simple(group, 'add_crop', 'POST', '/crops', 'Add a custom crop to grow.',
    ['add a crop', 'new crop variety', 'add custom microgreen', 'create own crop'],
    object(crop, ['name', 'crop_group', 'category']), (_r, a) => `Added the crop ${a.name}.`, undefined, { undo: created }),
  write(group, 'edit_crop', 'PATCH', '/crops/:id', 'Change a custom crop’s details.',
    ['edit crop details', 'rename custom crop', 'change crop allergens', 'correct crop category'],
    object({ crop: name, ...crop }, ['crop']), async (a, ctx) => {
      const id = await cropId(a, ctx)
      const body = without(a, 'crop')
      const old = await findCrop(id, ctx)
      return { ...request('PATCH', `/crops/${id}`, body), before: fields(old, Object.keys(body)) }
    }, (_r, a) => `Updated the details for ${a.crop}.`, { undo: (_r, _a, p) => inverse('PATCH', p.path, p.before) }),
  write(group, 'set_crop_growing', 'PUT', '/crops/:id/growing', 'Switch whether a crop is grown on the farm.',
    ['start growing crop', 'switch crop on', 'stop growing crop', 'turn off a crop'],
    object({ crop: name, growing: bool }, ['crop', 'growing']), async (a, ctx) => {
      const id = await cropId(a, ctx)
      const old = await findCrop(id, ctx)
      return { ...request('PUT', `/crops/${id}/growing`, { growing: a.growing }), before: { growing: old.growing } }
    }, (_r, a) => a.growing ? `Added ${a.crop} to the crops you grow.` : `Switched ${a.crop} off in the growing list.`,
    { undo: (_r, _a, p) => inverse('PUT', p.path, p.before) }),
  read(group, 'get_crop_mix', '/crops/:id/mix', 'See crops and percentages in a crop mix.',
    ['crop mix recipe', 'split percentages of crop mix', 'what is in this crop blend', 'mix component shares'],
    object({ crop: name }, ['crop']), async (a, ctx) => ({ path: `/crops/${await cropId(a, ctx)}/mix` })),
  write(group, 'set_crop_mix', 'PUT', '/crops/:id/mix', 'Set the crops and percentages in a crop mix.',
    ['set crop mix', 'change blend percentages', 'set mix shares', 'replace crop mix ingredients'],
    object({ crop: name, components: list(object({ crop: name, share_pct: number }, ['crop', 'share_pct']), { maxItems: 30 }) }, ['crop', 'components']),
    async (a, ctx) => {
      const path = `/crops/${await cropId(a, ctx)}/mix`
      const { components } = await ctx.get(`/api${path}`)
      return {
        ...request('PUT', path, { components: await Promise.all(a.components.map((row) => references(row, ctx, { crop: 'crop' }))) }),
        before: { components: components.map((row) => fields(row, ['crop_id', 'share_pct'])) },
      }
    }, (_r, a) => `Updated the mix for ${a.crop}.`, { undo: (_r, _a, p) => inverse('PUT', p.path, p.before) }),
  read(group, 'get_guide', '/guide', 'Read the recorded growing guide for crops.',
    ['read growing guide', 'sowing and blackout guidance', 'growing guide entries', 'crop guide list'], object({ crop: name }),
    ({ crop }) => ({ select: async (data) => crop == null ? data : { guide: data.guide.filter((row) => String(row.crop_id) === String(crop) || row.name.toLowerCase().includes(String(crop).toLowerCase())) } })),
  guideWrite('save_guide_entry', 'PUT', 'Replace the growing guide entry for a crop.',
    ['replace growing guide', 'save new guide entry', 'set complete growing recipe', 'write growing instructions']),
  guideWrite('edit_guide_entry', 'PATCH', 'Change selected fields in a crop’s growing guide.',
    ['edit growing guide', 'change how many days to harvest', 'change crop soak hours', 'set this crop sowing weekday']),
  ...[
    ['delete_crop', '/crops/:id', '/crops', 'custom crop', ['delete a crop', 'remove custom crop', 'erase a crop variety', 'delete crop record']],
    ['delete_guide_entry', '/guide/:cropId', '/guide', 'growing guide', ['delete guide entry', 'remove crop growing guide', 'clear this planting guide', 'erase growing instructions']],
  ].map(([nameOf, route, base, label, words]) => write(group, nameOf, 'DELETE', route, `Permanently delete a ${label}.`, words,
    object({ crop: name }, ['crop']), async (a, ctx) => request('DELETE', `${base}/${await cropId(a, ctx)}`),
    (_r, a) => `Deleted the ${label} for ${a.crop}.`, { ask_first: true, confirm: (a) => `Permanently delete the ${label} for ${a.crop}.` })),
  ...crudTools({
    group, path: '/pack-weights', names: ['list_pack_weights', 'add_pack_weight', 'edit_pack_weight', 'delete_pack_weight'], label: 'pack weight',
    keywords: [['grams per punnet', 'list crop pack sizes'], ['add grams per punnet', 'new crop pack weight'],
      ['change grams per punnet', 'edit weight of a crop pack'], ['delete crop pack size', 'remove grams per pack']],
    properties: { crop: name, unit: text(), grams: number }, required: ['crop', 'grams'], filters: { crop: name },
    map: (a, ctx) => references(a, ctx, { crop: 'crop' }),
  }),
]
