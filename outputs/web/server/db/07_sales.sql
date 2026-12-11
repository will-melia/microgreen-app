-- Customers, prices, standing-order rota, and orders/sales. Idempotent. Per-user like 04_grow.sql / 05_costs.sql:
-- every table carries user_id and is erased with the user; cross-user links are blocked by (id, user_id) foreign keys.
--
--   9.  customers      who you sell to
--   -   prices         what you charge (a default price list, plus per-customer prices)
--   -   pack_weights   how many grams go in one unit you sell (a punnet of radish = 50 g): turns orders into trays to sow
--   10. customer_rota  standing orders (what, how many, which day, which week) - for regular customers only
--   11. orders + order_lines + order_payments   what was ordered / delivered / sold, and what has been paid
--
-- Some customers are RANDOM: they order when they feel like it, with no set amount. They are customers with
-- order_pattern = 'random' and they have NO rota lines (the database refuses to give them any). Every order they
-- place is typed in as a one-off (orders.source = 'ad_hoc') with its own quantities.
-- Regular customers have rota lines, and their orders are normally generated from the rota (source = 'rota').
-- 'mixed' = a regular core order plus extras on top.

drop view if exists weekly_sales_by_crop;
drop view if exists weekly_sales;
drop view if exists customer_sales;
drop view if exists order_totals;

-- 9. Customers ----------------------------------------------------------------------------------------------
create table if not exists customers (
  id               bigserial primary key,
  user_id          uuid not null references users(id) on delete cascade,
  name             text not null check (char_length(name) between 1 and 120),
  customer_type    text not null default 'other' check (customer_type in ('restaurant','cafe','farm_shop','online','market','private','other')),
  order_pattern    text not null default 'random' check (order_pattern in ('standing','mixed','random')),
  -- invoice: billed after delivery. sale_and_return: pay for what sold, unsold comes back. cash / prepaid: paid at or before delivery.
  terms            text not null default 'invoice' check (terms in ('invoice','sale_and_return','cash','prepaid')),
  payment_days     integer check (payment_days between 0 and 365),
  contact_name     text check (char_length(contact_name) <= 120),
  email            text check (char_length(email) <= 254),
  phone            text check (char_length(phone) <= 30),
  address_line1    text check (char_length(address_line1) <= 120),
  town             text check (char_length(town) <= 80),
  postcode         text check (char_length(postcode) <= 12),
  delivery_notes   text check (char_length(delivery_notes) <= 1000),   -- gate code, drop-off point, who to ask for
  notes            text check (char_length(notes) <= 2000),
  active           boolean not null default true,                      -- false = paused or stopped buying; history is kept (see customer_pause)
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (id, user_id),
  unique (user_id, name)
);
create index if not exists customers_user_idx on customers (user_id, active, name);
drop trigger if exists touch_updated_at on customers;
create trigger touch_updated_at before update on customers for each row execute function touch_updated_at();

-- Prices. customer_id null = your default price list; a row with a customer_id is that customer's own price and wins.
-- A change is a new row with a new valid_from, so old orders keep the price they were charged (order_lines.unit_price).
create table if not exists prices (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  customer_id  bigint,
  crop_id      integer not null references crops(id),
  unit         text not null default 'punnet' check (char_length(unit) between 1 and 20),
  unit_price   numeric(12,4) not null check (unit_price >= 0 and unit_price <= 100000),     -- in the user's currency
  valid_from   date not null default current_date,
  valid_to     date,
  notes        text check (char_length(notes) <= 1000),
  created_at   timestamptz not null default now(),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade,
  check (valid_to is null or valid_to >= valid_from)
);
create unique index if not exists prices_key on prices (user_id, coalesce(customer_id, 0), crop_id, unit, valid_from);
create index if not exists prices_lookup_idx on prices (user_id, crop_id, unit);

