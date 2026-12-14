---
schema: 2
name: curriott-hill-farm-deploy
description: Putting Curriott Hill Farm online - host, settings, moving the farm's data, sign-in and email addresses, backups, inviting the first farms
tags: [curriott-hill-farm, deploy, hosting, backups]
scope: project
type: reference
collection: active
---

# Putting it online

One Docker image (`Dockerfile`) serves the pages and the API from one address. It updates the database by itself each
time it starts, and once a day deletes old security records and checks subscriptions against Stripe.

Any host that runs a Dockerfile and gives you a Postgres database will do. Render, in its Frankfurt region, is a
reasonable first choice: it did not cost much when checked on 14 December 2026 (database from about $6 a month, plus a
small web service). Check the prices and the region when you sign up.

**Not yet tried:** building the image itself (there is no Docker on the farm Mac) and Postgres 16 or newer (the Mac has
14). The same steps were rehearsed without Docker, with a database owner that is not a superuser.

## 1. Make the database, and move the farm into it

Create a Postgres database in the EU. **Before** creating the web service (so the database is still empty), copy the
farm across from the Mac, using the database's *external* address:

```sh
pg_dump --format=custom --no-owner --no-privileges -f ~/microgreen-backups/move.dump microgreen
pg_restore --no-owner --no-privileges -d 'postgresql://...external address...' ~/microgreen-backups/move.dump
```

Do this on the day you switch over. Anything typed into the Mac copy afterwards stays on the Mac.

## 2. Make the web service

From the GitHub repository, root directory `outputs/web`, runtime Docker, health check path `/api/health`. Settings:

| Setting | Value |
|---|---|
| `DATABASE_URL` | the database's internal address |
| `APP_ORIGIN` | the address people use, e.g. `https://app.curriotthillfarm.co.uk` |
| `AUTH_JWT_PRIVATE_KEY` | from `npm run auth:keygen` on the Mac; keep it secret |
| `RESEND_API_KEY`, `MAIL_FROM` | from Resend; `MAIL_FROM` must use a domain verified there |
| `OPENROUTER_API_KEY` | for the assistant; set a monthly spending limit on the key in OpenRouter |
| `TRUST_PROXY` | `1` |
| `OPEN_REGISTRATION` | `false` while only invited farms should join |
| `PORT` | only if the host does not set it |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | for "Sign in with Google" |
| `STRIPE_*` | only when taking payments; see `STRIPE.md` |

It refuses to start, and says why, if one of the essential ones is missing.

## 3. Point the addresses at it

- **Domain:** add the host's `CNAME` record for `app.` at whoever looks after curriotthillfarm.co.uk.
- **Google:** add `https://your.address/api/auth/oauth/google/callback` as an authorised redirect address.
- **Stripe (when taking payments):** add the webhook `https://your.address/api/stripe/webhook`.

## 4. Backups

Turn on the host's own backups. Also keep a copy of your own, daily, from the Mac:

```sh
DATABASE_URL='postgresql://...external address...' sh scripts/backup.sh
```

It keeps 30 days in `~/microgreen-backups`. The `pg_dump` on the Mac must be at least as new as the host's Postgres
(`brew install postgresql@17`, for a version 17 database). To check a copy can be restored, make an empty database and
run `pg_restore --no-owner --no-privileges -d <its address> <the file>`, then `npm run db:migrate` against it.

Add a free uptime check on `https://your.address/api/health` that emails you when it fails.

## 5. Before anyone else joins

- Fill in `HOSTING` in `src/legal/parts.jsx` (who hosts it, which country, how long backups are kept).
- Add your street address in `shared/company.js`, and see `LEGAL.md`.
- Invite a farm from the host's shell: `npm run auth:invite -- them@example.com`.

## Updating

Push to the branch the host watches. It builds the new copy, checks `/api/health`, then swaps over.
