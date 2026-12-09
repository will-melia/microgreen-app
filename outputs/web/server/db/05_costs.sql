-- Cost tracking. Idempotent. Per-user like 04_grow.sql: every table carries user_id and is erased with the user.
-- (migrate.js applies files in name order; this one reads planting_guide, so it sits after 04_grow.sql.)
-- Three kinds of cost, each stored and calculated differently:
--   consumable  used up      -> purchases (price/size) + recipe lines (qty per tray)
--   equipment   bought once  -> equipment_assets (straight-line over years, or per use / per tray sown)
--   overhead    recurring    -> overheads (amount + frequency, shared across trays sown in the period)
-- Per-tray figures are never typed in: they are derived by the views at the bottom, so a price change flows through.
-- Stock-on-hand tracking and per-tray labour allocation are deliberately NOT here (see cost_settings.include_labour).

create table if not exists cost_settings (
  user_id          uuid primary key references users(id) on delete cascade,
  -- how a consumable's unit cost is derived from its purchases (per-item override on cost_items)
  default_unit_cost_method text not null default 'latest' check (default_unit_cost_method in ('latest','average_recent')),
  average_recent_n integer not null default 3 check (average_recent_n between 1 and 50),
  -- labour is a user decision: when false, overheads in category 'labour' are excluded from totals
  include_labour   boolean not null default false,
  updated_at       timestamptz not null default now()
);

-- 1. Items list: name, type, unit.
create table if not exists cost_items (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  kind        text not null check (kind in ('consumable','equipment','overhead')),
  -- Unit the item is measured/used in (L, g, each, tray, use, kWh...). Purchases' sizes and recipe quantities use it.
  -- Buy seed as "1kg"? Item unit is g and the purchase size is 1000. Each bag type is its own item ("Compost A 50L").
  unit        text not null check (char_length(unit) between 1 and 20),
  category    text check (category in ('seed','compost','packaging','label','tray','tool','light','shelving','electricity','water','rent','labour','delivery','other')),
  unit_cost_method text check (unit_cost_method in ('latest','average_recent')),   -- null = use cost_settings default
  notes       text check (char_length(notes) <= 2000),
  archived    boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (id, user_id),
  unique (user_id, name)
);
create index if not exists cost_items_user_idx on cost_items (user_id, kind);

-- 2. Purchases (consumables). Every purchase is kept so past harvests keep their historic cost.
create table if not exists purchases (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  item_id      bigint not null,
  supplier     text check (char_length(supplier) <= 120),
  purchased_on date not null,
  price_paid   numeric(12,4) not null check (price_paid >= 0 and price_paid <= 10000000),   -- £, total for the pack(s)
  pack_size    numeric(14,4) not null check (pack_size > 0),                                -- in the item's unit
  unit_cost    numeric generated always as (price_paid / pack_size) stored,                 -- £ per item unit
  notes        text check (char_length(notes) <= 2000),
  created_at   timestamptz not null default now(),
  unique (id, user_id),
  foreign key (item_id, user_id) references cost_items (id, user_id) on delete cascade
);
-- (for databases created before purchases could be referenced by seed batches)
do $$ begin
  alter table purchases add constraint purchases_id_user_id_key unique (id, user_id);
exception when duplicate_object or duplicate_table then null; end $$;
create index if not exists purchases_item_idx on purchases (item_id, purchased_on desc, id desc);
create index if not exists purchases_user_idx on purchases (user_id, purchased_on desc);

-- 3. Recipes: which items, and how much, go into one tray of a crop. Links costs to the planting guide.
-- Seed quantity comes from planting_guide.seed_g_per_tray (from_planting_guide) so it is entered once.
-- Lines are dated: a line applies on a day when valid_from <= day <= valid_to (an empty end = still current, an empty start = since
-- the beginning). Changing compost = end the old line, add a new one from that date, so past harvests keep the cost they really had.
-- The same ingredient can't have two lines that overlap in time; different ingredients can (e.g. two composts in a trial).
create table if not exists recipe_lines (
  id                  bigserial primary key,
  user_id             uuid not null references users(id) on delete cascade,
  crop_id             integer not null references crops(id) on delete cascade,
  item_id             bigint not null,
  qty_per_tray        numeric(14,4) check (qty_per_tray > 0),                  -- in the item's unit, e.g. 1.5 (L compost)
  from_planting_guide boolean not null default false,
  notes               text check (char_length(notes) <= 2000),
  valid_from          date,
  valid_to            date,
  foreign key (item_id, user_id) references cost_items (id, user_id) on delete cascade,
  check (valid_to is null or valid_from is null or valid_to >= valid_from),
  check (from_planting_guide or qty_per_tray is not null),
  check (not (from_planting_guide and qty_per_tray is not null))
);
-- upgrade from the undated version
alter table recipe_lines add column if not exists valid_from date;
alter table recipe_lines add column if not exists valid_to date;
alter table recipe_lines drop constraint if exists recipe_lines_user_id_crop_id_item_id_key;
do $$ begin
  alter table recipe_lines add constraint recipe_lines_dates_check check (valid_to is null or valid_from is null or valid_to >= valid_from);