-- The price that applies to a customer/crop/unit on a date: their own price if they have one, else the default list.
create or replace function price_for(p_customer bigint, p_crop integer, p_unit text, p_date date) returns numeric
language sql stable as $$
  select unit_price from prices
   where user_id = app_user() and crop_id = p_crop and unit = p_unit
     and (customer_id = p_customer or customer_id is null)
     and valid_from <= p_date and (valid_to is null or valid_to >= p_date)
   order by (customer_id is not null) desc, valid_from desc, id desc
   limit 1
$$;

-- Grams in one unit sold, per crop (e.g. a punnet of radish = 50 g). Needed to turn "12 punnets" into grams, then trays.
create table if not exists pack_weights (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  crop_id     integer not null references crops(id),
  unit        text not null default 'punnet' check (char_length(unit) between 1 and 20),
  grams       numeric not null check (grams > 0 and grams <= 100000),
  updated_at  timestamptz not null default now(),
  unique (user_id, crop_id, unit)
);
alter table pack_weights add column if not exists id bigserial;            -- (first draft of this table had no id)
create unique index if not exists pack_weights_id_key on pack_weights (id);
drop trigger if exists touch_updated_at on pack_weights;
create trigger touch_updated_at before update on pack_weights for each row execute function touch_updated_at();

-- 10. Customer rota: standing orders. One line = one crop, one weekday, one week-cycle, one quantity.
-- cycle: 'every' = every week, 'week1' / 'week2' = alternate-week customers (which weeks are 1 and 2 is the app's
-- user_settings.rota_week1_start). Changes are new rows with valid_from/valid_to, so history stays correct.
create table if not exists customer_rota (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  customer_id  bigint not null,
  crop_id      integer not null references crops(id),
  weekday      smallint not null check (weekday between 1 and 7),          -- ISO: 1 = Monday ... 7 = Sunday (delivery day)
  cycle        text not null default 'every' check (cycle in ('every','week1','week2')),
  qty          integer not null check (qty > 0 and qty <= 100000),
  unit         text not null default 'punnet' check (char_length(unit) between 1 and 20),
  valid_from   date not null default current_date,
  valid_to     date,                                                       -- null = still current
  notes        text check (char_length(notes) <= 1000),
  created_at   timestamptz not null default now(),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade,
  check (valid_to is null or valid_to >= valid_from),
  unique (user_id, customer_id, crop_id, weekday, cycle, valid_from)
);
create index if not exists customer_rota_customer_idx on customer_rota (user_id, customer_id);

-- Random customers have no rota. Refuse a rota line for one...
create or replace function customer_rota_not_random() returns trigger language plpgsql as $$
begin
  if exists (select 1 from customers where id = new.customer_id and user_id = new.user_id and order_pattern = 'random') then
    raise exception 'customer is set to random (no set amount); change their order pattern before adding a rota line'
      using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists customer_rota_not_random_trg on customer_rota;
create trigger customer_rota_not_random_trg before insert or update on customer_rota
  for each row execute function customer_rota_not_random();

-- ...and refuse to switch a customer to random while they still have current rota lines (end them first).
create or replace function customer_random_has_no_rota() returns trigger language plpgsql as $$
begin
  if new.order_pattern = 'random' and old.order_pattern <> 'random' and exists (
       select 1 from customer_rota
        where customer_id = new.id and user_id = new.user_id and (valid_to is null or valid_to >= current_date)) then
    raise exception 'customer still has current rota lines; end them before making the customer random'
      using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists customer_random_has_no_rota_trg on customers;
create trigger customer_random_has_no_rota_trg before update of order_pattern on customers
  for each row execute function customer_random_has_no_rota();

