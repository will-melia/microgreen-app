import { id, object } from '../schema.js'
import { inverse } from '../actions.js'

const endpoint = (path) => `/api${path}`
export const request = (method, path, body) => ({ method, path: endpoint(path), body })
export const read = (group, name, path, summary, keywords, args = object({}), prepare = (a) => ({ query: a }), otherPaths = []) => ({
  group, name, kind: 'read', summary, keywords, args,
  covers: [path, ...otherPaths].map((p) => `GET ${endpoint(p)}`),
  call: async (a, ctx) => {
    const { path: target = path, ...options } = await prepare(a, ctx)
    return { method: 'GET', path: endpoint(target), ...options }
  },
})
export function write(group, name, method, path, summary, keywords, args, call, reply, options = {}) {
  return {
    group, name, kind: 'write', summary, keywords, args,
    covers: [`${method} ${endpoint(path)}`, ...(options.covers ?? [])],
    call, reply: typeof reply === 'function' ? reply : () => reply,
    ...Object.fromEntries(Object.entries(options).filter(([key]) => key !== 'covers')),
  }
}

export const simple = (group, name, method, path, summary, keywords, args, reply, prepare = (a) => a, options) =>
  write(group, name, method, path, summary, keywords, args, async (a, ctx) => request(method, path, await prepare(a, ctx)), reply, options)

export const fields = (source, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(source, key)).map((key) => [key, source[key]]))
export const without = (source, ...keys) => fields(source, Object.keys(source).filter((key) => !keys.includes(key)))
export const recordOf = (result) => result.item ?? result.order ?? result.settings ?? result
export const created = (result, args, prepared) => {
  const id = result.id ?? result.order?.id ?? result.item?.id
  return id == null ? null : inverse('DELETE', `${prepared.path}/${id}`)
}
export const restore = (result, args, prepared) => prepared.before ? inverse(prepared.method, prepared.path, prepared.before) : null

export const byId = (group, name, method, path, summary, keywords, args, reply, options = {}) =>
  write(group, name, method, `${path}/:id`, summary, keywords, object({ id, ...args }, ['id']), async ({ id: identifier, ...body }, ctx) => {
    const target = `${path}/${identifier}`
    const prepared = request(method, target, method === 'DELETE' ? undefined : body)
    if (options.snapshot) prepared.before = fields(recordOf(await ctx.get(endpoint(target))), Object.keys(body))
    return prepared
  }, reply, options)

export function crudTools({ group, path, names, label, keywords, properties, required, filters = {}, map = (a) => a }) {
  const [get, add, edit, remove] = names
  const handle = (verb, say, alternatives) => [`${verb} ${label}`, `${say} ${label}`, ...alternatives]
  const [queryWords, addWords, editWords, deleteWords] = keywords
  return [
    read(group, get, path, `Look up ${label} records.`, handle('list', 'show', queryWords), object({ id, ...filters }),
      async ({ id: key, ...query }, ctx) => key ? { path: `${path}/${key}` } : { query: await map(query, ctx) }, [`${path}/:id`]),
    simple(group, add, 'POST', path, `Add a ${label} record.`, handle('add', 'create', addWords), object(properties, required), `Added the ${label}.`, map, { undo: created }),
    write(group, edit, 'PATCH', `${path}/:id`, `Update a ${label} record.`, handle('change', 'edit', editWords), object({ id, ...properties }, ['id']), async ({ id: key, ...args }, ctx) => {
      const target = `${path}/${key}`
      const body = await map(args, ctx)
      const before = fields(recordOf(await ctx.get(endpoint(target))), Object.keys(body))
      return { ...request('PATCH', target, body), before }
    }, `Updated the ${label}.`, { undo: restore }),
    byId(group, remove, 'DELETE', path, `Delete a ${label} record permanently.`, handle('delete', 'remove', deleteWords), {}, `Deleted the ${label}.`,
      { ask_first: true, confirm: ({ id: key }) => `Permanently delete ${label} record ${key}.` }),
  ]
}

export async function references(args, ctx, mapping) {
  const result = { ...args }
  for (const [arg, entity] of Object.entries(mapping)) {
    if (!Object.hasOwn(result, arg)) continue
    result[`${arg}_id`] = result[arg] === null ? null : await ctx.resolve.pick(entity, result[arg])
    delete result[arg]
  }
  return result
}
