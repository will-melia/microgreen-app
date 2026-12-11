import { CHANGES, invalidate, write } from './data.jsx'
import { toast, tryTo } from './kit.jsx'
import { isoToday, plural } from './lib.js'

// How far each person has got with you. The customers page is only for people who buy from you; everyone else is a prospect, kept by stage.
// 'Paused' is not a stage: it is a customer having a break.

/** The ones you are working on, in the order people move through them. */
export const PIPELINE = [['researched', 'To contact'], ['contacted', 'Contacted'], ['follow_up', 'Follow up'], ['sampled', 'Sampled']]
/** The ones you are not. */
export const QUIET = [['dormant', 'Used to buy'], ['lost', 'Lost'], ['do_not_contact', 'Do not contact']]
export const STAGES = [...PIPELINE, ...QUIET]
const NAMES = Object.fromEntries([...STAGES, ['customer', 'Customer']])
/** What one tap moves them on to. Nothing for people you have stopped with: that takes a decision. */
export const NEXT = { researched: 'contacted', contacted: 'sampled', follow_up: 'sampled', sampled: 'customer', dormant: 'follow_up' }

export const TYPES = [['restaurant', 'Restaurant'], ['cafe', 'Café'], ['farm_shop', 'Shop'], ['online', 'Online'], ['market', 'Market'], ['private', 'Private'], ['other', 'Other']]
export const isCustomer = (c) => c.stage === 'customer'
/** "Sampled", "Used to buy", "Paused": where someone is, in a word or two. */
export const stageName = (c) => (isCustomer(c) ? (c.active ? 'Customer' : 'Paused') : NAMES[c.stage])
/** "Restaurant · Bridport" */
export const about = (c) => [c.customer_type === 'other' ? null : TYPES.find(([k]) => k === c.customer_type)?.[1], c.town].filter(Boolean).join(' · ')

/** Does this person match what was typed? By name, town, contact or kind of place. */
export function matches(c, words) {
  const w = words.trim().toLowerCase()
  return !w || `${c.name} ${c.contact_name ?? ''} ${c.postcode ?? ''} ${about(c)} ${readNotes(c.notes).find((n) => n.key === 'Type')?.text ?? ''}`.toLowerCase().includes(w)
}

/** Put someone at a stage, with an Undo that puts back exactly what they were (paused included). */
export const moveTo = (c, stage, said) => tryTo(async () => {
  const after = isCustomer(c) || stage === 'customer' ? CHANGES.standing : ['/api/customers']
  await write(`/api/customers/${c.id}`, { method: 'PATCH', body: { stage } }, after)
  toast(said ?? `${c.name}: ${NAMES[stage].toLowerCase()}`, {
    undo: async () => {
      await write(`/api/customers/${c.id}`, { method: 'PATCH', body: { stage: c.stage } })
      if (isCustomer(c) && !c.active) await write(`/api/customers/${c.id}/pause`, { body: { paused: true } })
      invalidate(...after)
    },
  })
})
export const makeCustomer = (c) => moveTo(c, 'customer', `${c.name} is a customer now`)
/** They used to buy. `orders` = theirs, to say how many coming standing orders go with them. */
export const stopBuying = (c, orders) => {
  const off = orders.filter((o) => o.source === 'rota' && (o.status === 'confirmed' || o.status === 'draft') && o.delivery_date >= isoToday() && !o.invoice_ref && !o.payments?.length).length
  return moveTo(c, 'dormant', `${c.name} has stopped buying${off ? `, ${plural(off, 'coming order')} taken off` : ''}`)
}

// ---- notes ---------------------------------------------------------------------------------------------------------
// Notes brought over from the old spreadsheet are one long line: "CRM CRM-086 | Stage: Researched | Wholesale | Type: Pub | Next action: ring | Due 2026-09-04 | ...".
// They are only taken apart for showing. What is stored stays as it was until you change it.
const REF = /^CRM CRM-\d+$/i, STAGE = /^Stage: /i
const HOW = /^(Restaurant \/ direct|Sale-and-return|Home delivery|Wholesale|Events)$/i
const SITE = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+([/?#]\S*)?$/i
/** [the old reference and stage, everything else], each a list of pieces */
function parts(notes) {
  const all = (notes ?? '').split(/ \| |\n/).map((s) => s.trim()).filter(Boolean)
  const n = !REF.test(all[0] ?? '') ? 0 : STAGE.test(all[1] ?? '') ? 2 : 1
  return [all.slice(0, n), all.slice(n)]
}

/** The notes as a list of { key?, text, href? }, without the old reference number and stage. */
export function readNotes(notes) {
  return parts(notes)[1].map((s) => {
    const [, key, text] = /^(Type|Next action): (.+)$/i.exec(s) ?? /^(Website|Due) (\S+)$/i.exec(s) ?? []
    if (key && /^website$/i.test(key)) return SITE.test(text) ? { key: 'Website', text: text.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, ''), href: /^https?:/i.test(text) ? text : `https://${text}` } : { text: s }
    if (key && /^due$/i.test(key)) return /^\d{4}-\d{2}-\d{2}$/.test(text) ? { key: 'Due', text } : { text: s }
    if (key) return { key: /^type$/i.test(key) ? 'Type' : 'Next', text }
    return HOW.test(s) ? { key: 'Sold as', text: s } : { text: s }
  })
}
/** The one thing to know about someone in a list: what to do next, or else the first thing written about them. */
export function gist(notes) {
  const all = readNotes(notes)
  return { text: (all.find((n) => n.key === 'Next') ?? all.find((n) => !n.key))?.text ?? '', due: all.find((n) => n.key === 'Due')?.text ?? null }
}
/** The notes as you would type them: one line each, without the reference and stage... */
export const notesToEdit = (notes) => parts(notes)[1].join('\n')
/** ...and back again, keeping those two where they were. */
export const notesToSave = (text, was) => [parts(was)[0].join(' | '), text.trim()].filter(Boolean).join('\n') || null