-- 11. Orders and sales ----------------------------------------------------------------------------------------
create table if not exists orders (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  customer_id    bigint not null,
  order_date     date not null default current_date,
  delivery_date  date not null,
  -- rota: generated from the standing order. ad_hoc: a one-off (every order from a random customer is this).
  source         text not null default 'ad_hoc' check (source in ('rota','ad_hoc')),
  status         text not null default 'confirmed' check (status in ('draft','confirmed','delivered','cancelled')),
  invoice_ref    text check (char_length(invoice_ref) <= 40),
  invoiced_on    date,
  delivery_charge numeric(12,2) not null default 0 check (delivery_charge >= 0 and delivery_charge <= 100000),
  notes          text check (char_length(notes) <= 2000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade,
  unique (id, user_id),
  check (delivery_date >= order_date)
);
-- (orders created before delivery charges / payments were separate tables)
alter table orders add column if not exists delivery_charge numeric(12,2) not null default 0 check (delivery_charge >= 0 and delivery_charge <= 100000);
create index if not exists orders_user_idx on orders (user_id, delivery_date desc);
-- One generated order per customer per delivery day, however many times the rota is generated. A cancelled one still
-- counts as "dealt with", so generating again does not bring a cancelled delivery back.
-- rota_date = the standing-order day the order was generated for. Moving the delivery to another day keeps rota_date, so generating
-- again does not create the original day's order a second time.
alter table orders add column if not exists rota_date date;
update orders set rota_date = delivery_date where source = 'rota' and rota_date is null;
create or replace function orders_set_rota_date() returns trigger language plpgsql as $$
begin
  if new.source = 'rota' and new.rota_date is null then new.rota_date := new.delivery_date; end if;
  return new;
end $$;
drop trigger if exists orders_set_rota_date_trg on orders;
create trigger orders_set_rota_date_trg before insert or update on orders for each row execute function orders_set_rota_date();
drop index if exists orders_rota_once;
create unique index if not exists orders_rota_day_once on orders (user_id, customer_id, rota_date) where source = 'rota';
drop trigger if exists touch_updated_at on orders;
create trigger touch_updated_at before update on orders for each row execute function touch_updated_at();
create index if not exists orders_customer_idx on orders (user_id, customer_id, delivery_date desc);

-- Pausing a customer (customers.active = false) takes their coming standing orders off: they are cancelled, and paused_status remembers what
-- they were so switching the customer back on restores the ones still to come. Orders already invoiced or paid, and one-off orders, stay.
alter table orders add column if not exists paused_status text check (paused_status in ('draft','confirmed'));
create or replace function customer_pause() returns trigger language plpgsql as $$
begin
  if old.active and not new.active then
    update orders o set paused_status = o.status, status = 'cancelled'
     where o.customer_id = new.id and o.user_id = new.user_id and o.source = 'rota' and o.status in ('draft','confirmed')
       and o.delivery_date >= current_date and o.invoice_ref is null
       and not exists (select 1 from order_payments p where p.order_id = o.id and p.user_id = o.user_id);
  elsif new.active and not old.active then
    update orders set status = paused_status
     where customer_id = new.id and user_id = new.user_id and paused_status is not null and delivery_date >= current_date;
    update orders set paused_status = null where customer_id = new.id and user_id = new.user_id and paused_status is not null;
  end if;
  return new;
end $$;
drop trigger if exists customer_pause_trg on customers;
create trigger customer_pause_trg after update of active on customers for each row execute function customer_pause();
-- an order restored by hand is no longer waiting for its customer
create or replace function orders_clear_paused() returns trigger language plpgsql as $$
begin
  if new.status <> 'cancelled' then new.paused_status := null; end if;
  return new;
end $$;
drop trigger if exists orders_clear_paused_trg on orders;
create trigger orders_clear_paused_trg before update on orders for each row execute function orders_clear_paused();

-- One standing-order delivery the user deleted. rota_due() leaves that customer out on that day, so creating orders again, the packing
-- list, the forecast and the week view all agree that it is not happening. The standing order itself is untouched.
create table if not exists rota_skips (
  user_id      uuid not null references users(id) on delete cascade,
  customer_id  bigint not null,
  rota_date    date not null,
  created_at   timestamptz not null default now(),
  primary key (user_id, customer_id, rota_date),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade
);

create table if not exists order_lines (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  order_id       bigint not null,
  crop_id        integer not null references crops(id),
  qty_ordered    integer not null check (qty_ordered > 0 and qty_ordered <= 100000),
  qty_delivered  integer check (qty_delivered >= 0 and qty_delivered <= 100000),   -- null = not delivered yet, assume as ordered
  qty_returned   integer not null default 0 check (qty_returned >= 0),             -- sale-and-return: unsold, came back
  unit           text not null default 'punnet' check (char_length(unit) between 1 and 20),
  unit_price     numeric(12,4) not null check (unit_price >= 0 and unit_price <= 100000),   -- £ each, as charged on the day
  -- what was actually sold, and its value: delivered (or ordered, until delivery is recorded) minus returns
  qty_sold       integer generated always as (coalesce(qty_delivered, qty_ordered) - qty_returned) stored,
  line_total     numeric generated always as ((coalesce(qty_delivered, qty_ordered) - qty_returned) * unit_price) stored,
  notes          text check (char_length(notes) <= 1000),
  created_at     timestamptz not null default now(),
  foreign key (order_id, user_id) references orders (id, user_id) on delete cascade,
  check (qty_returned <= coalesce(qty_delivered, qty_ordered)),
  unique (order_id, crop_id)
);
create index if not exists order_lines_order_idx on order_lines (order_id);
create index if not exists order_lines_crop_idx on order_lines (user_id, crop_id);

-- Payments received. An order can be paid in several goes. Balance owed = order total - payments.
create table if not exists order_payments (
  id         bigserial primary key,
  user_id    uuid not null references users(id) on delete cascade,
  order_id   bigint not null,
  paid_on    date not null default current_date,
  amount     numeric(12,2) not null check (amount > 0 and amount <= 10000000),
  method     text not null default 'bank_transfer' check (method in ('cash','bank_transfer','card','other')),
  notes      text check (char_length(notes) <= 1000),
  created_at timestamptz not null default now(),
  foreign key (order_id, user_id) references orders (id, user_id) on delete cascade
);
create index if not exists order_payments_order_idx on order_payments (user_id, order_id);

-- Carry over the single paid_on / amount_paid pair older databases kept on the order itself.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name='amount_paid') then
    insert into order_payments (user_id, order_id, paid_on, amount)
      select user_id, id, coalesce(paid_on, delivery_date), amount_paid from orders where amount_paid > 0;
    alter table orders drop column amount_paid;
  end if;
  alter table orders drop column if exists paid_on;
