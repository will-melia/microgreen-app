import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { SignJWT, jwtVerify } from 'jose'
import { config } from '../config.js'
import { kid, publicKey, signingKey } from './keys.js'

export function signAccessToken(user) {
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: 'EdDSA', kid, typ: 'at+jwt' })
    .setSubject(user.id)
    .setIssuer(config.issuer)
    .setAudience(config.audience)
    .setIssuedAt()
    .setExpirationTime(`${config.accessTtlSec}s`)
    .setJti(randomUUID())
    .sign(signingKey)
}

/** Verifies signature, alg (pinned), issuer, audience, expiry and token type. Throws on any failure. */
export async function verifyAccessToken(token) {
  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ['EdDSA'],
    issuer: config.issuer,
    audience: config.audience,
    typ: 'at+jwt',
    requiredClaims: ['sub', 'exp', 'iat', 'jti'],
    clockTolerance: 5,
  })
  return payload
}

/** Opaque 256-bit random secret (refresh / invite / reset tokens). Only its hash is stored. */
export const newOpaqueToken = () => randomBytes(32).toString('base64url')
export const hashToken = (raw) => createHash('sha256').update(String(raw)).digest()
