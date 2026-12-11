// Applies confirmed delivery facts from a data file to one account (see server/deliverynotes.js for what each step does).
//
//   node scripts/apply_delivery_notes.js --email you@farm.co.uk --file ../farm-data/notes.json            look only: prints what would change
//   node scripts/apply_delivery_notes.js --email you@farm.co.uk --file ../farm-data/notes.json --apply    do it
//
// The look-only run does the whole thing inside a transaction and then takes it back. Run npm run db:migrate first.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { asUser, pool } from '../server/db.js'
import { applyDeliveryNotes } from '../server/deliverynotes.js'

const LOOK = Symbol('look only')

export async function run(userId, notes, { apply = false } = {}) {
  let report
  try {
    await asUser(userId, async (c) => {
      report = await applyDeliveryNotes(c, userId, notes)
      if (!apply) throw LOOK
    })
  } catch (e) {
    if (e !== LOOK) throw e
  }
  return report
}

async function main() {
  const args = process.argv.slice(2)
  const value = (flag) => { const v = args.includes(flag) ? args[args.indexOf(flag) + 1] : null; return v && !v.startsWith('--') ? v : null }
  const email = value('--email'), file = value('--file')
  if (!email || !file) throw new Error('Say whose records and which file: --email you@farm.co.uk --file notes.json')
  const { steps } = JSON.parse(readFileSync(file, 'utf8'))
  const { rows: [u] } = await pool.query('select id from users where lower(email) = lower($1)', [email])
  if (!u) throw new Error('There is no account with that email.')
  const { rows: [db] } = await pool.query('select current_database() as name')
  const apply = args.includes('--apply')
  const report = await run(u.id, steps, { apply })
  console.log(`Database ${db.name}. ${apply ? 'Saved.' : 'Nothing saved: add --apply to do it.'}`)
  const count = {}
  for (const r of report) { count[r.result] = (count[r.result] ?? 0) + 1; console.log(`  ${r.result.padEnd(8)} ${r.text}`) }
  console.log(Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', '))
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exitCode = 1 }).finally(() => pool.end())
}