end $$;

-- The day something was handed over and the day it was booked in the accounts can differ.
--   delivery_date  the physical delivery: what the week view, packing, harvest and sowing plans use
--   booked_on      the accounting date when it is not the delivery date; sales and money reports use it
--   date_verified  false = only the accounting date is known, so delivery_date is a stand-in for it
--   is_estimate    the quantities are a planning figure nobody has confirmed (kept as a draft, so it is not money owed)
--   import_ref     where an imported order came from, so importing the same thing again never makes a second one
alter table orders add column if not exists booked_on date;
alter table orders add column if not exists date_verified boolean not null default true;
alter table orders add column if not exists is_estimate boolean not null default false;
alter table orders add column if not exists import_ref text check (char_length(import_ref) <= 80);
create unique index if not exists orders_import_ref_once on orders (user_id, import_ref) where import_ref is not null;
-- a day somebody has set is a verified one, and an order somebody has confirmed is no longer an estimate
create or replace function orders_facts() returns trigger language plpgsql as $$
begin
  if new.delivery_date is distinct from old.delivery_date then new.date_verified := true; end if;
  if new.status is distinct from old.status and new.status in ('confirmed','delivered') then
    -- an estimate that has been confirmed in time is an ordinary order again, marked delivered by itself once its day passes
    if old.is_estimate and new.status = 'confirmed' and new.delivery_date >= current_date then new.auto_deliver := true; end if;
    new.is_estimate := false;
  end if;
  return new;
end $$;
drop trigger if exists orders_facts_trg on orders;
create trigger orders_facts_trg before update of delivery_date, status on orders for each row execute function orders_facts();

-- ---- derived figures -----------------------------------------------------------------------------------
-- Views run with their owner's rights, which skips row-level security, so each view filters its root table by app_user()
-- itself. Outside a request (app.user_id not set) a view returns nothing.

