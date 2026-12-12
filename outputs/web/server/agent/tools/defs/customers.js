import { CUSTOMER_TYPES, PATTERNS, STAGES, TERMS } from '../../../sales.js'
import { inverse } from '../actions.js'
import { bool, choice, id, name, object, text } from '../schema.js'
import { created, fields, read, request, simple, without, write } from './helpers.js'

const group = 'customers'
const details = {
  name: text(), customer_type: choice(...CUSTOMER_TYPES), order_pattern: choice(...PATTERNS), terms: choice(...TERMS),
  payment_days: { type: 'integer', minimum: 0, maximum: 365 }, contact_name: text(), email: text(), phone: text(),
  address_line1: text(), town: text(), postcode: text(), delivery_notes: text(), notes: text(),
}
const customerPath = async (a, ctx) => `/customers/${await ctx.resolve.pick('customer', a.customer)}`
const fromSnapshot = (r, a, prepared) => inverse('PATCH', prepared.path, prepared.before)
const pause = (paused) => write(group, paused ? 'pause_customer' : 'resume_customer', 'POST', '/customers/:id/pause',
  paused ? 'Pause a customer and take coming standing deliveries off.' : 'Resume a paused customer and restore coming standing deliveries.',
  paused ? ['pause customer', 'stop regular deliveries for now', 'put customer on hold', 'suspend customer deliveries'] :
    ['resume customer', 'start deliveries again', 'unpause customer', 'reactivate a customer'],
  object({ customer: name }, ['customer']), async (a, ctx) => {
    const path = await customerPath(a, ctx)
    const { item } = await ctx.get(`/api${path}`)
    return { ...request('POST', `${path}/pause`, { paused }), before: { paused: !item.active } }
  }, (r, a) => paused ? `Paused ${a.customer}. Took ${r.taken_off} deliveries off.` : `Resumed ${a.customer}. Put ${r.put_back} deliveries back.`,
  { undo: (_r, _a, p) => p.before.paused === paused ? null : inverse('POST', p.path, p.before) })

export default [
  read(group, 'get_customer_summary', '/customers/summary', 'See customer sales totals, balances and most recent deliveries.',
    ['customer sales summary', 'balances by customer', 'last delivery for customers', 'customer totals']),
  read(group, 'list_customers', '/customers', 'List customer and prospect records, or read one by number.',
    ['raw customer list', 'list customer records', 'get customer by number', 'list all prospects'], object({
      id, stage: choice(...STAGES), active: bool, order_pattern: choice(...PATTERNS), customer_type: choice(...CUSTOMER_TYPES),
    }), ({ id, ...query }) => id ? { path: `/customers/${id}` } : { query }, ['/customers/:id']),
  simple(group, 'add_customer', 'POST', '/customers', 'Add a customer or prospect.',
    ['add customer', 'new prospect', 'new customer contact', 'create a customer', 'add café as prospect'],
    object({ ...details, stage: choice(...STAGES) }, ['name']), (_r, a) => `Added ${a.name}.`, undefined, { undo: created }),
  write(group, 'edit_customer', 'PATCH', '/customers/:id', 'Update a customer’s contact details, terms or notes.',
    ['change customer details', 'change delivery notes', 'update an address', 'edit customer terms'],
    object({ customer: name, ...details }, ['customer']), async (a, ctx) => {
      const path = await customerPath(a, ctx)
      const body = without(a, 'customer')
      const { item } = await ctx.get(`/api${path}`)
      return { ...request('PATCH', path, body), before: fields(item, Object.keys(body)) }
    }, (_r, a) => `Updated the details for ${a.customer}.`, { undo: fromSnapshot }),
  write(group, 'move_customer_stage', 'PATCH', '/customers/:id', 'Move a prospect or customer to another stage.',
    ['change prospect stage', 'they are a customer now', 'mark prospect sampled', 'customer stopped buying'],
    object({ customer: name, stage: choice(...STAGES) }, ['customer', 'stage']), async (a, ctx) => {
      const path = await customerPath(a, ctx)
      const { item } = await ctx.get(`/api${path}`)
      return { ...request('PATCH', path, { stage: a.stage }), before: { stage: item.stage, active: item.active } }
    }, (_r, a) => `Moved ${a.customer} to ${a.stage.replaceAll('_', ' ')}.`, { undo: fromSnapshot }),
  pause(true), pause(false),
  write(group, 'delete_customer', 'DELETE', '/customers/:id', 'Permanently delete a customer who has no orders.',
    ['delete customer', 'remove duplicate prospect', 'erase customer record', 'delete a prospect'],
    object({ customer: name }, ['customer']), async (a, ctx) => request('DELETE', await customerPath(a, ctx)),
    (_r, a) => `Deleted ${a.customer}.`, { ask_first: true, confirm: async (_a, prepared, ctx) => {
      const { item } = await ctx.get(prepared.path)
      const { customers } = await ctx.get('/api/customers/summary')
      const record = customers.find((row) => row.customer_id === item.id)
      if (record?.orders > 0) throw new Error('This customer has orders. Pause them instead to keep the sales records.')
      return `Permanently delete ${item.name} (no orders).`
    } }),
]
