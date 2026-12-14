import { config } from '../config.js'

// Sends via Resend's HTTP API (no SDK needed). Set RESEND_API_KEY and MAIL_FROM
// (an address on a domain verified in Resend, e.g. "Curriott Hill Farm <no-reply@yourdomain.com>").
// Without a key, development prints the message (with its link) to the server console;
// production refuses to start sending without one.
export const outbox = []   // test runs only: lets tests read the emailed links

export async function sendMail({ to, subject, text }) {
  // Tests never reach the network (even if .env holds a real key) unless the mailer test opts in with a stubbed fetch.
  if (config.test && !process.env.MAILER_STUBBED_FETCH) { outbox.push({ to, subject, text }); return }
  const key = process.env.RESEND_API_KEY
  const from = process.env.MAIL_FROM
  if (!key || !from) {
    if (config.prod) throw new Error('RESEND_API_KEY and MAIL_FROM are required in production')
    console.log(`\n--- mail to ${to} ---\nSubject: ${subject}\n${text}\n---------------------\n`)
    return
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!res.ok) throw new Error(`Resend responded ${res.status}`)   // status only: never log the key or body
}
