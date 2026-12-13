import { inverse } from '../actions.js'
import { bool, date, id, list, name, number, object, text } from '../schema.js'
import { created, crudTools, fields, read, references, request, simple, without, write } from './helpers.js'

const group = 'products'
const nullable = (field) => ({ oneOf: [field, { type: 'null' }] })
const each = { ...number, description: 'Price of ONE item. For a total such as "£900 a week" use set_total_price.' }
const definitions = {
  name: text(), description: text(), notes: text(), active: bool, only_for: nullable(name), shelved: nullable(bool),
  crops: list(object({ crop: name, grams: number }, ['crop', 'grams'])),
  packaging: list(object({ item_id: id, qty: number }, ['item_id', 'qty'])),
  default_price: nullable(number),
  customer_prices: list(object({ customer: name, unit_price: each }, ['customer', 'unit_price'])),
}
const productPath = async (a, ctx) => `/products/${await ctx.resolve.pick('product', a.product)}`
async function productBody(a, ctx) {
  const body = { ...a }
  if (a.only_for != null) body.only_for = await ctx.resolve.pick('customer', a.only_for)
  if (a.crops) body.crops = await Promise.all(a.crops.map((row) => references(row, ctx, { crop: 'crop' })))
  if (a.customer_prices) body.customer_prices = await Promise.all(a.customer_prices.map((row) => references(row, ctx, { customer: 'customer' })))
  return body
}

export default [
  read(group, 'list_products', '/products', 'List product records or read one in full.',
    ['list product catalogue', 'get product record', 'all products by status', 'list one off products'],
    object({ product: name, active: bool, one_off: bool }),
    async ({ product, ...query }, ctx) => product == null ? { query } : { path: await productPath({ product }, ctx) }, ['/products/:id']),
  read(group, 'get_product_costs', '/products/costs', 'See current cost to make each product.',
    ['product cost list', 'cost to make per product', 'what each product costs', 'packaging and greens unit costs']),
  read(group, 'get_product_price', '/products/:id/price', 'Check what a product costs this customer on a given date.',
    ['what price for this product', 'customer price lookup', 'what to charge for item', 'product selling price'],
    object({ product: name, customer: name, date }, ['product']), async (a, ctx) => ({
      path: `${await productPath(a, ctx)}/price`, query: await references(without(a, 'product'), ctx, { customer: 'customer' }),
    })),
  simple(group, 'add_product', 'POST', '/products', 'Add a product with its recipe and optional pricing.',
    ['add a product', 'create new product', 'new mix for sale', 'add a product recipe'],
    object(definitions, ['name']), (_r, a) => `Added the product ${a.name}.`, productBody, { undo: created }),
  write(group, 'edit_product', 'PATCH', '/products/:id', 'Change a product, its recipe, packaging or current prices.',
    ['edit product details', 'change product recipe', 'archive a product', 'change product packaging'],
    object({ product: name, ...definitions }, ['product']), async (a, ctx) => {
      const path = await productPath(a, ctx)
      const body = await productBody(without(a, 'product'), ctx)
      const { item } = await ctx.get(`/api${path}`)
      return { ...request('PATCH', path, body), before: fields(item, Object.keys(body)) }
    }, (_r, a) => `Updated ${a.product}.`, { undo: (_r, _a, p) => Object.keys(p.before).length ? inverse('PATCH', p.path, p.before) : null }),
  write(group, 'delete_product', 'DELETE', '/products/:id', 'Permanently delete a product.',
    ['delete a product', 'remove item from product catalogue', 'erase product recipe', 'delete unused product'],
    object({ product: name }, ['product']), async (a, ctx) => request('DELETE', await productPath(a, ctx)), (_r, a) => `Deleted ${a.product}.`,
    { ask_first: true, confirm: (a) => `Permanently delete the product ${a.product}.` }),
  ...crudTools({
    group, path: '/product-prices', names: ['list_product_prices', 'add_product_price', 'edit_product_price', 'delete_product_price'], label: 'product price',
    keywords: [['product price history', 'list dated product prices'], ['new dated product price', 'add price for a product'],
      ['change dated product price', 'edit product price record'], ['delete dated product price', 'remove a product price record']],
    properties: { product: name, customer: nullable(name), unit_price: each, valid_from: date, valid_to: nullable(date), notes: text() },
    required: ['product', 'unit_price'], filters: { product: name, customer: name },
    map: (a, ctx) => references(a, ctx, { product: 'product', customer: 'customer' }),
  }),
]