exception when duplicate_object then null; end $$;
create index if not exists recipe_lines_crop_idx on recipe_lines (user_id, crop_id);

create or replace function recipe_lines_no_overlap() returns trigger language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text || ':' || new.crop_id || ':' || new.item_id, 728));
  if exists (select 1 from recipe_lines r
              where r.user_id = new.user_id and r.crop_id = new.crop_id and r.item_id = new.item_id and r.id is distinct from new.id
                and daterange(r.valid_from, r.valid_to, '[]') && daterange(new.valid_from, new.valid_to, '[]')) then
    raise exception 'This ingredient already has a line for this crop that covers some of the same dates. End that line first.' using errcode = '23P01';
  end if;
  return new;
end $$;
drop trigger if exists recipe_lines_no_overlap_trg on recipe_lines;
-- A constraint trigger runs after the row's own CHECKs, so bad input still gets the plain "not allowed" error, not an overlap one.
create constraint trigger recipe_lines_no_overlap_trg after insert or update on recipe_lines
  deferrable initially immediate for each row execute function recipe_lines_no_overlap();

-- 4. Equipment: bought once, spread over its life.
create table if not exists equipment_assets (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  item_id        bigint not null,
  purchased_on   date not null,
  quantity       integer not null default 1 check (quantity > 0 and quantity <= 100000),
  price_each     numeric(12,4) not null check (price_each >= 0),
  resale_each    numeric(12,4) not null default 0 check (resale_each >= 0 and resale_each <= price_each),
  -- expense_now: cheap tools, whole cost lands in the purchase month, no depreciation.
  method         text not null check (method in ('straight_line','per_use','expense_now')),
  life_years     numeric(6,2) check (life_years > 0),                          -- straight_line
  life_uses      integer check (life_uses > 0),                                -- per_use: trays sown per unit
  -- per_use assets (trays) are charged to each tray sown; straight_line assets accrue daily as an overhead.
  retired_on     date,
  notes          text check (char_length(notes) <= 2000),
  created_at     timestamptz not null default now(),
  foreign key (item_id, user_id) references cost_items (id, user_id) on delete cascade,
  check (method <> 'straight_line' or life_years is not null),
  check (method <> 'per_use' or life_uses is not null)
);
create index if not exists equipment_user_idx on equipment_assets (user_id, purchased_on desc);

-- 5. Overheads: recurring costs converted to a daily figure, then shared across trays sown.
create table if not exists overheads (
  id               bigserial primary key,
  user_id          uuid not null references users(id) on delete cascade,
  item_id          bigint not null,
  -- 'amount': a bill. 'estimate': wattage x hours x price (electricity from a light).
  basis            text not null default 'amount' check (basis in ('amount','estimate')),
  amount           numeric(12,4) check (amount >= 0),
  frequency        text check (frequency in ('daily','weekly','monthly','quarterly','yearly')),
  watts            numeric(10,2) check (watts > 0),
  hours_per_day    numeric(5,2)  check (hours_per_day > 0 and hours_per_day <= 24),
  price_per_kwh    numeric(8,4)  check (price_per_kwh >= 0),
  valid_from       date not null,
  valid_to         date,                                                       -- null = still current; keep history
  notes            text check (char_length(notes) <= 2000),
  created_at       timestamptz not null default now(),
  foreign key (item_id, user_id) references cost_items (id, user_id) on delete cascade,
  check (valid_to is null or valid_to >= valid_from),
  check (basis <> 'amount' or (amount is not null and frequency is not null)),
  check (basis <> 'estimate' or (watts is not null and hours_per_day is not null and price_per_kwh is not null))
);
create index if not exists overheads_user_idx on overheads (user_id, valid_from desc);

-- ---- derived figures -----------------------------------------------------------------------------------
-- Views run with their owner's rights, which skips row-level security, so every view filters its root table by
-- app_user() itself. Outside a request (app.user_id not set) a view therefore returns nothing.

-- Unit cost per consumable: latest purchase, or volume-weighted average of the last N, per the item/user setting.
create or replace view item_unit_costs as
with ranked as (
  select p.*, row_number() over (partition by p.item_id order by p.purchased_on desc, p.id desc) as rn
    from purchases p
   where p.user_id = app_user()
)
select i.user_id, i.id as item_id, i.name, i.unit,
       coalesce(i.unit_cost_method, s.default_unit_cost_method, 'latest') as method,
       case coalesce(i.unit_cost_method, s.default_unit_cost_method, 'latest')
         when 'latest' then (select r.unit_cost from ranked r where r.item_id = i.id and r.rn = 1)
         else (select sum(r.price_paid) / sum(r.pack_size) from ranked r
                where r.item_id = i.id and r.rn <= coalesce(s.average_recent_n, 3))
       end as unit_cost
  from cost_items i
  left join cost_settings s on s.user_id = i.user_id
 where i.kind = 'consumable' and i.user_id = app_user();

