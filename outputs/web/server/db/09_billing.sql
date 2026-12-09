-- Plans and tokens. Idempotent. Account-level data, like the auth tables: the app role (microgreen_app) has NO access to these,
-- so a user can never change their own plan or token balance, even through a bug in a data route. Only the server's own
-- billing code (owner role) and admin routes write here.
--
--   free  = an account exists (sign in, profile) but no access to the app's data features. This is also "no subscription row".
--   paid  = access to the app.
--   tokens = credit that pays for the AI agent. Bought or granted, spent by the agent. Balance = sum of the ledger.

create table if not exists subscriptions (
  user_id      uuid primary key references users(id) on delete cascade,
  plan         text not null default 'free' check (plan in ('free','paid')),
  -- active: renews (or has no end date). cancelled: will not renew; access lasts until paid_until.
  status       text not null default 'active' check (status in ('active','cancelled')),
  paid_until   timestamptz,                       -- end of the paid period; null = no end date (needs status active)
  provider     text not null default 'manual' check (char_length(provider) between 1 and 40),   -- 'manual' until a payment provider is wired up
  external_ref text check (char_length(external_ref) <= 120),                                   -- the provider's subscription id
  note         text check (char_length(note) <= 500),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists touch_updated_at on subscriptions;
create trigger touch_updated_at before update on subscriptions for each row execute function touch_updated_at();

-- Append-only: positive delta = tokens in, negative = tokens used. Never edited, so the history always explains the balance.
create table if not exists token_ledger (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  delta       bigint not null check (delta <> 0 and abs(delta) <= 1000000000),
  reason      text not null check (reason in ('purchase','grant','agent_use','refund','adjustment')),
  ref         text check (char_length(ref) <= 120),        -- idempotency key: a payment id, or one agent request. The same ref is never applied twice
  note        text check (char_length(note) <= 500),
  created_at  timestamptz not null default now(),
  check ((reason in ('purchase','grant') and delta > 0) or (reason = 'agent_use' and delta < 0) or reason in ('refund','adjustment'))
);
create unique index if not exists token_ledger_ref_key on token_ledger (user_id, reason, ref) where ref is not null;
create index if not exists token_ledger_user_idx on token_ledger (user_id, id desc);

create or replace function token_balance(p_user uuid) returns bigint language sql stable as $$
  select coalesce(sum(delta), 0)::bigint from token_ledger where user_id = p_user
$$;

-- The balance can never go below zero, however a row gets in. Concurrent spends for one user queue on a per-user lock.
create or replace function token_ledger_no_overdraw() returns trigger language plpgsql as $$
begin
  if new.delta < 0 then
    perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 727));
    if token_balance(new.user_id) + new.delta < 0 then
      raise exception 'not enough tokens' using errcode = 'MG402';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists token_ledger_no_overdraw_trg on token_ledger;
create trigger token_ledger_no_overdraw_trg before insert on token_ledger
  for each row execute function token_ledger_no_overdraw();
