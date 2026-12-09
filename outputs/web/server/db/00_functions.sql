-- Shared helpers. Idempotent.
--
-- ONE LOGIN = ONE FARM. A "farm" is just a user account: every data table carries user_id and nothing is shared
-- between users (the only shared rows are the catalogue crops, where crops.user_id is null).
--
-- Security model: the API runs each request's queries as the low-privilege role `microgreen_app` with
-- `app.user_id` set to the signed-in user (see server/db.js, asUser). Row-level security (10_security.sql) then makes
-- every table show and accept only that user's rows, even if a route forgets its own `where user_id = $1`.

-- The signed-in user for this transaction (null outside a request, so nothing matches).
create or replace function app_user() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- Keeps updated_at honest without every route having to remember it.
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- Which of two weeks a date falls in for alternate-week customers: 1 or 2.
-- anchor = any date inside a "week 1" (user_settings.rota_week1_start); weeks run Monday to Sunday.
create or replace function rota_week_of(d date, anchor date) returns smallint language sql immutable as $$
  select (case when (floor(((d - (anchor - (extract(isodow from anchor)::int - 1)))::numeric) / 7)::int % 2 + 2) % 2 = 0 then 1 else 2 end)::smallint
$$;
