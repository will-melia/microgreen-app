-- The free trial's limits, and the record of what AI use has cost. Idempotent.
--
-- A farm is "on trial" while it has no subscription row at all (server/entitlement.js). The limits are enforced here, so every
-- way of writing a sowing or an order (a form, a bulk save, the assistant, the automatic delivery) meets the same rule.
-- The numbers repeat shared/app.js; server/test/trial.test.js fails if they drift apart.
-- These are account records: the app role (microgreen_app) has no access to them.

create or replace function trial_max_trays() returns integer language sql immutable as $$ select 300 $$;
create or replace function trial_max_orders() returns integer language sql immutable as $$ select 100 $$;
create or replace function trial_free_history() returns integer language sql immutable as $$ select 50 $$;

-- Orders that have used the trial: once each, at first delivery or invoice. Kept if the order is later deleted.
create table if not exists trial_orders (
  user_id     uuid not null references users(id) on delete cascade,
  order_id    bigint not null,
  history     boolean not null default false,    -- dated before sign-up: a farm bringing its records in
  counted_at  timestamptz not null default now(),
  primary key (user_id, order_id)
);

create table if not exists ai_usage (
  id       bigserial primary key,
  user_id  uuid not null references users(id) on delete cascade,
  at       timestamptz not null default now(),
  kind     text not null check (char_length(kind) <= 40),
  usd      numeric(12,6) not null check (usd >= 0)     -- the estimate held while the call runs, then what it cost
);
create index if not exists ai_usage_user_idx on ai_usage (user_id, at);

create or replace function on_trial(p_user uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from users u where u.id = p_user and u.role = 'member'
                    and not exists (select 1 from subscriptions s where s.user_id = u.id))
$$;

create or replace function signed_up_on(p_user uuid) returns date language sql stable security definer set search_path = public as $$
  select (created_at at time zone 'Europe/London')::date from users where id = p_user
$$;

-- The trays a trial has used are written down here as they are logged, so deleting or re-dating a sowing later cannot
-- hand them back. A mistake can still be put right: trays logged in the last 24 hours come back when corrected or undone.
-- Trays already growing when the farm joined use nothing, if entered in the first week with a date before sign-up.
create or replace function trial_correction_window() returns interval language sql immutable as $$ select interval '24 hours' $$;
create or replace function trial_opening_window() returns interval language sql immutable as $$ select interval '7 days' $$;

do $$ begin
  if to_regclass('public.trial_sowings') is null then
    create table trial_sowings (
      id          bigserial primary key,
      user_id     uuid not null references users(id) on delete cascade,
      planting_id bigint not null,
      trays       integer not null check (trays >= 0),
      opening     boolean not null default false,    -- was already growing at sign-up; used nothing
      logged_at   timestamptz not null default now()
    );
    create index trial_sowings_user_idx on trial_sowings (user_id, planting_id);
    -- farms already on trial when this arrived keep the count they had
    insert into trial_sowings (user_id, planting_id, trays, opening, logged_at)
      select p.user_id, p.id,
             case when p.sown_on >= (u.created_at at time zone 'Europe/London')::date then p.trays else 0 end,
             p.sown_on < (u.created_at at time zone 'Europe/London')::date,
             now() - interval '2 days'
        from plantings p join users u on u.id = p.user_id
       where u.role = 'member' and not exists (select 1 from subscriptions s where s.user_id = u.id);
  end if;
end $$;

create or replace function trial_trays_used(p_user uuid) returns integer language sql stable security definer set search_path = public as $$
  select coalesce(sum(trays), 0)::int from trial_sowings where user_id = p_user
$$;

-- hand back up to p_trays of what was logged for this sowing inside the correction window, newest first
create or replace function trial_give_back(p_user uuid, p_planting bigint, p_trays integer) returns void language plpgsql security definer set search_path = public as $$
declare r record; remaining integer := p_trays;
begin
  for r in select id, trays from trial_sowings
            where user_id = p_user and planting_id = p_planting and trays > 0 and logged_at > now() - trial_correction_window()
            order by logged_at desc, id desc for update loop
    exit when remaining <= 0;
    update trial_sowings set trays = trays - least(r.trays, remaining) where id = r.id;
    remaining := remaining - r.trays;
  end loop;
