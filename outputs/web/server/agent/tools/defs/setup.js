import { inverse } from '../actions.js'
import { bool, choice, date, id, list, number, object, text } from '../schema.js'
import { fields, read, request, simple, write } from './helpers.js'
import { weekday } from './standing.js'

const group = 'setup'
const settings = {
  currency: text(), timezone: text(), rota_week1_start: date,
  planting_days: list(weekday, { maxItems: 7 }), harvest_days: list(weekday, { maxItems: 7 }), delivery_days: list(weekday, { maxItems: 7 }),
  tray_name: text(), tray_length_cm: number, tray_width_cm: number, invoice_prefix: text(), invoice_next_no: id,
  payment_details: text(), default_unit: text(),
  forecast_enabled: bool, forecast_margin: { type: 'integer', minimum: 0, maximum: 100 }, forecast_days: { type: 'integer', minimum: 7, maximum: 42 },
}
const me = { displayName: text(), phone: text(), jobTitle: text(), aboutMe: text() }
const farm = { name: text(), addressLine1: text(), addressLine2: text(), town: text(), county: text(), postcode: text(),
  country: text(), phone: text(), website: text(), farmType: text(), teamSize: { type: 'integer', minimum: 0, maximum: 1000 }, about: text(),
  legalName: text(), email: text(), vatNumber: text(), companyNumber: text() }
const staff = list(object({ name: text(), kind: choice('owner', 'family', 'employee', 'seasonal', 'volunteer', 'contractor'), job: text() }, ['name']))
const revert = (_r, _a, prepared) => prepared.before ? inverse('PUT', prepared.path, prepared.before) : null

export default [
  read(group, 'get_settings', '/settings', 'Read the farm’s working days, tray size and invoice settings.',
    ['farm settings', 'what size trays', 'configured delivery weekdays', 'invoice numbering settings']),
  write(group, 'change_settings', 'PUT', '/settings', 'Change selected farm settings.',
    ['change settings', 'set working days', 'change tray size', 'update invoice prefix', 'set payment instructions', 'turn on predict orders', 'spare trays percentage'], object(settings),
    async (a, ctx) => ({ ...request('PUT', '/settings', a), before: fields((await ctx.get('/api/settings')).settings, Object.keys(a)) }),
    'Updated the farm settings.', { undo: revert }),
  read(group, 'get_onboarding', '/onboarding', 'Read the owner, farm profile and team details.',
    ['read onboarding details', 'view farm profile', 'farm staff list', 'setup progress']),
  write(group, 'save_my_details', 'PUT', '/onboarding/me', 'Update the owner’s contact or profile details.',
    ['change my job title', 'update my profile details', 'save about me', 'change my farm contact number'], object(me),
    async (a, ctx) => {
      const { me: before } = await ctx.get('/api/onboarding')
      return { ...request('PUT', '/onboarding/me', { ...before, ...a }), before }
    }, 'Updated your profile details.', { undo: revert }),
  write(group, 'save_farm_details', 'PUT', '/onboarding/farm', 'Save the farm profile or update selected details.',
    ['set farm address', 'update farm website', 'change farm name', 'save farm profile'], object(farm),
    async (a, ctx) => {
      const current = (await ctx.get('/api/onboarding')).farm
      const before = current ? fields(current, Object.keys(farm)) : null
      return { ...request('PUT', '/onboarding/farm', { ...before, ...a }), before }
    }, 'Saved the farm profile.', { undo: revert }),
  write(group, 'save_farm_notes', 'PUT', '/onboarding/farm/notes', 'Replace the farm’s notes in Setup.',
    ['save farm notes in setup', 'update setup notes about the farm', 'replace farm profile notes', 'change farm background notes'],
    object({ aiNotes: text() }, ['aiNotes']), async (a, ctx) => ({
      ...request('PUT', '/onboarding/farm/notes', a), before: { aiNotes: (await ctx.get('/api/onboarding')).farm?.aiNotes ?? null },
    }), 'Saved the farm notes.', { undo: revert }),
  write(group, 'save_staff', 'PUT', '/onboarding/staff', 'Save the complete list of people who work on the farm.',
    ['save staff list', 'update the farm team', 'set who works here', 'replace staff details'], object({ staff }, ['staff']),
    async (a, ctx) => ({ ...request('PUT', '/onboarding/staff', a), before: { staff: (await ctx.get('/api/onboarding')).staff } }),
    'Saved the team list.', { undo: revert }),
  simple(group, 'complete_onboarding', 'POST', '/onboarding/complete', 'Finish setting up the farm.',
    ['complete onboarding', 'finish initial farm setup', 'mark setup done', 'complete getting started'], object({}), 'Completed the farm setup.'),
]
