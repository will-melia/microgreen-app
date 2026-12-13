import { inverse } from '../actions.js'
import { bool, choice, date, id, name, number, object, text } from '../schema.js'
import { created, fields, read, references, request, simple, without, write } from './helpers.js'

const group = 'seed'
const settings = {
  batch_ref: text('The supplier’s batch (lot) number printed on the seed bag, needed for environmental health. Ask for it, never make one up. A second bag with the same number gets " (2)" after it.'), crop: name, crop_name: text(), variety: text(), supplier: text(), product_url: text(), purchased_on: date,
  bought_g: number, cost: number, tracking: choice('waiting', 'tracking', 'ignored'), purchase_id: id, start_used_on: date, end_used_on: date,
  seed_g_per_tray: number, used_before_g: number, notes: text(), record_purchase: bool,
}
const bagPath = async (a, ctx) => `/seed-batches/${await ctx.resolve.pick('seed bag', a.bag)}`
const bagFields = async (a, ctx) => {
  const mapped = await references(a, ctx, { crop: 'crop' })
  if (a.crop != null && !mapped.crop_name) mapped.crop_name = (await ctx.get('/api/crops')).crops.find((row) => row.id === mapped.crop_id)?.name
  return mapped
}
export default [
  read(group, 'list_seed_bags', '/seed-batches', 'List all seed batches, including previous weighings.',
    ['list seed batches', 'all seed bags', 'seed weighing history', 'which bags bought']),
  simple(group, 'add_seed_bag', 'POST', '/seed-batches', 'Add a seed bag and optionally record its purchase.',
    ['add seed bag', 'bought a bag of seed', 'new seed batch', 'log bag of seeds', 'seed batch number'],
    object(settings, ['batch_ref']), (_r, a) => `Added seed bag ${a.batch_ref}.`, bagFields,
    { undo: (r, a, p) => a.record_purchase ? null : created(r, a, p) }),
  write(group, 'edit_seed_bag', 'PATCH', '/seed-batches/:id', 'Update the details or tracking of a seed bag.',
    ['edit seed bag', 'open seed bag for tracking', 'correct bag weight bought', 'change seed supplier on bag'],
    object({ bag: name, ...settings }, ['bag']), async (a, ctx) => {
      const path = await bagPath(a, ctx)
      const body = await bagFields(without(a, 'bag'), ctx)
      const { batches } = await ctx.get('/api/seed-batches')
      const row = batches.find(({ id }) => path.endsWith(`/${id}`))
      const before = fields({ ...row, start_used_on: row.start_override, end_used_on: row.end_override }, Object.keys(body))
      return { ...request('PATCH', path, body), before }
    }, (_r, a) => `Updated seed bag ${a.bag}.`, { undo: (_r, a, p) => !a.record_purchase && Object.keys(p.before).length ? inverse('PATCH', p.path, p.before) : null }),
  write(group, 'weigh_seed_bag', 'POST', '/seed-batches/:id/weigh', 'Record what the scales show for an open seed bag.',
    ['weighed the seed bag', 'grams of seed left on scales', 'log seed weight', 'check actual seed left'],
    object({ bag: name, grams: { ...number, minimum: 0 }, reason: text() }, ['bag', 'grams']),
    async (a, ctx) => request('POST', `${await bagPath(a, ctx)}/weigh`, { ...without(a, 'bag'), key: ctx.key }),
    (r, a) => `Recorded ${r.left_g} g left in seed bag ${a.bag}.`,
    { undo: (r, a, p) => r.weighing_id ? inverse('DELETE', `${p.path.replace(/\/weigh$/, '')}/weighings/${r.weighing_id}`) : null }),
  simple(group, 'record_seed_purchases', 'POST', '/seed-batches/record-purchases', 'Record purchases for seed bags that have a price, weight and date.',
    ['record old seed purchases', 'add seed bags into costs', 'backfill seed purchases', 'turn seed bags into purchases'],
    object({}), (r) => `Recorded ${r.count} seed purchases.`),
  write(group, 'delete_weighing', 'DELETE', '/seed-batches/:id/weighings/:wid', 'Permanently remove a seed weighing.',
    ['delete seed weighing', 'remove scale reading', 'erase a seed weight', 'delete incorrect weigh-in'],
    object({ bag: name, weighing_id: id }, ['bag', 'weighing_id']),
    async (a, ctx) => request('DELETE', `${await bagPath(a, ctx)}/weighings/${a.weighing_id}`), 'Deleted the seed weighing.',
    { ask_first: true, confirm: (a) => `Permanently delete weighing ${a.weighing_id} for seed bag ${a.bag}.` }),
  write(group, 'delete_seed_bag', 'DELETE', '/seed-batches/:id', 'Permanently delete a seed bag.',
    ['delete seed bag', 'remove seed batch', 'erase bag record', 'delete duplicate seed sack'],
    object({ bag: name }, ['bag']), async (a, ctx) => request('DELETE', await bagPath(a, ctx)), 'Deleted the seed bag.',
    { ask_first: true, confirm: (a) => `Permanently delete seed bag ${a.bag}. Anything sown from it loses its batch number in the seed record.` }),
]
