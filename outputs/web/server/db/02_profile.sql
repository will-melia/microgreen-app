-- Farm profile, team list and per-user settings. Idempotent.
-- One login = one farm: these tables hang off the user (user_id), there is no separate "farm" entity and no
-- shared team logins. Staff are only a list of names/jobs kept for the AI assistant's context; they cannot sign in.
-- Staff names/jobs are other people's personal data: kept to name + job + type and erased with the user.
-- ai_notes / about_me are free text for the future AI agent (treat as untrusted input).

-- Upgrade path from the old "one farm, many logins" design (no-op on a fresh database).
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'farm_staff' and column_name = 'farm_id') then
    alter table farm_staff rename to farm_staff_old;
  end if;
end $$;

create table if not exists farm_profile (
  user_id        uuid primary key references users(id) on delete cascade,
  name           text not null check (char_length(name) between 1 and 120),
  address_line1  text check (char_length(address_line1) <= 120),
  address_line2  text check (char_length(address_line2) <= 120),
  town           text check (char_length(town) <= 80),
  county         text check (char_length(county) <= 80),
  postcode       text check (char_length(postcode) <= 12),
  country        text not null default 'GB' check (char_length(country) = 2),
  phone          text,                                   -- farm contact number, E.164
  website        text check (char_length(website) <= 200),
  farm_type      text check (char_length(farm_type) <= 200),   -- what they grow / sell
  team_size      integer check (team_size between 0 and 1000),
  about          text check (char_length(about) <= 2000),
  ai_notes       text check (char_length(ai_notes) <= 8000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table if not exists farm_staff (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 80),
  job         text check (char_length(job) <= 80),
  kind        text not null default 'employee' check (kind in ('owner','family','employee','seasonal','volunteer','contractor')),
  created_at  timestamptz not null default now()
);
create index if not exists farm_staff_user_idx on farm_staff (user_id);

-- About the person who owns the account (the farm owner).
alter table users
  add column if not exists job_title text check (char_length(job_title) <= 80),
  add column if not exists about_me text check (char_length(about_me) <= 4000),
  add column if not exists onboarded_at timestamptz;

do $$
begin
  if to_regclass('public.farms') is not null then
    -- teammate logins (farm_role = 'staff') become ordinary single-user accounts; each owner keeps the farm
    insert into farm_profile (user_id, name, address_line1, address_line2, town, county, postcode, country, phone,
                              website, farm_type, team_size, about, ai_notes, created_at, updated_at)
      select u.id, f.name, f.address_line1, f.address_line2, f.town, f.county, f.postcode, f.country, f.phone,
             f.website, f.farm_type, f.team_size, f.about, f.ai_notes, f.created_at, f.updated_at
        from users u join farms f on f.id = u.farm_id
       where u.farm_role = 'owner'
      on conflict (user_id) do nothing;
    if to_regclass('public.farm_staff_old') is not null then
      insert into farm_staff (user_id, name, job, kind, created_at)
        select u.id, s.name, s.job, s.kind, s.created_at
          from farm_staff_old s join users u on u.farm_id = s.farm_id and u.farm_role = 'owner';
    end if;
  end if;
  drop table if exists farm_staff_old;
  alter table users drop column if exists farm_id, drop column if exists farm_role;
  alter table invites drop column if exists farm_id;
  drop table if exists farms;
end $$;

-- Per-user settings (one row per user, created on first save; the API returns these defaults until then).
create table if not exists user_settings (
  user_id          uuid primary key references users(id) on delete cascade,
  currency         text not null default 'GBP' check (currency ~ '^[A-Z]{3}$'),     -- ISO 4217; display only, amounts are never converted
  timezone         text not null default 'Europe/London' check (char_length(timezone) between 1 and 64),
  -- Any date inside a "week 1". Alternate-week customers (rota cycle week1 / week2) follow from it: week 2 is the next
  -- week, week 1 the one after, and so on. Weeks run Monday to Sunday. Null until the user sets it.
  rota_week1_start date,
  -- ISO weekdays, 1 = Monday ... 7 = Sunday
  planting_days    smallint[] not null default '{}' check (planting_days <@ array[1,2,3,4,5,6,7]::smallint[]),
  harvest_days     smallint[] not null default '{}' check (harvest_days  <@ array[1,2,3,4,5,6,7]::smallint[]),
  delivery_days    smallint[] not null default '{}' check (delivery_days <@ array[1,2,3,4,5,6,7]::smallint[]),
  tray_name        text check (char_length(tray_name) <= 60),                       -- e.g. "1020 tray"
  tray_length_cm   numeric check (tray_length_cm > 0 and tray_length_cm <= 1000),
  tray_width_cm    numeric check (tray_width_cm > 0 and tray_width_cm <= 1000),
  default_unit     text not null default 'punnet' check (char_length(default_unit) between 1 and 20),   -- how you sell: punnet, bag, g...
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Invoices: the number the next invoice gets (prefix + number) and how customers should pay (printed on the invoice, typed by the user).
alter table user_settings
  add column if not exists invoice_prefix  text not null default 'INV-' check (char_length(invoice_prefix) <= 20),
  add column if not exists invoice_next_no integer not null default 1 check (invoice_next_no between 1 and 99999999),
  add column if not exists payment_details text check (char_length(payment_details) <= 1000);

drop trigger if exists touch_updated_at on farm_profile;
create trigger touch_updated_at before update on farm_profile for each row execute function touch_updated_at();
drop trigger if exists touch_updated_at on user_settings;
create trigger touch_updated_at before update on user_settings for each row execute function touch_updated_at();
drop trigger if exists touch_updated_at on users;
create trigger touch_updated_at before update on users for each row execute function touch_updated_at();
