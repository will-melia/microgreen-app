// The two things that need doing once a day on a hosted copy, run by the server itself so no scheduler has to be set up:
// old security records are deleted (the privacy notice promises 90 days), and every subscription is checked against Stripe
// in case a webhook never arrived. Both are safe to run as often as you like.
import { pool } from './db.js'
import { reconcileAll, stripeReady } from './stripe.js'

export const purgeAudit = async () => (await pool.query("delete from audit_log where at < now() - interval '90 days'")).rowCount

export async function dailyJobs() {
  const purged = await purgeAudit()
  const results = stripeReady() ? await reconcileAll() : []
  return { purged, checked: results.length, attention: results.filter((r) => r.change === 'failed' || r.review?.length) }
}

export function startDailyJobs() {
  const run = () => dailyJobs().then(({ purged, checked, attention }) => {
    console.log(`daily: purged ${purged} security records, checked ${checked} subscriptions`)
    for (const a of attention) console.error(`daily: look at the subscription of user ${a.user_id} (npm run stripe:review)`)
  }).catch((e) => console.error('daily jobs failed:', e.message))
  setTimeout(run, 60_000).unref()
  setInterval(run, 24 * 3600_000).unref()
}
