import { createHash } from 'node:crypto'

export const deleteName = (name) => /^(delete|remove)_/.test(name)
const holidays = new Set(['book_farm_holiday', 'change_holiday'])
export const asksFirst = (name) => deleteName(name) || holidays.has(name) || ['set_holiday_order_choices', 'memory_folder', 'replace_order'].includes(name)

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

export const hashArgs = (value) => createHash('sha256').update(canonical(value)).digest('hex')

export async function proposalFor(spec, args, prepared, ctx) {
  if (spec.name === 'change_holiday' && prepared.before.customer_id && prepared.before.customer_id === prepared.body.customer_id) return null
  if (holidays.has(spec.name)) {
    const preview = await ctx.call('POST', '/api/breaks/preview', { body: { ...prepared.body, ...(args.id && { id: args.id }) } })
    return spec.impact(preview, args, prepared)
  }
  if (deleteName(spec.name) || (spec.name === 'memory_folder' && args.action === 'remove')) {
    return { summary: await spec.confirm?.(args, prepared, ctx) || spec.summary }
  }
  if (spec.name === 'set_holiday_order_choices' && Object.values(prepared.body.choices).includes('cancel')) {
    return { summary: await spec.confirm(args, prepared, ctx) }
  }
  if (spec.name === 'replace_order' && prepared.before.removed.length) {
    return { summary: spec.confirm(args, prepared, ctx) }
  }
  return null
}

export function affirmative(message) {
  const text = message?.trim().toLowerCase() ?? ''
  return /^(?:yes|yep|yeah|ok(?:ay)?|go ahead|please (?:do|go ahead)|confirm(?:ed)?|do it)(?:,? (?:please|go ahead|do it))?[.!]*$/.test(text)
}

export const questionFor = (summary) => summary.trim().replace(/[.?!]+$/, '') + '?'

// Only the last question displayed in this chat can be approved. An intervening
// message retires it. The normal gate still checks the fresh target and impact.
export async function pendingAction(db, chat, message, previous) {
  if (!chat) return
  const reply = previous?.role === 'assistant' ? previous.content : ''
  const { rows } = await db.query(
    `delete from agent_proposals where user_id = app_user() and chat_id = $1
     returning tool, args_hash, pending, expires_at > now() as live`, [chat])
  const matches = rows.filter((r) => r.pending?.question === reply)
  if (matches.length !== 1) return
  if (/^(no|nope|cancel|leave it|stop)[.!]?$/i.test(message)) return { answer: 'OK, left it alone.' }
  if (!affirmative(message)) return
  return matches[0].live ? matches[0] : { answer: 'That request expired. Nothing changed.' }
}

export async function gateConfirmation(ctx, tool, args, proposal) {
  if (!proposal) return null
  const { db, chatId, requestId, message } = ctx
  const hash = hashArgs({ args, summary: proposal.summary, impact: proposal.impact })
  if (ctx.approval) {
    if (ctx.approval.tool === tool && ctx.approval.args_hash === hash) return null
    return { ok: false, error: 'The records changed since I asked. Nothing was saved.' }
  }
  const allowed = await db.tx(async (client) => {
    await client.query('delete from agent_proposals where user_id = app_user() and expires_at <= now()')
    if (ctx.approval === undefined && affirmative(message)) {
      const used = await client.query(
        `delete from agent_proposals
          where user_id = app_user() and chat_id = $1 and tool = $2 and args_hash = $3
            and request_id <> $4 and expires_at > now() returning tool`,
        [chatId, tool, hash, requestId],
      )
      if (used.rowCount) return true
    }
    await client.query(
      `insert into agent_proposals (user_id, chat_id, tool, args_hash, request_id, expires_at, pending)
        values (app_user(), $1, $2, $3, $4, now() + interval '30 minutes', $5)
        on conflict (user_id, chat_id, tool, args_hash) do update
          set request_id = excluded.request_id, expires_at = excluded.expires_at, pending = excluded.pending`,
      [chatId, tool, hash, requestId, { args: args.args, question: questionFor(proposal.summary) }],
    )
    return false
  })
  return allowed ? null : { ok: false, needs_confirmation: true, summary: proposal.summary }
}
