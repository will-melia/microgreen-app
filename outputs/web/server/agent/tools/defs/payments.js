import { inverse } from '../actions.js'
import { choice, date, id, list, name, number, object, text } from '../schema.js'
import { byId, read, request, without, write } from './helpers.js'
import { orderWrite } from './orders.js'

const group = 'payments'
const payment = { paid_on: date, amount: { ...number, minimum: .01, maximum: 1e7 }, method: choice('cash', 'bank_transfer', 'card', 'other'), notes: text() }
const undoPayment = (id) => id ? inverse('DELETE', `/api/order-payments/${id}`) : null

export default [
  read(group, 'get_receivables', '/receivables', 'See unpaid invoices and what is overdue.',
    ['who owes money', 'unpaid invoices', 'overdue accounts', 'money still owed']),
  orderWrite(group, 'assign_invoice_number', 'POST', '/invoice', 'Give an order an invoice number and read it as data.',
    ['assign invoice number', 'number the invoice', 'give order invoice reference', 'issue an invoice number'], { invoiced_on: date }, [],
    (r) => `Recorded invoice ${r.order?.invoice_ref ?? r.invoice_ref ?? 'number'}.`, ({ invoiced_on }) => ({ invoiced_on })),
  orderWrite(group, 'record_order_payment', 'POST', '/payments', 'Record money received for one specific order or invoice.',
    ['invoice paid', 'payment for this order', 'got cash for this invoice', 'record invoice payment', 'deposit on one order'],
    payment, ['amount'], (_r, a) => `Recorded the payment of ${a.amount.toFixed(2)} against the order.`,
    ({ paid_on, amount, method, notes }) => ({ paid_on, amount, method, notes }), { undo: (r) => undoPayment(r.id) }),
  write(group, 'record_customer_payment', 'POST', '/customers/:id/payments', 'Record money from a named customer against what they owe.',
    ['customer paid', 'received money from customer', 'received transfer from customer', 'paid several invoices', 'Phelips paid'],
    object({ customer: name, ...payment, order_ids: list(id, { maxItems: 1000 }) }, ['customer', 'amount']),
    async (a, ctx) => request('POST', `/customers/${await ctx.resolve.pick('customer', a.customer)}/payments`, without(a, 'customer')),
    (_r, a) => `Recorded the payment of ${a.amount.toFixed(2)} from ${a.customer}.`,
    { undo: (r) => r.payments?.length === 1 ? undoPayment(r.payments[0].id) : null }),
  byId(group, 'delete_payment', 'DELETE', '/order-payments', 'Permanently delete a payment record.',
    ['delete payment', 'remove duplicate payment', 'erase a receipt', 'delete a payment entry'], {}, 'Deleted the payment record.',
    { ask_first: true, confirm: ({ id: key }) => `Permanently delete payment ${key}.` }),
]
