# Subscriptions (Stripe)

£19 a month (the number is in `shared/app.js`). Stripe's own pages take the card (Checkout) and let a farm change it,
get receipts and cancel (customer portal). No Stripe library: `server/stripe.js` calls the API, pinned to one version.

## Set it up (test mode first)

1. In your own Stripe account, open a **sandbox** (or test mode) and copy the secret key (`sk_test_...`) from API keys.
2. Put it in `.env`: `STRIPE_SECRET_KEY=sk_test_...`
3. `npm run stripe:setup` makes the product, the monthly price and the portal settings, and prints the lines to add to `.env`.
4. `npm run db:migrate` and restart the server.
5. Sign in as an ordinary account (not the owner, who is never charged), open Setup, Plan and payments, and press Upgrade.
   Test card `4242 4242 4242 4242`, any future date, any CVC.

On your own computer this works without a webhook: the page asks the server to check with Stripe when you come back.
Renewals, failed payments and cancellations arrive **only** by webhook (or `npm run stripe:reconcile`).

## The webhook (needed on a hosted copy)

Stripe can only reach a public https address. Either:

- `npm run stripe:setup -- --webhook=https://your.domain/api/stripe/webhook` and add the printed `STRIPE_WEBHOOK_SECRET`, or
- in Stripe, Workbench, Webhooks, add the endpoint `https://your.domain/api/stripe/webhook` yourself, choose API version
  `2026-11-18.endive`, and these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
  `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`,
  `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`,
  `customer.subscription.resumed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`.
  Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.

With `NODE_ENV=production`, nothing can be bought until that secret is set.

## Settings only you can change, in the Stripe Dashboard

- Business details and public name (they appear on Checkout and receipts) and a statement descriptor.
- Payment methods: keep cards (with Apple Pay and Google Pay). Delayed methods such as direct debit mean a farm waits days.
- Billing, failed payments: turn on retries, and choose **cancel the subscription** when they all fail.
- Emails: successful payment receipts and failed payment notices.
- VAT: decide whether £19 includes it before going live. Nothing here adds tax.

## Going live

1. Finish Stripe's account verification.
2. Online (Railway): `sh scripts/stripe_live.sh`, type the live secret key at the hidden prompt, and paste what it copies
   into the `tracker` service's variables, then deploy. It makes the price, portal and webhook.
   To try payments online with pretend money first: `sh scripts/stripe_live.sh --test <the .env with your test key>`.
3. On another host: `npm run stripe:setup -- --live --webhook=https://your.domain/api/stripe/webhook`, and give the server
   the live key and the printed lines. Test and live values never mix.
4. Buy one subscription yourself from an ordinary account, check the date and the receipt, then refund it in Stripe and
   cancel the subscription.

## How access works

| Stripe says | In the app |
| --- | --- |
| Nothing paid yet (checkout open, abandoned or declined) | Free trial rules |
| Invoice paid | Full access to the end of the paid period (a day longer while the next payment is taken) |
| Renewal failed | 7 days after the paid period, with "Update payment method" |
| Cancelled in the portal | Full access to the end of the paid period |
| Ended | Sign in, billing and data download only. The same customer is used if they come back |

- A `subscriptions` row is written only when money has been paid. Staff accounts are never charged or altered.
- A grant or removal made by hand (admin) stays. Stripe replaces it only if a payment gives more time than the grant, or is
  made after an admin ended the access. Ending access by hand does **not** stop the charges: cancel in Stripe as well.
- Every event is checked against what Stripe says now, so late and repeated events do no harm. A failed one is not kept,
  and Stripe sends it again for up to three days (see the endpoint's deliveries in Stripe).

## Looking after it

- `npm run stripe:reconcile -- --all` once a day (cron) repairs anything missed. For one farm: `-- farm@example.com`.
- `npm run stripe:review` lists refunds, disputes, anything that does not add up and checkouts stuck for a day.
  **A refund or dispute does not change access by itself**: decide, then use the admin plan control if needed.
  `npm run stripe:review -- --done evt_...` clears one.
- `STRIPE_CHECKOUT=off` stops new subscriptions without touching existing ones.
- Deleting an account cancels its subscription first (`cancelSubscriptionFor`).

Tests (`server/test/stripe.test.js`) run against a pretend Stripe on this machine and never reach the real one.
