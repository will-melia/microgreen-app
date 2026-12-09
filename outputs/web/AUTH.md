# Authentication

Invite-only multi-user auth: Express 5 + Postgres. Short-lived JWT access tokens, rotating refresh tokens, optional Google sign-in.

## Setup
```bash
npm run db:migrate                                   # adds users, sessions, invites, audit tables
AUTH_PASSWORD='long passphrase' npm run auth:owner -- you@example.com "Your Name"
npm run server & npm run dev                         # sign in at http://localhost:5173
npm test                                             # needs database `microgreen_test` (never touches dev data)
```
Production env: `NODE_ENV=production`, `AUTH_JWT_PRIVATE_KEY` (from `npm run auth:keygen`), `APP_ORIGIN` (https URL), `TRUST_PROXY` (e.g. `1`), `RESEND_API_KEY` and `MAIL_FROM` (sender on a domain verified in Resend; without them dev prints emails to the console and production refuses to send).
Google (optional): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; redirect URI `${APP_ORIGIN}/api/auth/oauth/google/callback`.

## Design
- **Access token**: JWT, EdDSA (Ed25519), 10 min, `iss/aud/sub/exp/jti`, `typ: at+jwt`. Algorithm pinned on verify. Public keys at `/.well-known/jwks.json` so the CLI/Muse/Claude Code can verify offline. Held in browser memory only.
- **Refresh token**: opaque 256-bit, only its SHA-256 stored. Rotated on every use; replaying a used token revokes that whole login (theft detection). 14-day sliding, 30-day hard cap. Web: HttpOnly + SameSite=Strict + Secure(prod) cookie scoped to `/api/auth`, plus Origin check (CSRF). CLI: send `"client":"cli"` and keep the token from the JSON body.
- **Passwords**: argon2id, 12–128 chars, no composition rules. Per-account lockout (8 fails → 15 min) plus per-IP rate limits. One generic error for unknown email / wrong password / locked / disabled; dummy hash keeps timing equal.
- **Joining**: anyone can register (email confirmed by an emailed link before any account exists; same response whether or not the email is taken). `OPEN_REGISTRATION=false` closes it; the platform owner can still invite people (`/api/admin/invites`).
- **One login = one farm**: there are no shared team logins. After sign-up each person fills in their own details and farm profile (name, address, team size, staff list by name only) plus a free-text box for the future AI agent. All data is private to that user: every query runs as the signed-in user under Postgres row-level security (`server/db.js`, `server/db/10_security.sql`). Roles `owner`/`admin`/`member` are platform roles for running the app (invites, disabling accounts), not farm roles.
- **Reset / change password**: signs out every other device. Reset tokens 30 min, single use, always the same response.
- **Stored personal data**: email, display name, optional phone (E.164, unverified), password hash, login timestamps; audit log has IP + user agent (`npm run auth:purge` deletes >90 days). `DELETE /api/auth/me` erases the account.
- **Not yet done**: phone verification/SMS, MFA, key rotation (single signing key), Google flow untested against real Google.
