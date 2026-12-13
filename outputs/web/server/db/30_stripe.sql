-- Stripe subscriptions. Idempotent. Account-level data, like subscriptions: the app role (microgreen_app) has NO access.
-- A subscriptions row is still only written once money has really been paid (server/stripe.js); everything before that,
-- and Stripe's own ids, live in these three tables.

-- A renewal that fails keeps access for a few days (server/entitlement.js), so the status needs a third value.
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'subscriptions'::regclass and conname = 'subscriptions_status_check'
                    and pg_get_constraintdef(oid) like '%past_due%') then
    alter table subscriptions drop constraint if exists subscriptions_status_check;
    alter table subscriptions add constraint subscriptions_status_check check (status in ('active','cancelled','past_due'));
  end if;
end $$;

-- One Stripe customer per farm in each mode (test and live customers are different things).
create table if not exists stripe_customers (
  user_id      uuid not null references users(id) on delete cascade,
  livemode     boolean not null,
  customer_id  text not null unique,
  paid_through timestamptz,                 -- the end of the last period actually paid for; never moves backwards
  created_at   timestamptz not null default now(),
  primary key (user_id, livemode)
);

-- A visit to Stripe Checkout. Saved BEFORE Stripe is called: its id is the idempotency key, so a double press or a retry
-- after a lost reply gets the same session.
create table if not exists stripe_checkouts (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references users(id) on delete cascade,
  livemode        boolean not null,
  price_id        text not null,
  status          text not null default 'creating' check (status in ('creating','open','complete','expired','failed')),
  session_id      text unique,
  url             text,
  subscription_id text,
  created_at      timestamptz not null default now()
);
create unique index if not exists stripe_checkouts_one_open on stripe_checkouts (user_id, livemode) where status in ('creating','open');

-- Stripe's events that have been acted on: the same one twice does nothing. No payloads are kept.
-- needs_review: a refund, a dispute or something that does not add up, for a person to look at (npm run stripe:review).
create table if not exists stripe_events (
  event_id     text primary key,
  type         text not null,
  livemode     boolean not null,
  user_id      uuid references users(id) on delete set null,
  object_id    text,
  needs_review boolean not null default false,
  note         text,
  created_at   timestamptz,                 -- when Stripe made it
  received_at  timestamptz not null default now(),
  reviewed_at  timestamptz
);
create index if not exists stripe_events_review_idx on stripe_events (received_at) where needs_review and reviewed_at is null;

revoke all on stripe_customers, stripe_checkouts, stripe_events from microgreen_app;
