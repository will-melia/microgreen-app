-- Per-user growing data. Every table carries user_id; deleting a user erases all of it.
-- Cross-user leaks are blocked in the database too: harvests and discards reference plantings by (id, user_id), and
-- row-level security (10_security.sql) hides other users' rows.
--
-- A planting is sown trays. Each tray ends one of two ways: harvested (harvests) or thrown away (discards).
-- trays_remaining = trays - harvested - discarded. Yield averages only use harvested trays; discards give the loss rate.

-- Personal planting guide: one row per (user, crop). No defaults are invented; the user fills it in.
create table if not exists planting_guide (
  user_id          uuid not null references users(id) on delete cascade,
  crop_id          integer not null references crops(id) on delete cascade,
  seed_g_per_tray  numeric check (seed_g_per_tray > 0 and seed_g_per_tray <= 5000),
  soak_hours       numeric check (soak_hours >= 0 and soak_hours <= 72),
  blackout_days    numeric check (blackout_days >= 0 and blackout_days <= 30),
  days_to_harvest  numeric check (days_to_harvest > 0 and days_to_harvest <= 120),
  medium           text check (char_length(medium) <= 100),
  notes            text check (char_length(notes) <= 2000),
  updated_at       timestamptz not null default now(),
  primary key (user_id, crop_id)
);

create table if not exists plantings (
  id               bigserial primary key,
  user_id          uuid not null references users(id) on delete cascade,
  crop_id          integer not null references crops(id),
  sown_on          date not null,
  trays            integer not null check (trays > 0 and trays <= 10000),
  seed_g_per_tray  numeric check (seed_g_per_tray > 0 and seed_g_per_tray <= 5000),
  medium           text check (char_length(medium) <= 100),
  notes            text check (char_length(notes) <= 2000),
  created_at       timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists plantings_user_idx on plantings (user_id, sown_on desc);

create table if not exists harvests (
  id            bigserial primary key,
  user_id       uuid not null references users(id) on delete cascade,
  planting_id   bigint not null,
  harvested_on  date not null,
  trays         integer not null check (trays > 0 and trays <= 10000),
  yield_g       numeric not null check (yield_g >= 0 and yield_g <= 10000000),
  notes         text check (char_length(notes) <= 2000),
  created_at    timestamptz not null default now(),
  foreign key (planting_id, user_id) references plantings (id, user_id) on delete cascade
);
create index if not exists harvests_user_idx on harvests (user_id, harvested_on desc);
create index if not exists harvests_planting_idx on harvests (planting_id);

-- Stored per-user yield stats: one row per (user, crop), recomputed from that user's logged harvests
-- whenever a harvest or planting changes. Yield is weighted (total grams / total trays).
create table if not exists user_crop_stats (
  user_id                  uuid not null references users(id) on delete cascade,
  crop_id                  integer not null references crops(id) on delete cascade,
  avg_yield_g_per_tray     numeric not null,
  avg_seed_g_per_tray      numeric,
  avg_days_to_harvest      numeric not null,
  harvest_count            integer not null,
  total_trays              integer not null,
  total_yield_g            numeric not null,
  updated_at               timestamptz not null default now(),
  primary key (user_id, crop_id)
);

-- Trays that did not make it (mould, damping off, ...). Without this a failed tray stays "remaining" forever and the
-- yield averages only ever see the successes.
create table if not exists discards (
  id            bigserial primary key,
  user_id       uuid not null references users(id) on delete cascade,
  planting_id   bigint not null,
  discarded_on  date not null,
  trays         integer not null check (trays > 0 and trays <= 10000),
  reason        text not null default 'other' check (reason in ('mould','damping_off','pests','dried_out','poor_germination','contamination','overgrown','unsold','other')),
  notes         text check (char_length(notes) <= 2000),
  created_at    timestamptz not null default now(),
  foreign key (planting_id, user_id) references plantings (id, user_id) on delete cascade
);
create index if not exists discards_user_idx on discards (user_id, discarded_on desc);
create index if not exists discards_planting_idx on discards (planting_id);

-- The database refuses to account for more trays than were sown, however the rows get in (API, import script, CLI).
create or replace function planting_trays_not_exceeded() returns trigger language plpgsql as $$
declare sown integer; used integer;
begin
  select trays into sown from plantings where id = new.planting_id and user_id = new.user_id for update;
  select coalesce((select sum(trays) from harvests where planting_id = new.planting_id and user_id = new.user_id
                      and not (tg_table_name = 'harvests' and id = new.id)), 0)
       + coalesce((select sum(trays) from discards where planting_id = new.planting_id and user_id = new.user_id
                      and not (tg_table_name = 'discards' and id = new.id)), 0)
    into used;
  if used + new.trays > sown then
    raise exception 'only % tray(s) of this planting are left to account for', greatest(sown - used, 0) using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists planting_trays_not_exceeded_trg on harvests;
create trigger planting_trays_not_exceeded_trg before insert or update of trays on harvests
  for each row execute function planting_trays_not_exceeded();
drop trigger if exists planting_trays_not_exceeded_trg on discards;
create trigger planting_trays_not_exceeded_trg before insert or update of trays on discards
  for each row execute function planting_trays_not_exceeded();

drop trigger if exists touch_updated_at on planting_guide;
create trigger touch_updated_at before update on planting_guide for each row execute function touch_updated_at();
drop trigger if exists touch_updated_at on user_crop_stats;
create trigger touch_updated_at before update on user_crop_stats for each row execute function touch_updated_at();

-- Automatic harvest (server/autoharvest.js): once a tray is older than the crop's days to harvest (planting_guide), whatever is still on
-- the shelf is written down as harvested (automatic = true). Nobody weighed it, so its yield_g is NULL, "not weighed yet": such rows count as trays harvested but never towards yield averages. Typing the weight in makes it an ordinary harvest.
alter table harvests alter column yield_g drop not null;
-- A harvest pressed on the shelf without a weight also has yield_g NULL, but somebody did it, so it is not `automatic`. Only automatic rows
-- are worked out again, taken over or undone by the app. (Rows from before this column: no weight meant automatic.)
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'harvests' and column_name = 'automatic') then
    alter table harvests add column automatic boolean not null default false;
    update harvests set automatic = true where yield_g is null;
  end if;
end $$;
-- false = leave this planting on the shelf however old it gets (set when an automatic harvest is deleted, or by hand)
alter table plantings add column if not exists auto_harvest boolean not null default true;

-- The crops a user grows: what every crop dropdown offers. One row = growing it. When the table is first made, each user starts with the
-- crops they already use somewhere; after that only the Crops page changes it (running the migration again never switches a crop back on).
do $$ begin
  if to_regclass('public.growing_crops') is null then
    create table growing_crops (
      user_id    uuid not null references users(id) on delete cascade,
      crop_id    integer not null references crops(id) on delete cascade,
      created_at timestamptz not null default now(),
      primary key (user_id, crop_id)
    );
    if to_regclass('public.product_crops') is not null then          -- an existing database, not a fresh one
      insert into growing_crops (user_id, crop_id)
        select user_id, crop_id from plantings
        union select user_id, crop_id from planting_guide
        union select user_id, crop_id from product_crops
        union select user_id, crop_id from recipe_lines where crop_id is not null
        union select user_id, crop_id from seed_batches where crop_id is not null
        union select user_id, crop_id from customer_rota where crop_id is not null
        union select user_id, crop_id from experiments where crop_id is not null
        union select user_id, mix_crop_id from mix_components
        union select user_id, component_crop_id from mix_components
        union select user_id, id from crops where user_id is not null;
    end if;
  end if;
end $$;
