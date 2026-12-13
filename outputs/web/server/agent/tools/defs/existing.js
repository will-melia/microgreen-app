import { TOOLS, runToolData } from '../../tools.js'
import { MEMORY_TOOLS, runMemoryTool } from '../../memory/tools.js'

const existing = {
  farm_day: ['today', 'jobs today', 'daily checklist', 'work today', 'farm diary'],
  get_orders: ['orders', 'orders for tomorrow', 'orders by customer', 'unpaid orders', 'delivery schedule'],
  get_customer: ['customers', 'customer details', 'phone number', 'customer history', 'customer profile'],
  find_customers: ['customers', 'search prospects', 'find customers by town', 'look up customers', 'customer shortlist'],
  get_trays: ['sowing', 'trays growing now', 'batches ready to cut', 'what is growing', 'trays left'],
  get_grow_history: ['sowing', 'growing history', 'past harvests and losses', 'growing performance', 'how did crops do'],
  get_sow_plan: ['today', 'sowing plan', 'what to sow', 'trays to start', 'what seeds to plant'],
  get_packing: ['packing', 'packing list', 'boxes to pack', 'delivery run list', 'what to pack'],
  get_products: ['products', 'product composition', 'product recipe', 'what is in a mix', 'cost to make product'],
  get_crops: ['crops', 'crop growing details', 'seed per tray', 'crop information', 'days to grow crop'],
  get_seed: ['seed', 'seed left', 'seed stock levels', 'seed inventory', 'when seed runs out', 'seed batch number', 'environmental health traceability'],
  get_money: ['money', 'financial overview', 'how is the farm doing', 'sales costs and profits', 'money overview'],
  get_costs: ['costs', 'cost overview', 'farm costs', 'operating expenses', 'costs breakdown'],
  get_trials: ['trials', 'growing trials progress', 'running experiments', 'what we are testing', 'growing trial summary'],
  get_setup: ['setup', 'farm setup overview', 'farm and staff', 'farm working arrangements', 'farm profile summary'],
  analyse: ['money', 'compare by weekday', 'group records', 'analyse all history', 'custom sales breakdown'],
}

const memory = {
  memory_search: ['search saved notes', 'find a memory', 'search old plans', 'find remembered details'],
  memory_read: ['read a memory page', 'open saved notes', 'read a memory folder', 'open a saved plan'],
  memory_save: ['remember this', 'write a memory page', 'update saved notes', 'save this as a plan'],
  set_reminder: ['add a reminder', 'remind me until', 'extend reminder', 'end reminder'],
  memory_folder: ['organise memory folders', 'make a memory folder', 'rename a memory folder', 'move a notes folder'],
  memory_tidy: ['archive a memory page', 'tidy saved notes', 'move a memory page', 'pin a memory page'],
  memory_undo: ['undo a memory change', 'reverse notes edit', 'restore previous memory', 'take back memory change'],
}

const firstLine = (description) => description.split(/\.\s/)[0].replace(/\.?$/, '.')
function fromExisting({ function: { name, description, parameters } }, group, keywords, run, kind = 'read') {
  return {
    name, group, kind, args: parameters, keywords, covers: name === 'get_packing' ? ['GET /api/packing'] : [], summary: firstLine(description), returns: description,
    ask_first: name === 'memory_folder', run: (args, ctx) => run(name, args, ctx),
    ...(kind === 'write' && { reply: (result) => result.message || result.summary || 'Updated the assistant’s memory.', undo: (result) => name !== 'memory_undo' && result.change_id ? { memory: result.change_id } : null, historyAction: name === 'memory_undo' }),
  }
}
export default [
  ...TOOLS.map((def) => {
    const [group, ...words] = existing[def.function.name]
    return fromExisting(def, group, words, runToolData)
  }),
  ...MEMORY_TOOLS.map((def) => {
    const name = def.function.name
    return fromExisting(def, 'memory', memory[name], async (...args) => JSON.parse(await runMemoryTool(...args)), ['memory_search', 'memory_read'].includes(name) ? 'read' : 'write')
  }),
]
