// How the tools are put to the model. Every read, and the three everyday actions, are listed in the system prompt so it can run
// them straight away. Everything else is found by opening its section (open_section), which lists all of that section's tools.
import { all, groups } from './registry.js'
import { signature } from './schema.js'

const MAIN = ['sow_trays', 'record_harvest', 'run_planting_forecast']

// A few words each, chosen to tell apart tools that sound alike.
export const SHORT = {
  sow_trays: 'log trays sown', record_harvest: 'log trays cut, weights and losses', run_planting_forecast: 'rerun or steer the order forecast',
  farm_day: 'one day’s deliveries, cutting and sowing',
  get_sow_plan: 'what to sow, why, and trays already counted', get_forecast: 'tray demand for coming deliveries', get_harvest_plan: 'what to cut, from which trays',
  get_expected_orders: 'predicted orders against bookings', get_forecast_status: 'progress of the forecast run', get_reminders: 'what needs attention', get_rota_week: 'standing order rotation for a week',
  get_trays: 'trays growing now, with cutting window', get_grow_history: 'past sowings, harvests, losses and yields',
  list_plantings: 'individual sowing records', list_harvests: 'individual harvest records', list_losses: 'lost tray records', get_yield_report: 'grams per tray results',
  get_seed: 'seed bags and what is left', list_seed_bags: 'seed bags with weighings',
  get_crops: 'growing guide per crop', list_crops: 'crop catalogue', get_crop_mix: 'what is in a mix', get_guide: 'growing guide records', list_pack_weights: 'punnet weights',
  get_products: 'products, contents and prices', list_products: 'product records', get_product_costs: 'cost to make products', get_product_price: 'one customer’s price on a date', list_product_prices: 'product price records',
  list_crop_prices: 'crop price records',
  get_customer: 'one customer in full', find_customers: 'search customers and prospects', get_customer_summary: 'sales and balance per customer', list_customers: 'customer records',
  list_standing_orders: 'standing order lines',
  get_orders: 'orders with filters', list_orders: 'delivery orders by date or status', list_planned_orders: 'standing orders not yet created', get_order: 'one order’s lines and payments', preview_move_order: 'effect of moving an order',
  get_shop: 'sale-or-return shop stock and bills', get_packing: 'packing list by day', get_receivables: 'unpaid and overdue invoices',
  list_holidays: 'holidays and affected orders', preview_holiday: 'effect of a holiday', list_moved_days: 'moved sowing and harvest days',
  get_money: 'sales, costs and profit', analyse: 'custom totals and comparisons', get_profit: 'profit for a period', get_profit_by_week: 'profit by week', get_weekly_sales: 'sales by week', get_sales_by_customer: 'sales by customer',
  get_costs: 'costs page', get_cost_settings: 'how costs are worked out', get_cost_per_tray: 'cost per tray', list_cost_items: 'cost items', list_cost_purchases: 'purchases', list_cost_recipes: 'tray cost recipes', list_equipment: 'equipment', list_running_costs: 'running costs',
  get_trials: 'trials with results', list_trials: 'trial records', list_trial_trays: 'trial tray records', get_trial_results: 'compare one trial’s variants',
  get_setup: 'farm setup and team', get_settings: 'working days and invoice settings', get_onboarding: 'owner and farm profile',
  memory_search: 'search saved notes', memory_read: 'open a saved note', list_recent_actions: 'changes made in this chat',
}

const short = (spec) => SHORT[spec.name] ?? spec.summary.split(/(?<=\.)\s/)[0].replace(/\.$/, '')
const line = (spec) => `${spec.name}(${signature(spec.args)}) ${short(spec)}`
export const inPrompt = all.filter((spec) => spec.kind === 'read' || MAIN.includes(spec.name))

export const toolsPrompt = () => `Tools you can run straight away with run_tool (* marks a required argument):
${inPrompt.map(line).join('\n')}

Every other action is in a section. Call open_section once to list that section's tools, then run_tool.
${groups.map(({ group, about }) => `- ${group}: ${about}`).join('\n')}`

export const openSection = (section) => ({ section, tools: all.filter((spec) => spec.group === section).map(line) })
