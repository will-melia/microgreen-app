// The planting forecast: orders expected but not placed. Only explicit confirmation writes an order.
// The assistant reaches it through the same routes as the page; a forecast absence has no route, so it uses the forecast's own handler.
import { runForecastTool } from '../../../planting-forecast/agent.js'
import { forecastInstructions } from '../../../planting-forecast/store.js'
import { CUSTOMER_TYPES } from '../../../sales.js'
import { inverse } from '../actions.js'
import { choice, date, name, object } from '../schema.js'
import { created, read, request, write } from './helpers.js'

const group = 'today'
const named = (row) => ({ id: row.id, name: row.name })
const quantity = { oneOf: [{ type: 'integer', minimum: 0, maximum: 100000 }, { type: 'null' }], description: 'Units expected. 0 = it will not happen, null = back to the forecast’s own figure.' }

export default [
  read(group, 'get_forecast_status', '/planting-forecast/status',
    'Read live forecast progress, customer counts, last completion time, duration, failure and forecast horizon without starting a run.',
    ['forecast progress', 'how long did the forecast take', 'when did predictions finish', 'is the forecast running']),
  {
    ...read(group, 'get_expected_orders', '/planting-forecast', 'Compare bookings, standing deliveries, cancellations, unplaced predictions and weekly projected revenue. Use include_sales for six weeks of customer sales. Narrow by customer or dates.',
      ['expected orders', 'predicted orders', 'planting forecast', 'irregular customers demand']),
    args: object({ customer: name, customer_type: choice(...CUSTOMER_TYPES), product: name, from: date, to: date,
      include_sales: { type: 'boolean', description: 'Include the six weeks and week to date used by this run, with farm totals.' } }),
    call: async ({ customer, customer_type, product, from, to, include_sales }, ctx) => {
      const customerId = customer != null ? await ctx.resolve.pick('customer', customer) : null
      const productId = product != null ? await ctx.resolve.pick('product', product) : null
      if (from && to && from > to) throw new Error('Start date must be before the end date.')
      return {
        method: 'GET', path: '/api/planting-forecast',
        select: async ({ forecast, settings, instructions }) => {
          // Only the requested customer's evidence from the displayed run. Keep future
          // bookings separate so they cannot be mistaken for delivered quantities.
          const { rows: [run] } = forecast.run_id ? await ctx.db.query(`
            select case when $3 then evidence->'sales'->'by_customer' end as sales,
              evidence->'pages' as pages, evidence->'reminders' as reminders,
              evidence->>'instructions_from_farm' as instructions, evidence->>'notes' is not null as farm_notes,
              (select jsonb_build_object('observed', c->'recent', 'seasonal_sales', c->'seasonal_sales',
                 'visit_pattern', c->'visit_pattern', 'crm_interval_days', c->'crm_interval_days', 'recurring', c->'recurring', 'standing', c->'standing', 'last_order', c->'last_order', 'name', c->'name')
                from jsonb_array_elements(evidence->'customers') c where c->>'id'=$2) as basis
            from planting_forecast_runs where user_id=app_user() and id=$1`,
          [forecast.run_id, customerId ? String(customerId) : null, !!include_sales]) : { rows: [] }
          const { baseline, weeks, bookings } = forecast.outlook ?? {}
          const selected = forecast.customers.filter((c) => (!customerId || customerId === c.id) && (!customer_type || customer_type === c.customer_type))
          const names = new Map(selected.map((c) => [c.id, c.name]))
          const matches = (p) => ((!customerId && !customer_type) || names.has(p.customer_id))
            && (!from || p.delivery_date >= from) && (!to || p.delivery_date <= to)
          const window = weeks?.filter((w) => (!from || w.to >= from) && (!to || w.from <= to))
          return {
            baseline, farm_weeks: window?.map(({ likelihood: _likelihood, ...week }) => week),
            likelihood_week_starts: window?.map((w) => w.week),
            ...(include_sales && { sales_by_customer: run?.sales ? { ...run.sales,
              customers: run.sales.customers.filter((c) => (!customerId || c.customer_id === customerId) && (!customer_type || names.has(c.customer_id))),
            } : 'No six-week snapshot saved for this run.' }),
            ...(run?.basis && { last_run_basis: run.basis }),
            ...(run && { last_run_context: {
              demand_instructions: run.instructions || 'none',
              farm_notes: run.farm_notes, reminders: run.reminders,
              pages: (run.pages ?? []).filter((p) => !p.path.startsWith('/customers/') ||
                (run.basis && p.title.toLowerCase().includes(run.basis.name.toLowerCase()))).map((p) => p.title),
            } }),
            settings, instructions: instructions || 'none', state: forecast.state, updating: forecast.updating, progress: forecast.progress,
            last_updated: forecast.last_updated, through: forecast.through,
            schedule_columns: ['customer', 'date', 'status', 'source', 'value'],
            schedule_all_products: bookings?.filter(matches).map((o) => [names.get(o.customer_id) ?? o.customer_id,
              o.delivery_date, o.status, o.source, o.amount]),
            predictions: forecast.rows.filter((p) => matches(p) && (!productId || p.product_id === productId)),
            customers: selected.map((c) => ({ ...named(c), type: c.customer_type,
              likelihood: window?.map((w) => w.likelihood?.[c.id]),
              interval_days: c.visit_pattern?.interval_days,
              rota: c.standing?.map((r) => [r.weekday, r.cycle]) })), products: (forecast.products ?? []).map(named),
          }
        },
      }
    },
  },
  write(group, 'confirm_expected_order', 'POST', '/orders',
    'Turn all current predicted lines for one customer and day into a real order only when explicitly asked.',
    ['confirm predicted order', 'accept forecast delivery', 'convert prediction to real order', 'book expected order'],
    object({ customer: name, delivery_date: date }, ['customer', 'delivery_date']),
    async ({ customer, delivery_date }, ctx) => {
      const customer_id = await ctx.resolve.pick('customer', customer)
      const { forecast } = await ctx.get('/api/planting-forecast')
      const lines = forecast.rows.filter((p) => p.customer_id === customer_id && p.delivery_date === delivery_date)
        .map((p) => ({ product_id: p.product_id, qty_ordered: p.qty }))
      if (!lines.length) throw new Error('No current prediction for that customer and day. Check existing orders.')
      const { items } = await ctx.get('/api/customers')
      const delivery_charge = Number(items.find((c) => c.id === customer_id)?.delivery_charge ?? 0)
      return request('POST', '/orders', { customer_id, delivery_date, delivery_charge, lines, from_prediction: true })
    }, (r, a) => `Confirmed the predicted order for ${a.customer} on ${a.delivery_date}.`, { undo: created }),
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
  write(group, 'run_planting_forecast', 'POST', '/planting-forecast/refresh',
    'Run the planting forecast again now, optionally with instructions to steer it, which later automatic runs keep using. '
      + 'Lasting facts that affect future orders also go in a memory page under /forecast/, which the forecaster reads. Never makes a real order.',
    ['refresh the forecast', 'update predictions now', 'recalculate expected orders', 'rerun planting forecast', 'give the forecast instructions'],
    object({ instructions: { type: 'string', maxLength: 400,
      description: 'Steers order demand only. Never put growing yields or tray weights here. For example, "Week of 21 December 2026: expect about double; leave out Florist until January 2027". '
        + 'Write dates out, not "next week". Replaces the current instructions, so repeat any still wanted. Leave out to keep them; "" clears them. '
        + 'A quantity over 2.5 times the most they have ever had is still dropped.' } }),
    async ({ instructions }, ctx) => {
      // Chat follows this background request until the final result is committed.
      const body = { manual: true, background: true, ...(instructions !== undefined && { instructions }) }
      const prepared = request('POST', '/planting-forecast/refresh', body)
      if (instructions === undefined) return prepared
      return { ...prepared, before: { ...body, instructions: await forecastInstructions(ctx.db, ctx.db.userId) } }
    },
    (result) => `${result.instructions ? `Forecast instructions: "${result.instructions}".` : 'The forecast has no special instructions.'} ${({
      off: 'Predict orders is off in Setup, so nothing was worked out.',
      pending: 'No completed forecast is available.',
      unavailable: 'The forecast could not be updated just now.',
    })[result.state] ?? `Updated the planting forecast. ${result.delivery_count} predicted deliveries through ${result.through}.`}`,
    { undo: (_result, args, prepared) => args.instructions === undefined ? null : inverse('POST', prepared.path, prepared.before) }),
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
