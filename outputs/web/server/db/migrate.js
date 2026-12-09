import 'dotenv/config'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from '../db.js'

const dir = dirname(fileURLToPath(import.meta.url))

// Files are numbered (00_functions, 01_auth, 02_profile ...) and applied in name order; all are idempotent, so
// re-running is safe. Two runs at once (tests, or two servers booting) take the same advisory lock and queue up.
export async function migrate() {
  const files = readdirSync(dir).filter((f) => /^\d\d_.*\.sql$/.test(f)).sort()
  const client = await pool.connect()
  try {
    await client.query('select pg_advisory_lock(727001)')
    for (const f of files) {
      await client.query(readFileSync(join(dir, f), 'utf8'))
      if (process.env.NODE_ENV !== 'test') console.log(`applied ${f}`)
    }
  } finally {
    await client.query('select pg_advisory_unlock(727001)').catch(() => {})
    client.release()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate().then(() => pool.end()).catch((e) => { console.error(e); process.exit(1) })
}
