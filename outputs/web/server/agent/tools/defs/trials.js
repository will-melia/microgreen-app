import { choice, date, id, name, number, object, text } from '../schema.js'
import { crudTools, read, references } from './helpers.js'

const group = 'trials'
const status = choice('planned', 'running', 'finished', 'abandoned')
export default [
  ...crudTools({
    group, path: '/experiments', names: ['list_trials', 'add_trial', 'edit_trial', 'delete_trial'], label: 'growing trial',
    keywords: [['list experiments', 'all trial records'], ['start an experiment', 'new growing trial'],
      ['record trial conclusion', 'mark experiment finished'], ['remove a whole experiment', 'erase growing trial']],
    properties: { title: text(), variable: text(), hypothesis: text(), crop: name, status, started_on: date, ended_on: date, conclusion: text() },
    required: ['title', 'variable'], filters: { status, crop: name }, map: (a, ctx) => references(a, ctx, { crop: 'crop' }),
  }),
  ...crudTools({
    group, path: '/experiment-trays', names: ['list_trial_trays', 'add_trial_tray', 'edit_trial_tray', 'delete_trial_tray'], label: 'trial tray',
    keywords: [['list experimental trays', 'trays by trial variant'], ['add control tray', 'new experiment variant'],
      ['edit experiment tray yield', 'change trial variant weight'], ['remove experiment tray', 'delete a trial variant row']],
    properties: { experiment_id: id, variant: text(), planting_id: id, trays: { ...id, maximum: 10000 }, yield_g: number, notes: text() },
    required: ['experiment_id', 'variant', 'trays'], filters: { experiment_id: id },
  }),
  read(group, 'get_trial_results', '/experiments/:id/results', 'Compare the variants and yields in one growing trial.',
    ['trial results', 'compare experiment variants', 'grams by trial variant', 'which trial variant worked'],
    object({ id }, ['id']), ({ id }) => ({ path: `/experiments/${id}/results` })),
]
