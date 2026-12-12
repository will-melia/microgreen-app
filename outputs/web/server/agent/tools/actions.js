import { createHash } from 'node:crypto'
import { ApiRefusal } from './call.js'

export const callKey = (chatId, id) => 'ag' + createHash('sha1').update(`${chatId}:${id}`).digest('hex').slice(0, 24)

export async function previousCall({ db, requestId }, key, hash) {
  const { rows: [known] } = await db.query(
    `select args_hash, result from agent_actions where user_id = app_user() and call_key = $1
     union all
     select claim.args_hash, action.result
       from agent_call_claims claim left join agent_actions action using (user_id, call_key)
       where claim.user_id = app_user()
         and (claim.call_key = $1 or (claim.request_id = $2 and claim.args_hash = $3))
     limit 1`,
    [key, requestId, hash],
  )
  if (!known) return null
  if (known.args_hash !== hash) return { ok: false, error: 'That tool call number was already used for different arguments.' }
  return known.result || { ok: false, error: 'That change was already sent. Check the farm’s records before trying it again.' }
}

export async function runRecorded(ctx, spec, args, prepared, key, hash) {
  const { db, chatId, requestId } = ctx
  const claim = await db.tx(async (client) => {
    await client.query('delete from agent_call_claims where user_id = app_user() and created_at < now() - interval \'1 day\'')
    return client.query(
      `insert into agent_call_claims (user_id, call_key, request_id, args_hash)
        values (app_user(), $1, $2, $3) on conflict do nothing returning call_key`,
      [key, requestId, hash],
    )
  })
  if (!claim.rowCount) return previousCall(ctx, key, hash)
  let result
  try {
    result = spec.run ? await spec.run(args, ctx) : await execute(ctx, prepared)
    if (result?.ok === false || result?.error) throw new ApiRefusal(result.error)
  } catch (error) {
    if (error instanceof ApiRefusal) await db.query('delete from agent_call_claims where user_id = app_user() and call_key = $1', [key])
    throw error
  }
  const undo = spec.undo ? await spec.undo(result, args, prepared, ctx) : null
  const message = spec.reply(result, args, prepared, ctx)
  const answer = { ...ctx.clean(result), ok: true, message: undo || spec.historyAction ? message : `${message} That cannot be undone.` }
  await db.query(
    `insert into agent_actions (user_id, chat_id, request_id, call_key, args_hash, tool, args, result, undo)
      values (app_user(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [chatId, requestId, key, hash, spec.name, args, answer, undo],
  )
  return answer
}

export const execute = (ctx, { method, path, body, query }) => ctx.call(method, path, { body, query })
export const native = (result, args, prepared, ctx) => ({ method: 'POST', path: '/api/undo', body: { key: ctx.key } })
export const inverse = (method, path, body) => ({ method, path, body })

export async function recentActions({ limit = 10 }, { db, chatId }) {
  const { rows } = await db.query(
    `select id, tool, result->>'message' as message, created_at::text, undone_at::text,
            (undo is not null and undo_started_at is null and undone_at is null) as can_undo
       from agent_actions where user_id = app_user() and chat_id = $1 order by id desc limit $2`,
    [chatId, limit],
  )
  return { items: rows }
}

export async function undoAction({ id }, ctx) {
  const { db, chatId } = ctx
  const { rows: [action] } = await db.query(
    `with target as (
       select id, undo, result->>'message' as message from agent_actions
        where user_id = app_user() and chat_id = $1 and ($2::bigint is null or id = $2)
          and tool not in ('undo_last_action', 'memory_undo') and undone_at is null
        order by id desc limit 1
     ), claimed as (
       update agent_actions set undo_started_at = now()
        from target where agent_actions.id = target.id and user_id = app_user()
          and agent_actions.undo is not null and undo_started_at is null and undone_at is null
        returning agent_actions.id
     )
     select target.*, claimed.id is not null as claimed from target left join claimed using (id)`,
    [chatId, id ?? null],
  )
  if (!action) throw new ApiRefusal('There is no matching change to undo in this chat.')
  if (!action.undo) throw new ApiRefusal(id == null ? 'The most recent change cannot be undone.' : 'That change cannot be undone.')
  if (!action.claimed) throw new ApiRefusal('That undo has already been sent. Check the farm’s records before trying it again.')
  try {
    if (action.undo.memory) {
      const result = JSON.parse(await ctx.runMemory('memory_undo', { change_id: action.undo.memory }, ctx))
      if (!result.ok) throw new ApiRefusal(result.error)
    } else {
      await execute(ctx, action.undo)
    }
  } catch (error) {
    if (error instanceof ApiRefusal) await db.query('update agent_actions set undo_started_at = null where id = $1 and user_id = app_user()', [action.id])
    throw error
  }
  await db.query('update agent_actions set undone_at = now() where id = $1 and user_id = app_user()', [action.id])
  return { action_id: action.id, reversed: action.message }
}
