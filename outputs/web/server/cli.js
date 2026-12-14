// Usage:
//   npm run auth:keygen
//   AUTH_PASSWORD='...' npm run auth:owner -- you@example.com "Your Name"
//   npm run auth:invite -- them@example.com   (prints a sign-up link and emails it; works with sign-up closed)
//   npm run auth:purge            (deletes audit_log rows older than 90 days; the hosted server also does this daily)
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
  } else if (cmd === 'invite') {
    const { createInvite } = await import('./auth/admin.js')
    const { sendMail } = await import('./auth/mailer.js')
    const { normEmail } = await import('./auth/validate.js')
    const { APP_NAME } = await import('../shared/app.js')
    const email = normEmail(args[0])
    if (!email) throw new Error('Usage: invite <email>')
    if ((await pool.query('select 1 from users where lower(email)=$1', [email])).rowCount) throw new Error('That person already has an account.')
    const link = await createInvite({ email, role: 'member' })
    console.log(`Invitation link (7 days, one use):\n${link}`)
    await sendMail({ to: email, subject: `You have been invited to ${APP_NAME}`, text: `Set up your account within 7 days:\n${link}` })
      .catch((e) => console.log(`The email did not go (${e.message}). Send them the link yourself.`))
  } else if (cmd === 'purge') {
    const { purgeAudit } = await import('./jobs.js')
    console.log(`Purged ${await purgeAudit()} audit rows`)
  } else {
    throw new Error('Commands: keygen | create-owner | invite | purge')
  }
}
main().then(() => pool.end()).catch((e) => { console.error(e.message); process.exit(1) })
