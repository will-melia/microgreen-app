import { inverse } from '../actions.js'
import { bool, choice, date, id, name, number, object, text } from '../schema.js'
import { crudTools, fields, read, references, request, write } from './helpers.js'

const group = 'costs'
const kinds = choice('consumable', 'equipment', 'overhead')
const categories = choice('seed', 'compost', 'packaging', 'label', 'tray', 'tool', 'light', 'shelving', 'electricity', 'water', 'rent', 'labour', 'delivery', 'other')
const methods = choice('latest', 'average_recent')
const note = { notes: text() }
const validity = { valid_from: date, valid_to: date }
const count = { type: 'integer', minimum: 1 }
const item = { item_id: id }
const settings = {
  default_unit_cost_method: methods, average_recent_n: { ...count, maximum: 50 }, include_labour: bool, counted_from: { oneOf: [date, { type: 'null' }] },
}
const crud = (path, names, label, properties, required, keywords, filters = item, map) =>
  crudTools({ group, path: `/costs/${path}`, names, label, properties, required, keywords, filters, map })

export default [
  read(group, 'get_cost_settings', '/costs/settings', 'Read how costs are worked out.',
    ['current cost settings', 'are labour costs included', 'which unit cost method', 'when do costs count from']),
  write(group, 'set_cost_settings', 'PUT', '/costs/settings', 'Change the rules used to calculate costs.',
    ['change cost settings', 'include labour in costs', 'average recent purchases', 'set date to count costs'],
    object(settings), async (a, ctx) => ({
      ...request('PUT', '/costs/settings', a), before: fields((await ctx.get('/api/costs/settings')).settings, Object.keys(a)),
    }), 'Updated the cost settings.', { undo: (_r, _a, p) => inverse('PUT', p.path, p.before) }),
  read(group, 'get_cost_per_tray', '/costs/per-tray', 'See what each crop costs per tray today.',
    ['cost per tray', 'price of growing one tray', 'how much one tray costs', 'per tray inputs cost'],
    object({ crop: name }), async (a, ctx) => ({ query: await references(a, ctx, { crop: 'crop' }) })),
  ...crud('items', ['list_cost_items', 'add_cost_item', 'edit_cost_item', 'delete_cost_item'], 'cost item',
    { name: text(), kind: kinds, unit: text(), category: categories, unit_cost_method: methods, archived: bool, ...note },
    ['name', 'kind', 'unit'], [
      ['list consumables', 'cost item catalogue'], ['create a compost cost item', 'new consumable item'],
      ['archive a cost item', 'change cost item unit'], ['remove a consumable record', 'delete unused cost item'],
    ], { kind: kinds, archived: bool }),
  ...crud('purchases', ['list_cost_purchases', 'add_cost_purchase', 'edit_cost_purchase', 'delete_cost_purchase'], 'cost purchase',
    { ...item, supplier: text(), purchased_on: date, price_paid: number, pack_size: number, ...note },
    ['item_id', 'purchased_on', 'price_paid', 'pack_size'], [
      ['list cost purchases', 'show recorded purchases'], ['record a compost purchase', 'log packaging purchases'],
      ['correct price paid on a purchase', 'edit cost purchase'], ['delete purchase entry', 'remove duplicate cost purchase'],
    ]),
  ...crud('recipes', ['list_cost_recipes', 'add_cost_recipe', 'edit_cost_recipe', 'delete_cost_recipe'], 'tray cost recipe',
    { crop: name, ...item, qty_per_tray: number, from_planting_guide: bool, ...validity, ...note }, ['crop', 'item_id'], [
      ['list what goes into growing trays', 'show cost recipe inputs'], ['add a tray costing recipe line', 'add soil used per tray'],
      ['edit quantity per tray in costs', 'update tray recipe cost line'], ['remove tray costing line', 'delete cost recipe line'],
    ], { crop: name }, (a, ctx) => references(a, ctx, { crop: 'crop' })),
  ...crud('equipment', ['list_equipment', 'add_equipment', 'edit_equipment', 'delete_equipment'], 'equipment asset',
    { ...item, purchased_on: date, quantity: count, price_each: number, resale_each: number,
      method: choice('straight_line', 'per_use', 'expense_now'), life_years: number, life_uses: count, retired_on: date, ...note },
    ['item_id', 'purchased_on', 'price_each', 'method'], [
      ['list equipment', 'show fixed assets'], ['record bought equipment', 'add an equipment asset'],
      ['retire equipment asset', 'edit equipment depreciation'], ['remove equipment asset', 'delete asset record'],
    ]),
  ...crud('overheads', ['list_running_costs', 'add_running_cost', 'edit_running_cost', 'delete_running_cost'], 'running cost',
    { ...item, basis: choice('amount', 'estimate'), amount: number, frequency: choice('daily', 'weekly', 'monthly', 'quarterly', 'yearly'),
      watts: number, hours_per_day: number, price_per_kwh: number, ...validity, ...note }, ['item_id', 'valid_from'], [
      ['list overheads', 'show ongoing bills'], ['add a monthly bill', 'new overhead cost'],
      ['edit monthly bill', 'change electricity estimate'], ['delete overhead', 'remove a running cost'],
    ]),
]
