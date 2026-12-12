// First pages for the assistant's memory, written from what the owner filled in at Setup (farm_profile and farm_staff).
// Design: outputs/agent/PLAN.md, section 1, "Starting with a new farm".
//
// Setup stays the owner of its own part of each page: the text that came from Setup sits between two marker lines, with a short
// fingerprint of what it was made from. When Setup changes, only the text between the markers is replaced (and only when the
// fingerprint differs, so something the agent edited inside the block is not undone for nothing). Everything outside the markers is
// left alone. A page the agent or owner has taken over (the markers gone) is never touched, and a page that was deleted is never
// made again, so nothing is ever duplicated.
//
// Which pages are ours is remembered in the change ledger: every write here is a 'page_write' by the owner whose reason starts 'seed:'
// ('seed:about' when made, 'seed:sync:about' when updated). Nothing else is stored.
import { createHash } from 'node:crypto'
import { MemoryError, writePage } from './store.js'

const START = (h) => `<!-- from-setup:start h=${h} -->`
const END = '<!-- from-setup:end -->'
const BLOCK = /<!-- from-setup:start h=([0-9a-f]+) -->[\s\S]*?<!-- from-setup:end -->/

const clean = (s) => String(s ?? '').replace(/<!--|-->/g, '').replace(/\r/g, '').trim()
const clip = (s, n, more = '') => (s.length > n ? `${s.slice(0, n).trimEnd()}…${more}` : s)
const fingerprint = (x) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 10)
const block = (h, body) => `${START(h)}\n## From Setup\n${body}\n${END}`

function aboutBodies(p) {
  const place = [p.town, p.county].map(clean).filter(Boolean).join(', ')
  const lines = [`- Farm: ${clean(p.name)}`]
  if (clean(p.farm_type)) lines.push(`- What they grow and sell: ${clean(p.farm_type)}`)
  if (place) lines.push(`- Where: ${place}`)
  if (p.team_size !== null && p.team_size !== undefined) lines.push(`- Team size: ${p.team_size}`)
  if (clean(p.website)) lines.push(`- Website: ${clean(p.website)}`)
  const about = clean(p.about)
  const head = lines.join('\n')
  const extras = [p.farm_type, place, p.team_size, p.website, about].some((x) => x !== null && x !== undefined && clean(x) !== '')
  if (!extras) return null                                       // just a name: nothing worth a page
  return {
    hash: fingerprint([p.name, p.farm_type, place, p.team_size, p.website, about]),
    page: about ? `${head}\n\nIn the owner's words:\n${about}` : head,
    prompt: about ? `${head}\n\nIn the owner's words:\n${clip(about, 1200)}` : head,
  }
}

function rulesBodies(p, path) {
  const notes = clean(p.ai_notes)
  if (!notes) return null
  return {
    hash: fingerprint(notes),
    page: `Notes the owner wrote for the assistant:\n${notes}`,
    prompt: `Notes the owner wrote for the assistant:\n${clip(notes, 2500, ` (all of it is on ${path})`)}`,
  }
}

function peopleBodies(staff) {
  const people = staff.slice(0, 60).map((s) => ({ name: clean(s.name), job: clean(s.job) })).filter((s) => s.name)
  if (!people.length) return null
  return { hash: fingerprint(people), page: people.map((s) => `- ${s.name}${s.job ? `: ${s.job}` : ''}`).join('\n'), prompt: null }
}

// the pages Setup writes. `body(profile, staff)` gives null when Setup has nothing for that page.
const PAGES = [
  {
    key: 'about', path: '/farm/about-the-farm', title: 'About the farm', slot: 'farm',
    summary: 'The farm in the owner\'s own words from Setup: what it grows, where, and how big the team is.',
    folder: ['How the farm runs: its history, equipment and suppliers.'],
    body: (p) => aboutBodies(p),
  },
  {
    key: 'rules', path: '/farm/rules-and-preferences', title: 'Rules and preferences', slot: 'rules',
    summary: 'What the assistant must never get wrong, and how the owner likes things done (from the Setup notes).',
    folder: ['How the farm runs: its history, equipment and suppliers.'],
    body: (p) => rulesBodies(p, '/farm/rules-and-preferences'),
  },
  {
    key: 'people', path: '/people/team', title: 'The team', slot: null,
    summary: 'Who works on the farm and what they do (from Setup).',
    folder: ['Who works here and who does what.'],
    body: (p, staff) => peopleBodies(staff),
  },
]

