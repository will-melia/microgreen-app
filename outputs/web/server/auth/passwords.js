import argon2 from 'argon2'

// argon2id, parameters at/above OWASP's recommended minimums.
const OPTS = { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 }

export const hashPassword = (pw) => argon2.hash(pw, OPTS)

export async function verifyPassword(hash, pw) {
  try { return await argon2.verify(hash, pw) } catch { return false }
}
export const needsRehash = (hash) => argon2.needsRehash(hash, OPTS)

// Verified against when the account doesn't exist, so response time doesn't reveal which emails are registered.
const dummy = await hashPassword('dummy-password-for-timing-equalisation')
export const burnTime = (pw) => verifyPassword(dummy, pw)

const COMMON = new Set(['password1234', 'passwordpassword', '123456789012', 'qwertyuiop12', 'iloveyou1234',
  'microgreens1', 'microgreens12', 'curriotthill', 'letmein123456', 'administrator'])

/** NIST 800-63B style: length over composition rules. Returns an error string or null. */
export function passwordProblem(pw, { email } = {}) {
  if (typeof pw !== 'string') return 'Password is required.'
  if ([...pw].length < 12) return 'Password must be at least 12 characters.'
  if (pw.length > 128) return 'Password must be at most 128 characters.'
  const lower = pw.toLowerCase()
  if (COMMON.has(lower) || /^(.)\1+$/.test(pw)) return 'That password is too easy to guess.'
  if (email && (lower === email.toLowerCase() || lower.includes(email.split('@')[0].toLowerCase()) && email.split('@')[0].length >= 6)) {
    return 'Password must not contain your email address.'
  }
  return null
}
