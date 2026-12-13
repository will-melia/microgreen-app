// The upgrade prompts: trays and orders left on the free trial, the AI allowance, and a payment that failed.
// Shown at the top of a page only when there is something to say.
import { Link, useLocation } from 'react-router-dom'
import { useResource } from './data.jsx'
import { TRIAL_WARN } from '../shared/app.js'

export const BILLING = '/api/billing'

export function planNotice(billing, pathname) {
  if (!billing?.usage) return null
  const { usage, past_due: pastDue, plan } = billing
  if (pastDue) return { tone: 'bad', text: 'Your last payment did not go through.', action: 'Update card' }
  const trial = plan === 'trial'
  // the limit of the page you are on comes first; elsewhere only once it is close
  const meters = [
    { k: 'trays', page: '/trays', one: 'tray', warn: TRIAL_WARN.trays },
    { k: 'orders', page: '/orders', one: 'order', warn: TRIAL_WARN.orders },
  ].map((m) => ({ ...m, ...usage[m.k], here: pathname.startsWith(m.page) })).filter((m) => m.limit != null)
  const out = meters.find((m) => m.used >= m.limit && (m.here || pathname === '/' || pathname === '/today'))
  if (out) return { tone: 'bad', text: `Your free trial's ${out.limit} ${out.one}s are used up.`, action: 'Upgrade' }
  const near = meters.find((m) => m.used >= m.warn && m.used < m.limit)
  if (near) return { tone: 'warn', text: `${near.limit - near.used} ${near.one}${near.limit - near.used === 1 ? '' : 's'} left on your free trial.`, action: 'Upgrade' }
  const ai = usage.ai
  if (ai?.limit_pence != null && ai.used_pence >= ai.limit_pence - 1) {
    return { tone: 'warn', text: ai.period === 'week' ? 'This week’s free AI allowance is used up. It starts again on Monday.' : 'This month’s AI allowance is used up.', action: trial ? 'Upgrade' : 'See plan' }
  }
  const here = meters.find((m) => m.here)
  if (here) return { tone: '', text: `Free trial: ${here.limit - here.used} of ${here.limit} ${here.one}s left.`, action: 'Upgrade' }
  return null
}

export default function PlanBanner() {
  const { pathname } = useLocation()
  const billing = useResource(BILLING).data
  if (pathname.startsWith('/setup/billing')) return null
  const n = planNotice(billing, pathname)
  return n && <p className={`say plan-banner noprint ${n.tone}`} role="status">{n.text}<Link to="/setup/billing">{n.action}</Link></p>
}
