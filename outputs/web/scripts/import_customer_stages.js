// Sets each customer's stage (to contact, sampled, used to buy...) from the notes that came over from the CRM spreadsheet.
//
//   node scripts/import_customer_stages.js --email you@farm.co.uk            look only: prints what would change
//   node scripts/import_customer_stages.js --email you@farm.co.uk --apply    do it
//
// The notes look like "CRM CRM-086 | Stage: Researched | Restaurant / direct | ...". They are read, never changed.
//   - a stage in the notes is used as it is, except that someone marked dormant or lost who had a delivery in the last 30 days is buying again: a customer
//   - no stage in the notes: active stays a customer; not active is "used to buy" when there are past orders, otherwise "to contact"
//   - anybody still active is a customer, whatever an old note says (they are listed, so you can check)
// Safe to run again: it only looks at people whose stage nobody has decided yet (customers.stage_set_at is null), and --apply marks everyone it
// looked at as decided. So a stage changed by hand in the app is never moved back.
import { pathToFileURL } from 'node:url'
import { asUser, pool } from '../server/db.js'

const STAGE_OF = {
  customer: 'customer', 'do not contact': 'do_not_contact', dormant: 'dormant', 'follow-up due': 'follow_up', lost: 'lost',
  researched: 'researched', contacted: 'contacted', sampled: 'sampled',
}
const AGAIN_DAYS = 30

/** The stage words in the notes, or null when there are none. */
export const stageInNotes = (notes) => /(?:^|\|)\s*Stage:\s*([^|]+?)\s*(?:\||$)/i.exec(notes ?? '')?.[1] ?? null

/** What one person should become: { stage, active, why? }. `why` marks the special cases worth printing by name. */
export function decide(p) {
  const words = stageInNotes(p.notes)
  const said = words == null ? null : STAGE_OF[words.toLowerCase()]
  const asIs = { stage: 'customer', active: p.active }
  if (words != null && !said) return { ...asIs, why: `left alone: the notes say "${words}", which is not a stage this script knows` }
  if (p.active) return said && said !== 'customer' ? { ...asIs, why: `still a customer: they are active, though the notes say ${words}` } : asIs
  if (said === 'customer') return { ...asIs, why: 'a paused customer' }
  if ((said === 'dormant' || said === 'lost') && p.delivered_lately) return { stage: 'customer', active: true, why: `a customer again: the notes say ${words}, but the last delivery was ${p.last_delivered}` }
  if (said) return { stage: said, active: false }
  return { stage: p.past_orders ? 'dormant' : 'researched', active: false }
}

export async function importStages(userId, { apply = false } = {}) {
  return asUser(userId, async (c) => {
    const { rows } = await c.query(
      `select c.id, c.name, c.notes, c.active, c.stage, c.stage_set_at is null and c.stage = 'customer' as undecided,
              exists (select 1 from orders o where o.customer_id = c.id and o.user_id = c.user_id and o.status <> 'cancelled' and o.delivery_date <= current_date) as past_orders,
              d.last::text as last_delivered, coalesce(d.last >= current_date - $2::int, false) as delivered_lately
         from customers c
         left join lateral (select max(delivery_date) as last from orders o where o.customer_id = c.id and o.user_id = c.user_id and o.status = 'delivered' and o.delivery_date <= current_date) d on true
        where c.user_id = $1 order by c.name ${apply ? 'for update of c' : ''}`, [userId, AGAIN_DAYS])
    const todo = rows.filter((r) => r.undecided).map((r) => ({ ...r, to: decide(r) }))
    const moved = todo.filter((r) => r.to.stage !== r.stage || r.to.active !== r.active)
    if (apply) {
      for (const r of todo) await c.query('update customers set stage = $3, active = $4, stage_set_at = now() where id = $1 and user_id = $2', [r.id, userId, r.to.stage, r.to.active])
    }
    const counts = {}
    for (const r of rows) {
      const { stage, active } = todo.find((t) => t.id === r.id)?.to ?? r
      const k = stage === 'customer' ? (active ? 'customer (active)' : 'customer (paused)') : stage
      counts[k] = (counts[k] ?? 0) + 1
    }
    return { people: rows.length, looked_at: todo.length, already_decided: rows.length - todo.length, changes: moved.length, counts, special: todo.filter((r) => r.to.why).map((r) => `${r.name}: ${r.to.why}`) }
  })
}

async function main() {
  const args = process.argv.slice(2)
  const email = args[args.indexOf('--email') + 1]
  if (!args.includes('--email') || !email || email.startsWith('--')) throw new Error('Say whose customers: --email you@farm.co.uk')
  const apply = args.includes('--apply')
  const { rows: [u] } = await pool.query('select id from users where lower(email) = lower($1)', [email])
  if (!u) throw new Error('There is no account with that email.')
  const { rows: [db] } = await pool.query('select current_database() as name')
  const r = await importStages(u.id, { apply })
  console.log(`Database ${db.name}. ${apply ? 'Saved.' : 'Nothing saved yet: add --apply to do it.'}`)
  console.log(`${r.people} people, ${r.already_decided} already decided and left alone, ${r.changes} ${apply ? 'changed' : 'to change'}.`)
  console.log(`Stages ${apply ? 'now' : 'afterwards'}:`)
  for (const [k, n] of Object.entries(r.counts).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`)
  if (r.special.length) console.log(`Worth a look:\n${r.special.map((s) => `  ${s}`).join('\n')}`)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1 }).finally(() => pool.end())
}