end $$;

create or replace function trial_check_trays() returns trigger language plpgsql security definer set search_path = public as $$
declare joined date; free boolean; used int; added int := 0;
begin
  if tg_op = 'DELETE' then
    perform trial_give_back(old.user_id, old.id, old.trays);
    return old;
  end if;
  if not on_trial(new.user_id) then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 729));
  joined := signed_up_on(new.user_id);
  -- also free: history loaded from an uploaded spreadsheet, up to the day they signed up
  -- (server/import sets app.importing for that one transaction)
  free := (coalesce(current_setting('app.importing', true), '') = 'on' and new.sown_on <= joined)
    or (new.sown_on < joined and exists (select 1 from users where id = new.user_id and now() < created_at + trial_opening_window()));

  if tg_op = 'INSERT' then
    if free then
      insert into trial_sowings (user_id, planting_id, trays, opening) values (new.user_id, new.id, 0, true);
    else
      added := new.trays;
    end if;
  elsif old.sown_on < joined and new.sown_on >= joined
        and exists (select 1 from trial_sowings where user_id = new.user_id and planting_id = new.id and opening) then
    -- entered as already growing, then re-dated to after sign-up: it was a new sowing all along
    delete from trial_sowings where user_id = new.user_id and planting_id = new.id and opening;
    added := new.trays - (select coalesce(sum(trays), 0)::int from trial_sowings where user_id = new.user_id and planting_id = new.id);
  elsif free and old.sown_on >= joined then
    -- a date put right in the first week: it was already growing
    perform trial_give_back(new.user_id, new.id, old.trays);
    insert into trial_sowings (user_id, planting_id, trays, opening) values (new.user_id, new.id, 0, true);
  elsif new.trays < old.trays then
    perform trial_give_back(new.user_id, new.id, old.trays - new.trays);
  elsif not free then
    added := new.trays - old.trays;
  end if;

  if added <= 0 then return new; end if;                       -- putting a mistake right is always allowed
  insert into trial_sowings (user_id, planting_id, trays) values (new.user_id, new.id, added);
  used := trial_trays_used(new.user_id);
  if used > trial_max_trays() then
    raise exception 'The free trial covers % trays and you have % left. Upgrade to carry on sowing.',
      trial_max_trays(), greatest(0, trial_max_trays() - (used - added)) using errcode = 'MG403';
  end if;
  return new;
end $$;
drop trigger if exists trial_trays on plantings;
create trigger trial_trays after insert or update of trays, sown_on on plantings for each row execute function trial_check_trays();
drop trigger if exists trial_trays_gone on plantings;
create trigger trial_trays_gone after delete on plantings for each row execute function trial_check_trays();

create or replace function trial_check_order() returns trigger language plpgsql security definer set search_path = public as $$
declare past boolean;
begin
  if not on_trial(new.user_id) then return new; end if;
  -- live = invoiced, or delivered. Stock left with a shop is not a sale until it is billed.
  if new.invoice_ref is null and not (new.status = 'delivered' and not new.shop_stock) then return new; end if;
  if exists (select 1 from trial_orders where user_id = new.user_id and order_id = new.id) then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 730));
  past := (coalesce(current_setting('app.importing', true), '') = 'on'         -- all the history in an uploaded spreadsheet is free
      and new.delivery_date <= signed_up_on(new.user_id))
    or (new.delivery_date < signed_up_on(new.user_id)
      and (select count(*) from trial_orders where user_id = new.user_id and history) < trial_free_history());
  if not past and (select count(*) from trial_orders where user_id = new.user_id and not history) >= trial_max_orders() then
    raise exception 'The free trial covers % delivered or invoiced orders and you have used them all. Upgrade to carry on.',
      trial_max_orders() using errcode = 'MG403';
  end if;
  insert into trial_orders (user_id, order_id, history) values (new.user_id, new.id, past) on conflict do nothing;
  return new;
end $$;
drop trigger if exists trial_order on orders;
create trigger trial_order after insert or update of status, invoice_ref on orders for each row execute function trial_check_order();

revoke all on function on_trial(uuid), signed_up_on(uuid), trial_trays_used(uuid), trial_give_back(uuid, bigint, integer) from public;
