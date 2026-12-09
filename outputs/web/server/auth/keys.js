import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { calculateJwkThumbprint, exportJWK } from 'jose'
import { config } from '../config.js'

// Access tokens are signed with Ed25519 (EdDSA). Asymmetric on purpose: the CLI, Muse and
// Claude Code integrations can verify tokens from /.well-known/jwks.json without ever
// holding a secret that could mint them.
const devKeyFile = join(dirname(fileURLToPath(import.meta.url)), '..', '.dev-jwt-key.pem')

export function generatePem() {
  return generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })
}

function loadPem() {
  const fromEnv = process.env.AUTH_JWT_PRIVATE_KEY
  if (fromEnv) return fromEnv.replace(/\\n/g, '\n')
  if (config.prod) {
    throw new Error('AUTH_JWT_PRIVATE_KEY is required in production (run: npm run auth:keygen)')
  }
  if (config.test) return generatePem()                      // ephemeral per test run
  if (!existsSync(devKeyFile)) writeFileSync(devKeyFile, generatePem(), { mode: 0o600 })
  return readFileSync(devKeyFile, 'utf8')
}

const privateKey = createPrivateKey(loadPem())
export const publicKey = createPublicKey(privateKey)
export const signingKey = privateKey
const jwk = await exportJWK(publicKey)
export const kid = await calculateJwkThumbprint(jwk)
export const jwks = { keys: [{ ...jwk, kid, alg: 'EdDSA', use: 'sig' }] }
