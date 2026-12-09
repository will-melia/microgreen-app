import { Router } from 'express'
import { scoped } from './auth/middleware.js'
import { HttpError } from './auth/validate.js'
import { f, id as idOf } from './input.js'
import { crud } from './crud.js'

// Experiments (plan step 15): change one thing, compare trays, write down what you learned. Per user (req.db).
export const router = Router()
router.use(scoped)

crud(router, '/experiments', {
  table: 'experiments', order: 'started_on desc, id desc', filters: ['status', 'crop_id'],
  fields: {
    title: f.text('Title', 120).req, variable: f.text('What you changed', 200).req, hypothesis: f.text('Hypothesis', 2000),
    crop_id: f.id('Crop'), status: f.oneOf('Status', ['planned', 'running', 'finished', 'abandoned']),
    started_on: f.date('Started on'), ended_on: f.date('Ended on'), conclusion: f.text('Conclusion', 4000),
  },
})

crud(router, '/experiment-trays', {
  table: 'experiment_trays', order: 'experiment_id, variant, id', filters: ['experiment_id'],
  fields: {
    experiment_id: f.id('Experiment').req, variant: f.text('Variant', 80).req, planting_id: f.id('Planting'),
    trays: f.int('Trays', { min: 1, max: 10000 }).req, yield_g: f.num('Yield (g)', { max: 1e7 }), notes: f.text('Notes', 2000),
  },
})

// Results per variant: trays, grams and grams per tray, so the arms can be compared side by side.
router.get('/experiments/:id/results', async (req, res) => {
  const eid = idOf(req.params.id, 'experiment')
  const { rows: [e] } = await req.db.query('select id, title, variable, status, conclusion from experiments where id = $1 and user_id = $2', [eid, req.auth.userId])
  if (!e) throw new HttpError(404, 'Experiment not found.')
  const { rows } = await req.db.query(
    `select variant, sum(trays)::int as trays, count(*) filter (where yield_g is not null)::int as harvested_rows,
            sum(yield_g)::float8 as yield_g,
            (sum(yield_g) filter (where yield_g is not null) / nullif(sum(trays) filter (where yield_g is not null), 0))::float8 as yield_g_per_tray
       from experiment_trays where user_id = $1 and experiment_id = $2 group by variant order by variant`, [req.auth.userId, eid])
  res.json({ ok: true, experiment: e, variants: rows })
})
