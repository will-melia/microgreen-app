-- The everyday exceptions. Idempotent. Runs after 07_sales.sql and before 09_products.sql (rota_due reads `breaks`) and 10_security.sql.
-- Everything here only adds: no existing row is changed.
--
--   breaks          a dated farm closure (customer_id null) or one customer away. Standing orders on those days are left out by rota_due(), so
--                   removing the break brings them back. Skips made for any other reason (rota_skips) are separate and stay.
--   saved_requests  what a one-press save did, under the key the page sent. Sending it again changes nothing, and Undo reverses exactly that.
--   pack_ticks      the packing checklist, one row per line, so two phones never overwrite each other. `seen` = what the line said when ticked.
--   run_stops       the order you drive each weekday's run in
--   seed_weighings  what was really left in a bag when it was weighed. The bag's size, price and the trays sown from it are not touched.

create table if not exists breaks (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  customer_id  bigint,
  first_day    date not null,
  last_day     date not null,
  sowing       boolean not null default false,
  harvesting   boolean not null default false,
  delivering   boolean not null default true,
  note         text check (char_length(note) <= 200),
  created_at   timestamptz not null default now(),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade,
  check (last_day >= first_day),
  check (sowing or harvesting or delivering),
  check (customer_id is null or (delivering and not sowing and not harvesting))
);
create index if not exists breaks_user_idx on breaks (user_id, last_day);

--   orders.held_status    what a coming order was before a break took it off, so removing the break puts it back
--   orders.break_choice   what you said about an order inside a break: keep (it is going), review (decide later: never marked delivered by itself), drop
--   orders.missed_at      the stop was missed altogether. It is kept as cancelled, so nothing is owed and nothing marks it delivered later
--   orders.shop_stock     punnets left with a sale-or-return shop: planned and packed like an order, never billed itself
--   orders.shop_left      those punnets have been left (false = a drop still to make)
--   orders.shop_bill_for  the bill for what sold from that drop. It is money only: nothing to grow, pack or deliver
--   order_lines.shop_sold  how many of a drop's line sold; null = not counted yet. Collected is always left minus sold
alter table orders add column if not exists held_status text check (held_status in ('draft','confirmed'));
alter table orders add column if not exists break_choice text check (break_choice in ('keep','review','drop'));
alter table orders add column if not exists missed_at timestamptz;
alter table orders add column if not exists missed_note text check (char_length(missed_note) <= 500);
alter table orders add column if not exists shop_stock boolean not null default false;
alter table orders add column if not exists shop_left boolean not null default false;
alter table orders add column if not exists shop_bill_for bigint;
create index if not exists orders_shop_bill_idx on orders (user_id, shop_bill_for) where shop_bill_for is not null;
alter table order_lines add column if not exists shop_sold integer check (shop_sold >= 0 and shop_sold <= 100000);

-- an order that is back on is no longer paused, held or missed
create or replace function orders_clear_paused() returns trigger language plpgsql as $$
begin
  if new.status <> 'cancelled' then
    new.paused_status := null;
    new.held_status := null;
    new.missed_at := null;
    new.missed_note := null;
  end if;
  return new;
end $$;

-- a sowing that was ready while you were away is never written down as harvested by itself from this day on (autoharvest.js)
alter table plantings add column if not exists held_from date;

create table if not exists saved_requests (
  user_id     uuid not null references users(id) on delete cascade,
  key         text not null check (char_length(key) between 8 and 80),
  kind        text not null check (char_length(kind) <= 20),
  answer      jsonb not null,
  undone_at   timestamptz,
  created_at  timestamptz not null default now(),
  primary key (user_id, key)
);

create table if not exists pack_ticks (
  user_id    uuid not null references users(id) on delete cascade,
  day        date not null,
  item       text not null check (char_length(item) between 1 and 80),
  seen       text not null default '' check (char_length(seen) <= 4000),
  label      text not null default '' check (char_length(label) <= 200),
  ticked_at  timestamptz not null default now(),
  primary key (user_id, day, item)
);

create table if not exists run_stops (
  user_id      uuid not null references users(id) on delete cascade,
  weekday      smallint not null check (weekday between 1 and 7),
  customer_id  bigint not null,
  position     integer not null check (position >= 0),
  primary key (user_id, weekday, customer_id),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade
);

create table if not exists seed_weighings (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  seed_batch_id  bigint not null,
  weighed_on     date not null,
  left_g         numeric not null check (left_g >= 0 and left_g <= 100000000),
  previous_g     numeric,                       -- what the app thought was left just before
  day_g_at       numeric not null default 0,    -- seed on sowings from this bag dated that day, already written down: it was out of the bag
  reason         text check (char_length(reason) <= 300),
  created_at     timestamptz not null default now(),
  foreign key (seed_batch_id, user_id) references seed_batches (id, user_id) on delete cascade
);
create index if not exists seed_weighings_bag_idx on seed_weighings (user_id, seed_batch_id, id);
