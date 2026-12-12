import { date, name, number, text } from '../schema.js'
import { crudTools, references } from './helpers.js'

export default crudTools({
  group: 'crop_prices', path: '/prices', names: ['list_crop_prices', 'add_crop_price', 'edit_crop_price', 'delete_crop_price'], label: 'crop price',
  keywords: [['list crop price history', 'default crop selling prices'], ['add price for a crop', 'new dated crop rate'],
    ['change the price of a crop', 'edit dated crop rate'], ['remove a crop price', 'delete crop pricing record']],
  properties: { crop: name, customer: name, unit: text(), unit_price: number, valid_from: date, valid_to: date, notes: text() },
  required: ['crop', 'unit_price'], filters: { crop: name, customer: name },
  map: (a, ctx) => references(a, ctx, { crop: 'crop', customer: 'customer' }),
})
