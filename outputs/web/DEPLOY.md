---
schema: 2
name: curriott-hill-farm-deploy
description: Putting the tracker online at www.curriotthillfarm.co.uk/tracker on Cloudflare - database, moving the farm's data, settings, backups, inviting the first farms
tags: [curriott-hill-farm, deploy, cloudflare, neon, backups]
scope: project
type: reference
collection: active
---

# Putting it online: www.curriotthillfarm.co.uk/tracker

Three pieces:

| Piece | What it is |
|---|---|
| Farm website | The existing Cloudflare Pages project `curriott-hill-microgreens`. Its `functions/tracker/[[path]].js` passes `/tracker` on. |
| The app | A Cloudflare Worker, `curriott-tracker` (`wrangler.jsonc`, `cloudflare/worker.js`), running the `Dockerfile` in one Cloudflare Container. It has no public address of its own. |
| The database | Postgres at Neon, in London. Cloudflare has no Postgres of its own. |

The address starts `www.`. Without it, GoDaddy's forwarding only passes on the front page: `/tracker` gives "not found".

**Cost** (from the price pages on 14 December 2026; check again when signing up): Workers Paid is $5 a month and includes
some container time. A few farms should come to about $5 to $8 a month, more if the app never sleeps. Neon's free plan is
enough to start: 1 GB, but it can only be rolled back 6 hours, so keep your own backups.

**Not yet tried:** building the image (there is no Docker on the farm Mac, so Cloudflare builds it), Postgres 16 or newer
(the Mac has 14), and the app inside a real Cloudflare Container. The `/tracker` address was tried on the Mac behind a
local copy of the farm website.

## 1. Accounts (the owner does these)

- Cloudflare: Workers & Pages, upgrade to **Workers Paid**.
- Neon (neon.com): a project in **AWS Europe (London)**. Copy the **direct** connection string, not the "pooled" one:
  the app sets the farm's time zone as it connects, which the pooled one is not expected to accept.

## 2. Move the farm into the database

Do this **before** the app first starts, so the database is still empty, and on the day you switch over: anything typed
into the Mac copy afterwards stays on the Mac.

```sh
psql 'postgresql://...neon...' -c 'create role microgreen_app nologin noinherit'
pg_dump --format=custom --no-owner --no-privileges -f ~/microgreen-backups/move.dump microgreen
pg_restore --no-owner --no-privileges -d 'postgresql://...neon...' ~/microgreen-backups/move.dump
```

The first time the app starts it brings the database up to date and sets the permissions.

## 3. The app

In Cloudflare, Workers & Pages: create a Worker from the GitHub repository, named `curriott-tracker`, with root directory
`outputs/web` and deploy command `npx wrangler deploy`. It builds and publishes on each push to the chosen branch.

Then add these under the Worker's **Settings, Variables and Secrets**, each as a **Secret** (they are not in the code):

| Secret | Value |
|---|---|
| `DATABASE_URL` | Neon's direct connection string |
| `AUTH_JWT_PRIVATE_KEY` | from `npm run auth:keygen` on the Mac |
| `RESEND_API_KEY`, `MAIL_FROM` | from Resend; `MAIL_FROM` must use a domain verified there |
| `OPENROUTER_API_KEY` | for the assistant; set a monthly spending limit on the key in OpenRouter |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | for "Sign in with Google" |
| `STRIPE_*` | only when taking payments; see `STRIPE.md` |

The plain settings (`APP_ORIGIN`, `TRUST_PROXY`, `OPEN_REGISTRATION`) are in `wrangler.jsonc`. The app refuses to start,
and says why in the Worker's logs, if an essential one is missing.

## 4. Point things at it

- **Farm website:** in the Pages project, Settings, Bindings, add a **Service binding** named `TRACKER` pointing to
  `curriott-tracker`. Then publish the website from its folder:
  `npm run build`, then `wrangler pages deploy dist --project-name curriott-hill-microgreens`.
  Check what else has changed in that folder first, as all of it goes live. Until the binding exists, `/tracker` just shows
  the website.
- **Email:** in Resend add the domain `curriotthillfarm.co.uk` and put the records it gives at GoDaddy. Do not switch on
  *receiving* there, which would clash with the farm's email.
- **Google:** add `https://www.curriotthillfarm.co.uk/tracker/api/auth/oauth/google/callback` as an authorised redirect
  address.
- **Stripe (when taking payments):** add the webhook `https://www.curriotthillfarm.co.uk/tracker/api/stripe/webhook`.

## 5. Backups

Keep a copy of your own, daily, from the Mac:

```sh
DATABASE_URL='postgresql://...neon...' sh scripts/backup.sh
```

It keeps 30 days in `~/microgreen-backups`. The `pg_dump` on the Mac must be at least as new as Neon's Postgres
(`brew install postgresql@17`, for a version 17 database). To check a copy can be restored, make an empty database and
run `pg_restore --no-owner --no-privileges -d <its address> <the file>`, then `npm run db:migrate` against it.

Add a free uptime check on `https://www.curriotthillfarm.co.uk/tracker/api/health`. A check more often than once an hour
keeps the app awake all month, which costs a few dollars more.

## 6. Before anyone else joins

- Fill in `HOSTING` in `src/legal/parts.jsx` (Cloudflare and Neon, the database in London, how long backups are kept).
- Add your street address in `shared/company.js`, and see `LEGAL.md`.
- Invite a farm from the Mac:
  `DATABASE_URL=... APP_ORIGIN=https://www.curriotthillfarm.co.uk/tracker RESEND_API_KEY=... MAIL_FROM=... npm run auth:invite -- them@example.com`

## Good to know

- After an hour with nobody using it the app sleeps; the next visit takes a few seconds while it wakes.
- The tracker shares an address with the farm website, so a script added to the website could act as someone signed in to
  the tracker. Only add scripts to the website that you trust. A separate address, such as
  `app.curriotthillfarm.co.uk`, would avoid this.
- Elsewhere: the `Dockerfile` runs on any host with Postgres. Build with `BASE_PATH=/` (the default) and set `APP_ORIGIN`
  to the address people use.
