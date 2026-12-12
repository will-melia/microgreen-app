import { all } from './registry.js'
import { signature } from './schema.js'

const stop = new Set(['a', 'an', 'the', 'and', 'of', 'to', 'for', 'in', 'me', 'my', 'i', 'please', 'can', 'you', 'it'])
const singular = (word) => word.length > 4 && word.endsWith('ies') ? `${word.slice(0, -3)}y`
  : /(?:x|ch|sh)es$/.test(word) ? word.slice(0, -2)
    : word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word
const tokens = (value) => (value.normalize('NFKD').toLowerCase().replace(/\p{Mark}/gu, '').match(/[a-z0-9]+/g) ?? [])
  .filter((word) => !stop.has(word)).map(singular)

const index = all.map((spec) => {
  const phrases = spec.keywords.map((phrase) => tokens(phrase).join(' '))
  const fields = [[3, tokens(spec.name)], [3, tokens(spec.keywords.join(' '))], [2, tokens(spec.summary)], [1, tokens(spec.group)]]
    .map(([weight, words]) => [weight, new Set(words)])
  return { spec, toolName: tokens(spec.name).join(' '), phrases, fields }
})

export function findTools(query, { group, kind } = {}) {
  const words = [...new Set(tokens(query))]
  const phrase = tokens(query).join(' ')
  if (!words.length) return []
  const eligible = index.filter(({ spec }) => (!group || spec.group === group) && (!kind || spec.kind === kind))
  const rarity = new Map(words.map((word) => {
    const frequency = eligible.filter(({ fields }) => fields.some(([, set]) => set.has(word))).length
    return [word, Math.log(1 + (eligible.length - frequency + .5) / (frequency + .5))]
  }))
  return eligible.map(({ spec, toolName, phrases, fields }) => {
    const lexical = words.reduce((score, word) => score + rarity.get(word) * fields.reduce((sum, [weight, values]) => sum + (values.has(word) ? weight : 0), 0), 0)
    const exact = phrases.includes(phrase) ? 20 : 0
    const partial = phrases.some((entry) => entry.includes(' ') && ` ${phrase} `.includes(` ${entry} `)) ? 15 : 0
    if (spec.specialist && !exact && !partial && !` ${phrase} `.includes(` ${toolName} `)) return { spec, score: 0 }
    return { spec, score: lexical + exact + partial }
  }).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.spec.name.length - b.spec.name.length || a.spec.name.localeCompare(b.spec.name))
    .slice(0, 8)
    .map(({ spec: { name, group, kind, summary, args } }) => ({ name, group, kind, summary, args: signature(args) }))
}
