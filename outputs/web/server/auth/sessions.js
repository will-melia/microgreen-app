import { randomUUID } from 'node:crypto'
import { config } from '../config.js'
import { pool, tx } from '../db.js'
import { audit } from './audit.js'
import { hashToken, newOpaqueToken, signAccessToken } from './tokens.js'

const ua = (req) => req?.get?.('user-agent')?.slice(0, 300) ?? null

async function insertRefresh(client, user, req, { familyId, absoluteExpiresAt }) {
  const raw = newOpaqueToken()
  const now = Date.now()
  const abs = absoluteExpiresAt ?? new Date(now + config.refreshAbsoluteSec * 1000)
  const expires = new Date(Math.min(now + config.refreshIdleSec * 1000, abs.getTime()))
  await client.query(
    `insert into refresh_tokens (family_id, user_id, token_hash, expires_at, absolute_expires_at, user_agent, ip)
     values ($1,$2,$3,$4,$5,$6,$7)`,
    [familyId ?? randomUUID(), user.id, hashToken(raw), expires, abs, ua(req), req?.ip ?? null]
  )
  return { refreshToken: raw, refreshExpiresAt: expires }
}

/** New login session: a fresh refresh-token family plus a short-lived access token. */
export async function startSession(user, req, client = pool) {
  const r = await insertRefresh(client, user, req, {})
  return { ...r, accessToken: await signAccessToken(user), expiresIn: config.accessTtlSec }
}

/**
 * Exchange a refresh token for a new pair (rotation). Each token works once.
 * Re-presenting an already-used token outside the grace window means it was likely stolen,
 * so the whole family (every token from that login) is revoked.
 */
export async function rotateSession(raw, req) {
  const out = await tx(async (c) => {
    const { rows: [t] } = await c.query('select * from refresh_tokens where token_hash=$1 for update', [hashToken(raw)])
    if (!t || t.revoked_at) return { fail: 'invalid' }
    const now = Date.now()
    if (t.used_at) {
      if (now - t.used_at.getTime() < config.refreshGraceSec * 1000) return { fail: 'grace' }
      await c.query('update refresh_tokens set revoked_at=now() where family_id=$1 and revoked_at is null', [t.family_id])
      return { fail: 'reuse', userId: t.user_id }
    }
    if (t.expires_at.getTime() <= now || t.absolute_expires_at.getTime() <= now) return { fail: 'expired' }
    const { rows: [user] } = await c.query("select * from users where id=$1 and status='active'", [t.user_id])
    if (!user) return { fail: 'invalid' }
    await c.query('update refresh_tokens set used_at=now() where id=$1', [t.id])
    const r = await insertRefresh(c, user, req, { familyId: t.family_id, absoluteExpiresAt: t.absolute_expires_at })
    return { user, ...r }
  })
  if (out.fail === 'reuse') await audit('refresh_reuse_detected', { req, userId: out.userId })
  if (out.fail) return out.fail === 'grace' ? { raced: true } : null
  return { ...out, accessToken: await signAccessToken(out.user), expiresIn: config.accessTtlSec }
}

export async function revokeFamilyByToken(raw) {
  await pool.query(
    `update refresh_tokens set revoked_at=now() where revoked_at is null and family_id =
       (select family_id from refresh_tokens where token_hash=$1)`, [hashToken(raw)])
}

export const revokeAllForUser = (userId, client = pool) =>
  client.query('update refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null', [userId])

// ---- cookie helpers (web clients). CLI/API clients receive the refresh token in the JSON body instead.
const cookieBase = () => ({ httpOnly: true, secure: config.prod, sameSite: 'strict', path: `${config.basePath}/api/auth` })
export const setRefreshCookie = (res, raw, expires) => res.cookie(config.cookieName, raw, { ...cookieBase(), expires })
export const clearRefreshCookie = (res) => res.clearCookie(config.cookieName, cookieBase())

export function publicUser(u, providers = []) {
  return {
    id: u.id, email: u.email, displayName: u.display_name, phone: u.phone ?? null,
    role: u.role, emailVerified: !!u.email_verified_at, hasPassword: !!u.password_hash,
    providers, createdAt: u.created_at,
    onboarded: !!u.onboarded_at,
  }
}
