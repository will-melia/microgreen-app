-- Seed batch log: one row per bag of seed bought. Per-user, like everything in 04_grow.sql. Idempotent.
-- Used / left / trays-left are never stored: they are derived from the plantings linked to the batch.
--
-- Seed COST has one source of truth. If the bag was entered as a purchase on the cost sheet (purchase_id), its size and
-- price are read from that purchase, so the batch log and the cost sheet cannot disagree. A bag with no purchase_id
-- carries its own bought_g / cost.
--
-- Seed RATE (grams per tray), most specific first: the planting's own seed_g_per_tray (what you actually sowed), then the
-- batch's seed_g_per_tray, then your planting guide, then your logged average.

-- earlier versions called the money column cost_gbp; currency is now a user setting
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='seed_batches' and column_name='cost_gbp') then
    alter table seed_batches rename column cost_gbp to cost;
  end if;
end $$;

create table if not exists seed_batches (
  id              bigserial primary key,
  user_id         uuid not null references users(id) on delete cascade,
  batch_ref       text not null check (char_length(batch_ref) between 1 and 100),   -- supplier lot / your own reference
  crop_id         integer references crops(id),                                     -- null when the crop isn't in the catalogue
  crop_name       text not null check (char_length(crop_name) between 1 and 100),
  variety         text check (char_length(variety) <= 100),
  supplier        text check (char_length(supplier) <= 100),
  product_url     text check (char_length(product_url) <= 500 and product_url ~* '^https?://'),
  purchase_id     bigint,                                                           -- optional link to the cost-sheet purchase
  purchased_on    date,
  bought_g        numeric check (bought_g > 0 and bought_g <= 100000000),
  cost            numeric check (cost >= 0 and cost <= 1000000),                    -- in the user's currency
  -- waiting: unopened, counts nothing yet. tracking: usage is counted. ignored: balance unknowable, shown as dashes.
  tracking        text not null default 'waiting' check (tracking in ('waiting', 'tracking', 'ignored')),
  start_used_on   date,                 -- override; otherwise the first linked planting
  end_used_on     date,                 -- override; otherwise the last linked planting once the bag is empty
  seed_g_per_tray numeric check (seed_g_per_tray > 0 and seed_g_per_tray <= 5000),   -- rate used to estimate trays left
  used_before_g   numeric not null default 0 check (used_before_g >= 0),   -- grams used before plantings were logged here
  notes           text check (char_length(notes) <= 2000),
  created_at      timestamptz not null default now(),
  unique (id, user_id),
  unique (user_id, batch_ref)
);
alter table seed_batches add column if not exists purchase_id bigint;
create index if not exists seed_batches_user_idx on seed_batches (user_id, purchased_on desc);

do $$ begin
  alter table seed_batches add constraint seed_batches_purchase_fk
    foreign key (purchase_id, user_id) references purchases (id, user_id);
exception when duplicate_object then null; end $$;

alter table plantings add column if not exists seed_batch_id bigint;
do $$ begin
  alter table plantings add constraint plantings_seed_batch_fk
    foreign key (seed_batch_id, user_id) references seed_batches (id, user_id);
exception when duplicate_object then null; end $$;
create index if not exists plantings_seed_batch_idx on plantings (seed_batch_id);
