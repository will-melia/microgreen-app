// The planting forecast: orders expected but not placed. Changing one never writes a real order.
// The assistant reaches it through the same routes as the page; a forecast absence has no route, so it uses the forecast's own handler.
import { runForecastTool } from '../../../planting-forecast/agent.js'
import { inverse } from '../actions.js'
import { date, name, object } from '../schema.js'
import { read, request, write } from './helpers.js'

const group = 'today'
const named = (row) => ({ id: row.id, name: row.name })
const quantity = { oneOf: [{ type: 'integer', minimum: 0, maximum: 100000 }, { type: 'null' }], description: 'Units expected. 0 = it will not happen, null = back to the forecast’s own figure.' }

export default [
  {
    ...read(group, 'get_expected_orders', '/planting-forecast', 'See the planting forecast: orders expected but not placed yet, and whether predicting is on.',
      ['expected orders', 'predicted orders', 'planting forecast', 'irregular customers demand']),
    call: () => ({
      method: 'GET', path: '/api/planting-forecast',
      select: ({ forecast, settings }) => ({
        settings, state: forecast.state, last_updated: forecast.last_updated, through: forecast.through,
        predictions: forecast.rows, customers: (forecast.customers ?? []).map(named), products: (forecast.products ?? []).map(named),
      }),
    }),
  },
  write(group, 'change_expected_order', 'PUT', '/planting-forecast/prediction', 'Change or add an expected order in the planting forecast. Never writes a real order.',
    ['change expected order', 'edit a prediction', 'they will probably want', 'not expecting that order'],
    object({ customer: name, product: name, delivery_date: date, qty: quantity }, ['customer', 'product', 'delivery_date', 'qty']),
    async ({ customer, product, delivery_date, qty }, ctx) => {
      const customer_id = await ctx.resolve.pick('customer', customer), product_id = await ctx.resolve.pick('product', product)
      const { rows: [old] } = await ctx.db.query(
        'select qty from planting_forecast_edits where user_id = app_user() and customer_id = $1 and product_id = $2 and delivery_date = $3',
        [customer_id, product_id, delivery_date])
      const body = { customer_id, product_id, delivery_date, qty }
      return { ...request('PUT', '/planting-forecast/prediction', body), before: { ...body, qty: old?.qty ?? null } }
    }, 'Updated the planting forecast. No order was changed.',
    { undo: (_result, _args, prepared) => inverse('PUT', prepared.path, prepared.before) }),
  write(group, 'refresh_expected_orders', 'POST', '/planting-forecast/refresh', 'Work the planting forecast out again now.',
    ['refresh the forecast', 'update predictions now', 'recalculate expected orders', 'rerun planting forecast'], object({}),
    () => request('POST', '/planting-forecast/refresh', { manual: true }),
    (result) => ({
      off: 'Predict orders is off in Setup, so nothing was worked out.',
      updating: 'The forecast is already updating.',
      unavailable: 'The forecast could not be updated just now.',
    })[result.state] ?? 'Updated the planting forecast.'),
  {
    group, name: 'set_forecast_absence', kind: 'write', covers: [],
    summary: 'Tell the planting forecast a customer will be away, so it expects nothing from them. Real orders are not changed; to stop those, book a customer holiday.',
    keywords: ['forecast absence', 'do not expect orders while away', 'stop predicting for a customer', 'remind the forecast they are away'],
    args: object({ customer: name, first_day: date, last_day: date }, ['customer', 'first_day', 'last_day']),
    run: async (args, ctx) => {
      const result = await runForecastTool(ctx.db, ctx.db.userId, ctx.today, 'set_forecast_absence', { ...args, customer: String(args.customer) })
      return result.ok ? result : { ok: false, error: [result.error, result.matches?.join(', ')].filter(Boolean).join(' ') }
    },
    reply: (result) => `The forecast now expects nothing from ${result.customer} from ${result.first_day} to ${result.last_day}. No order was changed.`,
  },
]
