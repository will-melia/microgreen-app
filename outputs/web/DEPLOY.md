---
schema: 2
name: curriott-hill-farm-deploy
description: The tracker at www.curriotthillfarm.co.uk/tracker - Railway project, what is set up, what is left, backups, inviting farms
tags: [curriott-hill-farm, deploy, railway, cloudflare, backups]
scope: project
type: reference
collection: active
---

# Putting it online: www.curriotthillfarm.co.uk/tracker

The farm website (Cloudflare Pages, `curriott-hill-microgreens`) passes `/tracker` to the app on Railway, using
`functions/tracker/[[path]].js` in the website's folder. The address starts `www.`: without it, GoDaddy's forwarding only
passes on the front page.

## Set up on 14 December 2026

- Railway project `bubbly-youthfulness` (the owner's account, on the free trial: $5 or 30 days, then Hobby at $5 a month).
- `Postgres` (version 18) and the app service `tracker`, both in EU West (Amsterdam). App address:
  `https://tracker-production-04ce489e.up.railway.app`. Root directory `/outputs/web`, health check `/api/health`.
- Variables on `tracker`: `APP_ORIGIN`, `BASE_PATH=/tracker/`, `TRUST_PROXY=1`, `OPEN_REGISTRATION=false`,
  `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `MAIL_FROM`, `GOOGLE_CLIENT_ID`.
- Google sign-in accepts `https://www.curriotthillfarm.co.uk/tracker/api/auth/oauth/google/callback`.
- Resend has the domain `curriotthillfarm.co.uk` (Ireland); its DNS records are below.
- `tracker` builds from `will-melia/microgreen-app`, branch `trial-and-payments`; Railway's GitHub app can see that
  repository only. The image builds, and the database set itself up on Postgres 18. The app stops at start until the
  secrets below are in.

## Left to do, in this order

1. **Secrets** (`RESEND_API_KEY`, `OPENROUTER_API_KEY`, `GOOGLE_CLIENT_SECRET`, `PROXY_SECRET`, `AUTH_JWT_PRIVATE_KEY`):
   `sh scripts/go_live_secrets.sh <the live .env>`, paste into the `tracker` Raw Editor, update and deploy.
2. **Data:** Postgres, Settings, Add Public Access; copy `DATABASE_PUBLIC_URL`; `sh scripts/move_farm.sh`; then remove
   public access. Restart `tracker` after the move, so it updates the moved database. Anything typed into the Mac copy
   afterwards stays on the Mac.
3. **DNS** at GoDaddy (do not add Resend's *receiving* MX record: it would clash with the farm's email):

   | Type | Name | Value |
   |---|---|---|
   | TXT | `resend._domainkey` | the `p=...` value on the Resend domain page |
   | CNAME | `send` | `send.forge.rmta.net` |
   | CNAME | `rsend` | `rsend-euw1.forge.rmta.net` |

4. **Website:** set the Pages secret `TRACKER_URL` to the Railway address, and publish the website folder
   (`wrangler pages deploy dist --project-name curriott-hill-microgreens`). Check what else has changed in that folder
   first, as all of it goes live.
5. Sign in at the new address and check the farm is there.

## Backups

Railway's scheduled backups need its Pro plan. On Hobby, keep a daily copy from the Mac:

```sh
DATABASE_URL='<DATABASE_PUBLIC_URL>' sh scripts/backup.sh
```

This needs public access on the database, and a `pg_dump` at least as new as the database (`brew install libpq` for
version 18; the Mac has 14). It keeps 30 days in `~/microgreen-backups`.

## Before anyone else joins

- Set a monthly spending limit on the key in OpenRouter.
- Fill in `HOSTING` in `src/legal/parts.jsx` (Railway, the Netherlands, how long backups are kept).
- Add your street address in `shared/company.js`, and see `LEGAL.md`.
- Payments are off: no `STRIPE_*` variables yet (see `STRIPE.md`).
- Invite a farm from the Mac:
  `DATABASE_URL=... APP_ORIGIN=https://www.curriotthillfarm.co.uk/tracker RESEND_API_KEY=... MAIL_FROM=... npm run auth:invite -- them@example.com`

## Good to know

- The tracker shares an address with the farm website, so a script added to the website could act as someone signed in to
  the tracker. Only add scripts you trust.
- A push to `trial-and-payments` may deploy to Railway.
