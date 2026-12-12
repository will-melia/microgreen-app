import { one } from '../tools.js'

export class ResolutionError extends Error {
  constructor(message, matches) {
    super(message)
    this.matches = matches
  }
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1]
    for (let j = 0; j < b.length; j++) {
      next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (a[i] === b[j] ? 0 : 1)))
    }
    row = next
  }
  return row[b.length]
}

export function resolveOne(items, wanted, entity, label = (row) => row.name) {
  if (wanted == null || !String(wanted).trim()) throw new ResolutionError(`Which ${entity}?`)
  const { it, answer } = one(items, wanted, entity, label)
  if (it) return it
  if (answer.matches) throw new ResolutionError(answer.error, answer.matches)
  const word = String(wanted).trim().toLowerCase().slice(0, 120)
  const near = /^\d+$/.test(word) ? [] : items.map(label).filter(Boolean).map((value) => {
    const words = value.toLowerCase().split(/\W+/)
    return { value, distance: Math.min(distance(word, value.toLowerCase()), ...words.map((part) => distance(word, part))) }
  }).filter((candidate) => candidate.distance <= Math.max(1, Math.floor(word.length / 3)))
    .sort((a, b) => a.distance - b.distance || a.value.localeCompare(b.value))
  const names = [...new Set(near.map(({ value }) => value))].slice(0, 3)
  throw new ResolutionError(`No ${entity} called "${wanted}".${names.length ? ` Did you mean ${names.join(', ')}?` : ''}`)
}

const paths = {
  customer: '/api/customers',
  crop: '/api/crops',
  product: '/api/products',
  'seed bag': '/api/seed-batches',
  holiday: '/api/breaks',
}
const labels = { 'seed bag': (row) => row.batch_ref ?? row.crop_name, holiday: (row) => `${row.first_day} to ${row.last_day}` }

export function createResolver(get) {
  const pick = async (entity, value) => {
    const result = await get(paths[entity])
    return resolveOne(result.items ?? result.crops ?? result.products ?? result.batches ?? [], value, entity, labels[entity]).id
  }
  const order = async ({ order_id, customer, delivery_date }) => {
    if (order_id != null) return order_id
    if (!customer || !delivery_date) throw new ResolutionError('Which order? Give the customer and delivery date, or the order number.')
    const customer_id = await pick('customer', customer)
    const { orders } = await get('/api/orders', { customer_id, from: delivery_date, to: delivery_date })
    return resolveOne(orders, delivery_date, 'order', (row) => String(row.delivery_date).slice(0, 10)).id
  }
  const planting = async ({ planting_id, crop, sown_on }) => {
    if (planting_id != null) return planting_id
    if (!crop || !sown_on) throw new ResolutionError('Which sowing? Give the crop and sowing date, or the batch number.')
    const cropId = await pick('crop', crop)
    const { plantings } = await get('/api/plantings')
    return resolveOne(plantings.filter((row) => row.crop_id === cropId), sown_on, 'sowing', (row) => String(row.sown_on).slice(0, 10)).id
  }
  return { pick, order, planting }
}
