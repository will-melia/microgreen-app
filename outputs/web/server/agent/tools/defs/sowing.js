import { native, inverse } from '../actions.js'
import { bool, choice, date, id, list, name, number, object, text } from '../schema.js'
import { fields, read, references, request, simple, write, byId } from './helpers.js'

const group = 'sowing'
const trays = { type: 'integer', minimum: 1, maximum: 100000 }
const viaName = (a, ctx) => references(a, ctx, { crop: 'crop', seed_batch: 'seed bag' })
const sowGroup = { trays, label: text(), seed_g_per_tray: number, seed_batch: name, medium: text(), notes: text() }
const planting = { planting_id: id, crop: name, sown_on: date }
const harvest = { trays, yield_g: number, weighed_trays: { type: 'integer', minimum: 0 }, tray_weights: list(number), notes: text() }
const loss = { trays, reason: choice('mould', 'damping_off', 'pests', 'dried_out', 'poor_germination', 'contamination', 'overgrown', 'unsold', 'other'), notes: text() }
const targetIds = async (a, ctx) => a.planting_ids ?? [await ctx.resolve.planting(a)]
const target = { ...planting, planting_ids: list(id, { minItems: 1, maxItems: 200 }), on: date, expect_remaining: { type: 'integer', minimum: 0 } }
const resolvePlanting = (a, ctx) => ctx.resolve.planting(a)
const outcome = (a, ctx, targets, fields) => ({ key: ctx.key, planting_ids: targets, on: a.on, expect_remaining: a.expect_remaining, ...fields })

function growRead(tool, path, summary, keywords) {
  return read(group, tool, path, summary, keywords, object({ crop: name, from: date, to: date }), async ({ crop, from, to }, ctx) => ({
    select: async (data) => {
      const cropId = crop == null ? null : await ctx.resolve.pick('crop', crop)
      const dateKey = { '/plantings': 'sown_on', '/harvests': 'harvested_on', '/discards': 'discarded_on' }[path]
      const rows = data[path.slice(1)] ?? []
      const items = rows.filter((row) => (!cropId || row.crop_id === cropId) && (!from || row[dateKey] >= from) && (!to || row[dateKey] <= to))
      return { items, count: items.length }
    },
  }))
}

function editRecord(tool, path, summary, keywords, args, validate = (body) => body) {
  return write(group, tool, 'PATCH', `/${path}/:id`, summary, keywords, object({ id, ...args }, ['id']), async ({ id: key, ...updates }, ctx) => {
    const body = await validate(updates, ctx)
    const result = await ctx.get(`/api/${path}`)
    const row = result[path].find(({ id }) => id === key)
    if (!row) throw new Error('That record could not be found.')
    return { ...request('PATCH', `/${path}/${key}`, body), before: fields(row, Object.keys(body)) }
  }, 'Updated the growing record.', { undo: (_r, _a, p) => Object.keys(p.before).length ? inverse('PATCH', p.path, p.before) : null })
}

