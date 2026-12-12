export const text = (description) => ({ type: 'string', ...(description && { description }) })
export const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Date (YYYY-MM-DD).' }
export const id = { type: 'integer', minimum: 1 }
export const name = { oneOf: [{ type: 'string', minLength: 1 }, id], description: 'Name or numeric ID.' }
export const number = { type: 'number' }
export const bool = { type: 'boolean' }
export const choice = (...values) => ({ type: 'string', enum: values })
export const list = (items, { minItems = 0, maxItems = 100 } = {}) => ({ type: 'array', items, minItems, maxItems })
export const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })

const TYPES = {
  string: (value) => typeof value === 'string',
  boolean: (value) => typeof value === 'boolean',
  integer: Number.isSafeInteger,
  number: Number.isFinite,
  array: Array.isArray,
  object: (value) => value != null && typeof value === 'object' && !Array.isArray(value),
  null: (value) => value === null,
}

export function checkSchema(schema) {
  if (schema.oneOf) return Array.isArray(schema.oneOf) && schema.oneOf.length > 0 && schema.oneOf.every(checkSchema)
  if (!Object.hasOwn(TYPES, schema.type)) return false
  if (schema.type === 'array') return !!schema.items && checkSchema(schema.items)
  if (schema.type !== 'object') return true
  const properties = schema.properties ?? {}
  return (schema.required ?? []).every((key) => Object.hasOwn(properties, key)) && Object.values(properties).every(checkSchema)
}

export function argumentError(value, schema, path = 'Arguments') {
  if (schema.oneOf) return schema.oneOf.filter((s) => !argumentError(value, s, path)).length === 1 ? null : `${path} must match one of the allowed forms.`
  if (!TYPES[schema.type](value)) return `${path} must be of type ${schema.type}.`
  if (schema.enum && !schema.enum.includes(value)) return `${path} must be one of ${schema.enum.join(', ')}.`
  if (schema.minimum != null && value < schema.minimum) return `${path} must be at least ${schema.minimum}.`
  if (schema.maximum != null && value > schema.maximum) return `${path} must be at most ${schema.maximum}.`
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${path} has the wrong format.`
  if (schema.minLength != null && value.length < schema.minLength) return `${path} is too short.`
  if (schema.maxLength != null && value.length > schema.maxLength) return `${path} is too long.`
  if (schema.type === 'array') {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) return `${path} has the wrong number of entries.`
    for (const [i, entry] of value.entries()) {
      const error = argumentError(entry, schema.items, `${path}[${i}]`)
      if (error) return error
    }
  }
  if (schema.type === 'object') {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) return `${path}.${key} is required.`
    for (const [key, field] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties ?? {}, key)) {
        if (schema.additionalProperties === false) return `${path}.${key} is not an argument for this tool.`
        continue
      }
      const error = argumentError(field, schema.properties[key], `${path}.${key}`)
      if (error) return error
    }
  }
  return null
}

export function signature(schema) {
  return Object.entries(schema.properties ?? {}).map(([key, field]) => {
    const label = (schema.required ?? []).includes(key) ? `${key}*` : key
    if (field.type === 'array' && field.items.type === 'object') return `${label}[${signature(field.items)}]`
    if (field.type === 'object') return `${label}{${signature(field)}}`
    return label
  }).join(', ')
}