-- What a consumable cost on a given day (so a past harvest keeps the price you paid then, not today's). Uses the item's
-- own method (latest / average of recent). Before the first purchase it falls back to the earliest purchase.
create or replace function item_unit_cost_asof(p_item bigint, p_asof date) returns numeric language sql stable as $$
  with it as (
    select i.id, i.user_id, coalesce(i.unit_cost_method, s.default_unit_cost_method, 'latest') as method,
           coalesce(s.average_recent_n, 3) as n
      from cost_items i left join cost_settings s on s.user_id = i.user_id
     where i.id = p_item and i.user_id = app_user()
  ), ranked as (
    select p.price_paid, p.pack_size, row_number() over (order by p.purchased_on desc, p.id desc) as rn
      from purchases p join it on p.item_id = it.id and p.user_id = it.user_id
     where p.purchased_on <= p_asof
  ), earliest as (
    select p.price_paid, p.pack_size
      from purchases p join it on p.item_id = it.id and p.user_id = it.user_id
     order by p.purchased_on, p.id limit 1
  )
  select case
    when exists (select 1 from ranked) then
      (select case it.method
                when 'latest' then (select r.price_paid / r.pack_size from ranked r where r.rn = 1)
                else (select sum(r.price_paid) / sum(r.pack_size) from ranked r where r.rn <= it.n)
              end from it)
    else (select e.price_paid / e.pack_size from earliest e)
  end
$$;

-- Consumable cost of one tray, per crop, per line (seed/compost/packaging...). Null unit_cost = item never purchased.
create or replace view recipe_line_costs as
select r.user_id, r.crop_id, r.item_id, u.name as item_name, i.category,
       case when r.from_planting_guide then g.seed_g_per_tray else r.qty_per_tray end as qty_per_tray,
       u.unit_cost,
       (case when r.from_planting_guide then g.seed_g_per_tray else r.qty_per_tray end) * u.unit_cost as cost_per_tray,
       r.id as recipe_line_id
  from recipe_lines r
  join cost_items i on i.id = r.item_id and i.user_id = r.user_id
  join item_unit_costs u on u.item_id = r.item_id and u.user_id = r.user_id
  left join planting_guide g on g.user_id = r.user_id and g.crop_id = r.crop_id
 where r.user_id = app_user()
   and (r.valid_from is null or r.valid_from <= current_date) and (r.valid_to is null or r.valid_to >= current_date);

create or replace view crop_consumable_cost_per_tray as
select user_id, crop_id, sum(cost_per_tray) as consumables_per_tray,
       count(*) filter (where cost_per_tray is null) as lines_missing_cost
  from recipe_line_costs
 group by user_id, crop_id;

-- Per-use depreciation charged to every tray sown (trays etc.).
create or replace view tray_depreciation_per_use as
select user_id, sum((price_each - resale_each) / life_uses) as per_tray
  from equipment_assets
 where method = 'per_use' and retired_on is null and user_id = app_user()
 group by user_id;

-- Daily figure for each overhead / straight-line asset, as of today. Labour only counts if the user opted in.
create or replace view daily_overhead_costs as
select o.user_id, i.id as item_id, i.name, i.category, 'overhead'::text as source,
       case o.basis
         when 'estimate' then o.watts / 1000.0 * o.hours_per_day * o.price_per_kwh
         else o.amount / case o.frequency when 'daily' then 1 when 'weekly' then 7
                                          when 'monthly' then 365.0 / 12 when 'quarterly' then 365.0 / 4
                                          when 'yearly' then 365 end
       end as per_day
  from overheads o
  join cost_items i on i.id = o.item_id and i.user_id = o.user_id
  left join cost_settings s on s.user_id = o.user_id
 where o.user_id = app_user()
   and o.valid_from <= current_date and (o.valid_to is null or o.valid_to >= current_date)
   and (i.category is distinct from 'labour' or coalesce(s.include_labour, false))
union all
select a.user_id, i.id, i.name, i.category, 'equipment',
       a.quantity * (a.price_each - a.resale_each) / (a.life_years * 365)
  from equipment_assets a
  join cost_items i on i.id = a.item_id and i.user_id = a.user_id
 where a.user_id = app_user()
   and a.method = 'straight_line' and a.retired_on is null
   and a.purchased_on + (a.life_years * 365)::int >= current_date;

drop trigger if exists touch_updated_at on cost_settings;
create trigger touch_updated_at before update on cost_settings for each row execute function touch_updated_at();
