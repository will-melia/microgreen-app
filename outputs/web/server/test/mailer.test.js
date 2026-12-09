import assert from 'node:assert/strict'
import { it } from 'node:test'

process.env.NODE_ENV = 'test'
const { sendMail } = await import('../auth/mailer.js')

it('posts to Resend with bearer key and a single recipient', async () => {
  process.env.MAILER_STUBBED_FETCH = '1'; process.env.RESEND_API_KEY = 're_test_key'; process.env.MAIL_FROM = 'App <no-reply@example.com>'
  const real = globalThis.fetch; let seen
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response('{}', { status: 200 }) }
  try {
    await sendMail({ to: 'a@example.com', subject: 'Hi', text: 'Body' })
    assert.equal(seen.url, 'https://api.resend.com/emails')
    assert.equal(seen.init.headers.authorization, 'Bearer re_test_key')
    assert.deepEqual(JSON.parse(seen.init.body).to, ['a@example.com'])
    globalThis.fetch = async () => new Response('{}', { status: 422 })
    await assert.rejects(sendMail({ to: 'a@example.com', subject: 'x', text: 'y' }), /422/)
  } finally { globalThis.fetch = real; delete process.env.MAILER_STUBBED_FETCH; delete process.env.RESEND_API_KEY; delete process.env.MAIL_FROM }
})