/**
 * Write the first pages from Setup, or bring the Setup part of them up to date.
 * Cheap when nothing has changed: three reads. `today` is accepted for the same shape as the other memory calls (nothing here reads the clock).
 * Returns { seeded: true if a page was made, synced: paths of pages whose Setup part was updated }.
 */
export async function ensureSeeded(db, today) {
  void today
  const uid = db.userId
  const [prof, staffRes, seeds] = await Promise.all([
    db.query('select name, farm_type, town, county, team_size, website, about, ai_notes from farm_profile where user_id = $1', [uid]),
    db.query('select name, job from farm_staff where user_id = $1 order by id', [uid]),
    db.query(
      `select substring(c.after->>'reason' from '[^:]+$') as key, f.id, f.path, f.content, f.prompt_text
         from agent_memory_changes c
         left join agent_files f on f.user_id = c.user_id and f.id = (c.after->'page'->>'id')::bigint
        where c.user_id = $1 and c.kind = 'page_write' and c.after->>'reason' like 'seed:%' order by c.id`, [uid]),
  ])
  const profile = prof.rows[0]
  if (!profile) return { seeded: false, synced: [] }            // no Setup at all
  const staff = staffRes.rows
  const known = new Map()                                       // key -> its page now, or null when it was deleted
  for (const r of seeds.rows) if (r.id || !known.has(r.key)) known.set(r.key, r.id ? r : null)

  let seeded = false
  const synced = []
  for (const spec of PAGES) {
    const made = spec.body(profile, staff)
    try {
      if (known.has(spec.key)) {
        const page = known.get(spec.key)
        if (!page) continue                                     // deleted since: not made again
        const m = BLOCK.exec(page.content)
        if (!m) continue                                        // taken over by the agent or owner: hands off
        const next = made ?? { hash: 'none', page: 'Nothing is written in Setup for this any more.', prompt: 'Nothing is written in Setup for this any more.' }
        if (m[1] === next.hash) continue
        const fields = { path: page.path, actor: 'owner', reason: `seed:sync:${spec.key}`, content: page.content.replace(BLOCK, () => block(next.hash, next.page)) }
        if (page.prompt_text && BLOCK.test(page.prompt_text) && next.prompt !== null) {
          fields.prompt_text = page.prompt_text.replace(BLOCK, () => block(next.hash, next.prompt))
        }
        const w = await writePage(db, fields)
        if (w.changeId) synced.push(w.page.path)
      } else if (made) {
        const { rows: [there] } = await db.query('select 1 as x from agent_files where user_id = $1 and path = $2', [uid, spec.path])
        if (there) continue                                     // the agent already has a page there: no duplicate
        const w = await writePage(db, {
          path: spec.path, title: spec.title, summary: spec.summary, content: block(made.hash, made.page),
          ...(spec.slot ? { prompt_slot: spec.slot, prompt_text: block(made.hash, made.prompt) } : {}),
          folder_description: spec.folder[0], actor: 'owner', reason: `seed:${spec.key}`,
        })
        if (w.created) seeded = true
      }
    } catch (e) {
      if (!(e instanceof MemoryError)) throw e                  // e.g. a card number typed into the notes: that page is skipped, not saved
    }
  }
  return { seeded, synced }
}

/**
 * True while the farm's memory is still the start of one: fewer than 4 pages that Setup did not write, and the agent has not saved a page yet.
 * (The agent then asks its first-chat questions.)
 */
export async function isNewFarm(db) {
  const { rows: [r] } = await db.query(
    `select (select count(*)::int from agent_files f
              where f.user_id = $1 and not exists (select 1 from agent_memory_changes c
                     where c.user_id = f.user_id and c.kind = 'page_write' and c.after->>'reason' like 'seed:%' and (c.after->'page'->>'id')::bigint = f.id)) as own,
            exists (select 1 from agent_memory_changes where user_id = $1 and actor = 'agent' and kind = 'page_write') as agent_saved`, [db.userId])
  return r.own < 4 && !r.agent_saved
}
