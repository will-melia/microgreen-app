// Usage:
//   npm run auth:keygen
//   AUTH_PASSWORD='...' npm run auth:owner -- you@example.com "Your Name"
//   npm run auth:purge            (deletes audit_log rows older than 90 days)
import 'dotenv/config'
import { pool } from './db.js'

const [cmd, ...args] = process.argv.slice(2)

async function main() {
  if (cmd === 'keygen') {
    const { generatePem } = await import('./auth/keys.js')
    console.log(generatePem().trim().replace(/\n/g, '\\n'))
    console.log('\n# Put the line above in AUTH_JWT_PRIVATE_KEY (required in production).')
  } else if (cmd === 'create-owner') {
    const { hashPassword, passwordProblem } = await import('./auth/passwords.js')
    const { normEmail, normName } = await import('./auth/validate.js')
    const email = normEmail(args[0]); const name = normName(args[1])
    const pw = process.env.AUTH_PASSWORD
    if (!email || !name || !pw) throw new Error('Usage: AUTH_PASSWORD=... create-owner <email> "<display name>"')
    const problem = passwordProblem(pw, { email })
    if (problem) throw new Error(problem)
    await pool.query(
      "insert into users (email, email_verified_at, display_name, password_hash, role) values ($1, now(), $2, $3, 'owner')",
      [email, name, await hashPassword(pw)])
    console.log(`Created owner ${email}`)
  } else if (cmd === 'purge') {
    const { rowCount } = await pool.query("delete from audit_log where at < now() - interval '90 days'")
    console.log(`Purged ${rowCount} audit rows`)
  } else {
    throw new Error('Commands: keygen | create-owner | purge')
  }
}
main().then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1) })