export default [
  growRead('list_plantings', '/plantings', 'List individual sowing records.', ['sowing records', 'list sowing batches', 'all planting records', 'past trays sown']),
  growRead('list_harvests', '/harvests', 'List individual harvest records.', ['harvest records', 'list weights cut', 'past cut records', 'individual harvest weights']),
  growRead('list_losses', '/discards', 'List recorded tray losses.', ['discard records', 'list trays thrown away', 'loss log', 'recorded waste']),
  read(group, 'get_yield_report', '/yield', 'See recorded grams per tray and other growing results.', ['yield report', 'grams per tray', 'average crop yield', 'crop weight averages']),
  simple(group, 'sow_trays', 'POST', '/sow', 'Record trays of one or more crops sown today or on a past date.',
    ['planted', 'sowed', 'seeded', 'log sowing', 'new trays', 'started trays', 'plant trays', 'sown today', 'log a planting record'],
    object({ on: date, rows: list(object({
      crop: name, trays, seed_g_per_tray: number, seed_batch: name, medium: text(), notes: text(),
      expect_sown: { type: 'integer', minimum: 0 },
      groups: list(object(sowGroup, ['trays']), { minItems: 1, maxItems: 12 }),
      trial: object({ title: text(), variable: text() }),
    }, ['crop']), { minItems: 1, maxItems: 60 }) }, ['rows']),
    (result, a, prepared, ctx) => `Sowed ${result.trays} tray${result.trays === 1 ? '' : 's'} of ${a.rows.map(({ crop }) => crop).join(', ')} ${a.on && a.on !== ctx.today ? `on ${a.on}` : 'today'}.${result.trials?.length ? ' Started a trial.' : ''}`,
    async ({ on, rows }, ctx) => ({
      key: ctx.key, on,
      rows: await Promise.all(rows.map(async ({ crop, groups, trial, expect_sown, ...single }) => ({
        crop_id: await ctx.resolve.pick('crop', crop), trial: trial && { ...trial, one_way: true }, expect_sown,
        groups: await Promise.all((groups ?? [single]).map((entry) => viaName(entry, ctx))),
      }))),
    }), { undo: native, example: { rows: [{ crop: 'Radish', trays: 6 }] } }),
  simple(group, 'change_sow_amount', 'POST', '/sow-changes', 'Change the number of trays on a planned sowing.',
    ['change planned sowing', 'fewer trays planned', 'remove crop from sow plan', 'increase trays to sow'],
    object({ crop: name, days: list(date, { minItems: 1, maxItems: 14 }), trays: { oneOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }] } }, ['crop', 'days', 'trays']),
    'Changed the planned sowing amount.', async (a, ctx) => ({ changes: [await viaName(a, ctx)] })),
  simple(group, 'record_harvest', 'POST', '/trays/outcome', 'Record full trays cut, optionally with weights and losses.',
    ['log harvest', 'harvested trays', 'weighed the cut', 'record trays cut', 'cut a full tray'],
    object({ ...target, harvest: object(harvest, ['trays']), losses: list(object(loss, ['trays', 'reason']), { maxItems: 10 }) }, ['harvest']),
    (_r, a) => `Recorded ${a.harvest.trays} harvested tray${a.harvest.trays === 1 ? '' : 's'}.`,
    async (a, ctx) => outcome(a, ctx, await targetIds(a, ctx), { harvest: a.harvest, losses: a.losses }), { undo: native }),
  simple(group, 'cut_part_tray', 'POST', '/trays/outcome', 'Record grams cut from a tray that stays on the shelf.',
    ['snipped some', 'part tray cut', 'took a few grams', 'partial crop cut', 'trimmed some greens'],
    object({ ...planting, on: date, grams: { ...number, minimum: 0.01 } }, ['grams']), (_r, a) => `Recorded ${a.grams} g cut from a tray.`,
    async (a, ctx) => {
      const planting_id = await resolvePlanting(a, ctx)
      return outcome(a, ctx, [planting_id], { snips: [{ planting_id, grams: a.grams }] })
    }, { undo: native }),
  simple(group, 'record_loss', 'POST', '/trays/outcome', 'Record trays lost, spoiled or thrown away.',
    ['threw away trays', 'lost trays', 'mouldy trays', 'log loss', 'discard trays', 'wasted trays'],
    object({ ...target, ...loss }, ['trays', 'reason']), (r, a) => `Recorded ${a.trays} lost tray${a.trays === 1 ? '' : 's'}.${(r.stopped ?? []).map((t) => ` Stopped the trial "${t.title}".`).join('')}`,
    async (a, ctx) => outcome(a, ctx, await targetIds(a, ctx), { losses: [{ trays: a.trays, reason: a.reason, notes: a.notes }] }),
    { undo: native }),
  simple(group, 'add_harvest_record', 'POST', '/harvests', 'Add a standalone harvest entry to growing history.',
    ['add history harvest entry', 'standalone harvest record', 'add old harvest entry', 'direct harvest history entry'],
    object({ ...target, ...harvest }, ['trays']), 'Added the harvest record.',
    async (a, ctx) => ({ planting_ids: await targetIds(a, ctx), harvested_on: a.on, trays: a.trays, yield_g: a.yield_g, weighed_trays: a.weighed_trays, tray_weights: a.tray_weights, notes: a.notes }),
    { undo: (r) => !r.ids?.length && r.id ? inverse('DELETE', `/api/harvests/${r.id}`) : null }),
  simple(group, 'add_loss_record', 'POST', '/discards', 'Add a standalone discard entry for one sowing.',
    ['standalone discard entry', 'add waste history entry', 'individual loss record', 'direct discard history'],
    object({ ...planting, ...loss, discarded_on: date }, ['trays', 'reason', 'discarded_on']), 'Added the loss record.',
    async (a, ctx) => ({ planting_id: await resolvePlanting(a, ctx), discarded_on: a.discarded_on, trays: a.trays, reason: a.reason, notes: a.notes }), { undo: (r) => r.id ? inverse('DELETE', `/api/discards/${r.id}`) : null }),
  editRecord('edit_planting', 'plantings', 'Correct a sowing entry.', ['edit planting', 'correct sown date', 'fix tray count sown', 'change sowing notes'],
    { trays, seed_g_per_tray: number, seed_batch: name, medium: text(), notes: text(), sown_on: date, auto_harvest: bool }, viaName),
  editRecord('edit_harvest', 'harvests', 'Correct a harvest entry.', ['edit harvest', 'correct harvest weight', 'fix trays harvested', 'change cut date'],
    { ...harvest, harvested_on: date }),
  editRecord('edit_loss', 'discards', 'Correct a loss entry.', ['edit loss', 'fix discard reason', 'correct waste count', 'change loss date'],
    { ...loss, discarded_on: date }),
  write(group, 'mark_loss_checked', 'POST', '/discards/:id/checked', 'Mark a loss as checked.',
    ['check loss', 'verified discarded trays', 'mark waste reviewed', 'acknowledge loss'], object({ id, note: text() }, ['id']),
    ({ id: key, note }) => request('POST', `/discards/${key}/checked`, { note }), 'Marked the loss as checked.'),
  ...[
    ['planting', 'plantings', ['delete planting', 'remove sowing record', 'erase batch', 'delete sown trays']],
    ['harvest', 'harvests', ['delete harvest', 'remove cut entry', 'erase harvest history', 'delete the harvest row']],
    ['loss', 'discards', ['delete loss', 'remove discard entry', 'erase waste record', 'delete loss row']],
  ].map(([tool, path, words]) => byId(group, `delete_${tool}`, 'DELETE', `/${path}`, `Permanently delete a ${tool} entry.`, words, {},
    `Deleted the ${tool} entry.`, { ask_first: true, confirm: ({ id: key }) => `Permanently delete ${tool} record ${key}.` })),
  simple(group, 'add_planting_record', 'POST', '/plantings', 'Add a single sowing record to the growing log.',
    ['standalone planting entry', 'add a sowing record directly', 'add one planting history row', 'single sowing log entry'],
    object({ crop: name, ...sowGroup, sown_on: date }, ['crop', 'trays']), 'Added the sowing record.', viaName,
    { specialist: true, undo: (result) => result.id && !result.merged ? inverse('DELETE', `/api/plantings/${result.id}`) : null }),
]