-- Value of each order and what is still owed. Cancelled and draft orders owe nothing yet.
create view order_totals as
select o.id as order_id, o.user_id, o.customer_id, o.delivery_date, o.source, o.status,
       coalesce(o.booked_on, o.delivery_date) as sales_date,
       coalesce(l.total, 0) as lines_total,
       o.delivery_charge,
       coalesce(l.total, 0) + o.delivery_charge as total,
       coalesce(p.paid, 0) as amount_paid,
       p.last_paid_on,
       case when o.status in ('confirmed','delivered')
            then coalesce(l.total, 0) + o.delivery_charge - coalesce(p.paid, 0) else 0 end as balance_owed
  from orders o
  left join lateral (select sum(line_total) as total from order_lines where order_id = o.id and user_id = o.user_id) l on true
  left join lateral (select sum(amount) as paid, max(paid_on) as last_paid_on
                       from order_payments where order_id = o.id and user_id = o.user_id) p on true
 where o.user_id = app_user();

-- One row per customer: how much they buy, what they owe, when they last ordered. Deliveries still to come are not sales or debts yet
-- (standing orders are made into orders weeks ahead), unless they have already been invoiced.
create view customer_sales as
select c.user_id, c.id as customer_id, c.name, c.order_pattern, c.active,
       (count(t.order_id) filter (where t.status in ('confirmed','delivered') and t.sales_date <= current_date))::int as orders,
       coalesce(sum(t.total) filter (where t.status in ('confirmed','delivered') and t.sales_date <= current_date), 0) as total_sold,
       coalesce(sum(t.balance_owed) filter (where t.sales_date <= current_date or o.invoice_ref is not null), 0) as balance_owed,
       max(t.sales_date) filter (where t.status in ('confirmed','delivered') and t.sales_date <= current_date) as last_delivery,
       min(t.sales_date) filter (where t.balance_owed > 0 and (t.sales_date <= current_date or o.invoice_ref is not null)) as oldest_unpaid_delivery
  from customers c
  left join order_totals t on t.customer_id = c.id and t.user_id = c.user_id
  left join orders o on o.id = t.order_id and o.user_id = t.user_id
 where c.user_id = app_user()
 group by c.user_id, c.id;

-- Weekly sales, one row per week and customer. Weeks start on Monday (by delivery date). Counts confirmed and delivered orders
-- only, the same as profit. revenue = what was sold (after returns) + delivery charges. Derived, never typed in.
create view weekly_sales as
select t.user_id, date_trunc('week', t.sales_date)::date as week_start, t.customer_id, c.name as customer_name,
       count(*)::int as orders,
       coalesce(sum(u.items), 0)::int as items_sold,
       sum(t.lines_total) as lines_revenue, sum(t.delivery_charge) as delivery_charges, sum(t.total) as revenue,
       sum(t.amount_paid) as paid, sum(t.balance_owed) as balance_owed
  from order_totals t
  join customers c on c.id = t.customer_id and c.user_id = t.user_id
  left join lateral (select sum(qty_sold) as items from order_lines where order_id = t.order_id and user_id = t.user_id) u on true
 where t.status in ('confirmed','delivered')
 group by t.user_id, date_trunc('week', t.sales_date), t.customer_id, c.name;

-- The same weeks, one row per crop: what sold of each crop and what it earned (delivery charges are not crop sales).
create view weekly_sales_by_crop as
select o.user_id, date_trunc('week', coalesce(o.booked_on, o.delivery_date))::date as week_start, l.crop_id, cr.name as crop_name,
       sum(l.qty_sold)::int as items_sold, sum(l.line_total) as revenue, count(distinct o.customer_id)::int as customers
  from orders o
  join order_lines l on l.order_id = o.id and l.user_id = o.user_id
  join crops cr on cr.id = l.crop_id
 where o.user_id = app_user() and o.status in ('confirmed','delivered')
 group by o.user_id, date_trunc('week', coalesce(o.booked_on, o.delivery_date)), l.crop_id, cr.name;

-- (rota_due() lives in 09_products.sql: standing-order lines can be a crop or a product.)
