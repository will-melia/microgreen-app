import { addDays } from '../../../dates.js'
import { date, object } from '../schema.js'
import { read } from './helpers.js'

const range = (span) => ({ from, to }, { today }) => ({ query: { from: from ?? today, to: to ?? addDays(from ?? today, span) } })
export default [
  read('today', 'get_reminders', '/reminders', 'See what needs attention in the app.', ['farm reminders', 'what needs attention', 'farm alerts', 'outstanding jobs'], object({ days: { type: 'integer', minimum: 1, maximum: 60 } })),
  read('today', 'get_forecast', '/forecast', 'See the growing forecast for coming deliveries.', ['growing forecast', 'forecast for next week', 'demand for trays', 'expected greens needed'],
    object({ from: date, to: date }), range(14)),
  read('today', 'get_harvest_plan', '/harvest-plan', 'See what needs cutting for the coming orders.', ['harvest plan', 'what to cut next week', 'planned harvest', 'which trays need cutting'],
    object({ from: date, to: date }), range(7)),
  read('today', 'get_rota_week', '/rota/week', 'See the rotation of standing orders for a week.', ['rota week', 'which alternating week', 'standing deliveries this week', 'week one or week two'],
    object({ date }), ({ date: on }, { today }) => ({ query: { start: on ?? today } })),
]
