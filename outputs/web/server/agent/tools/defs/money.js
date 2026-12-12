import { addDays } from '../../../dates.js'
import { choice, date, object } from '../schema.js'
import { read } from './helpers.js'

const group = 'money'
const range = { from: date, to: date }
export default [
  read(group, 'get_profit', '/profit', 'Calculate farm profit for a period.', ['profit for this period', 'how much did we make', 'net profit', 'profit between dates'],
    object({ ...range, date, period: choice('week', 'month', 'year') })),
  read(group, 'get_profit_by_week', '/profit/weeks', 'Compare profit for recent farm weeks.',
    ['profit by week', 'compare weekly profit', 'weeks of farm profit', 'profit trend over weeks'],
    object({ weeks: { type: 'integer', minimum: 1, maximum: 53 } })),
  read(group, 'get_weekly_sales', '/sales/weekly', 'Get weekly sales totals by customer, crop and product.',
    ['weekly sales', 'revenue each week', 'weekly sales history', 'weekly sales by product'], object(range)),
  read(group, 'get_sales_by_customer', '/sales/customers', 'Break sales down by customer for a recent period.',
    ['sales by customer', 'who bought the most', 'customer sales report', 'revenue from customers'],
    object(range), ({ from, to }, ctx) => ({ query: { from: from ?? addDays(to ?? ctx.today, -83), to: to ?? ctx.today } })),
]
