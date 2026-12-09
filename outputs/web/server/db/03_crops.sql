-- Crops catalogue + mixes. Idempotent.
-- crops.user_id IS NULL  -> shared catalogue crop (read-only for everyone, maintained by seed-crops.js).
-- crops.user_id = <user> -> that user's own custom crop (only they can see or change it).
-- Organic vs non-organic is NOT a separate row.

create table if not exists crops (
  id               serial primary key,
  user_id          uuid references users(id) on delete cascade,
  slug             text not null,
  name             text not null,            -- display name, e.g. "Radish Rambo"
  crop_group       text not null,            -- species/family group, e.g. "Radish"
  category         text not null check (category in ('brassica','mustard','legume','herb','root/leaf','flower','grain/grass','shoot','mix')),
  is_mix           boolean not null default false,
  -- allergens: declarable UK-14 allergens only. Cross-reactivity goes in allergen_notes.
  allergens        text[] not null default '{}'
                   check (allergens <@ array['celery','gluten','crustaceans','eggs','fish','lupin','milk','molluscs',
                                             'mustard','nuts','peanuts','sesame','soya','sulphites']::text[]),
  allergen_notes   text,
  allergen_verified boolean not null default false,   -- true once checked against supplier spec sheet
  seed_sources     text[] not null default '{}',      -- which supplier catalogues list it
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists crops_group_idx on crops (crop_group);

-- The category / allergen lists below are also enforced on databases created before they existed (a fresh table already has
-- them, so the duplicate_object error is expected and ignored).
do $$ begin
  alter table crops add constraint crops_category_check
    check (category in ('brassica','mustard','legume','herb','root/leaf','flower','grain/grass','shoot','mix'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table crops add constraint crops_allergens_check
    check (allergens <@ array['celery','gluten','crustaceans','eggs','fish','lupin','milk','molluscs',
                              'mustard','nuts','peanuts','sesame','soya','sulphites']::text[]);
exception when duplicate_object then null; end $$;

-- Upgrades from earlier shapes of this table.
alter table crops add column if not exists user_id uuid references users(id) on delete cascade;
alter table crops drop constraint if exists crops_slug_key;
create unique index if not exists crops_shared_slug_key on crops (slug) where user_id is null;
create unique index if not exists crops_user_slug_key   on crops (user_id, slug) where user_id is not null;
create index if not exists crops_user_idx on crops (user_id) where user_id is not null;

-- Yield, seed rate and days-to-harvest are per-user stats (see user_crop_stats in 04_grow.sql), never crop-list data.
alter table crops
  drop column if exists avg_seed_qty_g_per_tray,
  drop column if exists avg_yield_g_per_tray,
  drop column if exists avg_days_to_harvest,
  drop column if exists avg_sample_count;

drop trigger if exists touch_updated_at on crops;
create trigger touch_updated_at before update on crops for each row execute function touch_updated_at();

-- True when the crop is one the current user may use (shared catalogue, or their own). Foreign keys alone only check that
-- a crop id exists, so row-level security calls this to stop one user pointing a row at another user's custom crop.
-- (Runs as the caller, so it sees exactly the crops the caller's row-level security lets through.)
create or replace function crop_visible(cid integer) returns boolean language sql stable as $$
  select exists (select 1 from crops where id = cid)
$$;

-- Mixes: what a mix crop is made of, per user. A mix of 50% radish + 50% pea means 100 g of the mix needs 50 g of each,
-- so the forecast can turn a mix order into trays of the component crops.
create table if not exists mix_components (
  id                bigserial primary key,
  user_id           uuid not null references users(id) on delete cascade,
  mix_crop_id       integer not null references crops(id) on delete cascade,
  component_crop_id integer not null references crops(id) on delete cascade,
  share_pct         numeric(5,2) not null check (share_pct > 0 and share_pct <= 100),   -- share of the mix by weight
  created_at        timestamptz not null default now(),
  unique (user_id, mix_crop_id, component_crop_id),
  check (mix_crop_id <> component_crop_id)
);
create index if not exists mix_components_mix_idx on mix_components (user_id, mix_crop_id);

create or replace function mix_components_check() returns trigger language plpgsql as $$
declare others numeric;
begin
  if not exists (select 1 from crops where id = new.mix_crop_id and is_mix) then
    raise exception 'that crop is not marked as a mix' using errcode = '23514';
  end if;
  if exists (select 1 from crops where id = new.component_crop_id and is_mix) then
    raise exception 'a mix cannot contain another mix' using errcode = '23514';
  end if;
  select coalesce(sum(share_pct), 0) into others from mix_components
   where user_id = new.user_id and mix_crop_id = new.mix_crop_id and id is distinct from new.id;
  if others + new.share_pct > 100.001 then
    raise exception 'the parts of a mix cannot add up to more than 100%%' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists mix_components_check_trg on mix_components;
create trigger mix_components_check_trg before insert or update on mix_components
  for each row execute function mix_components_check();
