-- Products: the boxes / packs you sell, defined per user. Idempotent. Runs after 05_costs.sql (packaging is a cost item) and before 10_security.sql.
--   products           a named product ("Salad box")
--   product_crops      which microgreens go in it, and how many grams of each
--   product_packaging  which packaging items (box, label, bag...) one unit of it uses, and how many
-- Packaging lines point at cost_items, so the packaging cost always follows the latest purchase price (never typed in here).

create table if not exists products (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 1000),
  active      boolean not null default true,
  notes       text check (char_length(notes) <= 2000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, user_id),
  unique (user_id, name)
);
drop trigger if exists touch_updated_at on products;
create trigger touch_updated_at before update on products for each row execute function touch_updated_at();

-- A one-off: made while typing in an order, for that order only. It is a real product (so packing, the forecast, costs, invoices and
-- sales all work), but it is left out of the product list. Names only have to be unique among the products you keep selling.
alter table products add column if not exists one_off boolean not null default false;
alter table products drop constraint if exists products_user_id_name_key;
create unique index if not exists products_user_id_name_key on products (user_id, name) where not one_off;

create table if not exists product_crops (
  id         bigserial primary key,
  user_id    uuid not null references users(id) on delete cascade,
  product_id bigint not null,
  crop_id    integer not null references crops(id),
  grams      numeric(10,2) not null check (grams > 0 and grams <= 100000),   -- grams of this crop in ONE unit of the product
  unique (user_id, product_id, crop_id),
  foreign key (product_id, user_id) references products (id, user_id) on delete cascade
);
create index if not exists product_crops_product_idx on product_crops (user_id, product_id);

create table if not exists product_packaging (
  id         bigserial primary key,
  user_id    uuid not null references users(id) on delete cascade,
  product_id bigint not null,
  item_id    bigint not null,
  qty        numeric(12,4) not null check (qty > 0 and qty <= 100000),      -- in the item's unit, per ONE unit of the product
  unique (user_id, product_id, item_id),
  foreign key (product_id, user_id) references products (id, user_id) on delete cascade,
  -- no cascade: deleting a packaging item that a product still uses is refused rather than silently changing the product
  foreign key (item_id, user_id) references cost_items (id, user_id)
);
create index if not exists product_packaging_product_idx on product_packaging (user_id, product_id);

-- Only packaging / label consumables can be a product's packaging.
create or replace function product_packaging_check() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from cost_items
                  where id = new.item_id and user_id = new.user_id and kind = 'consumable' and category in ('packaging','label')) then
    raise exception 'only a packaging or label item can be used as packaging' using errcode = '23514';
  end if;
  return new;
end $$;
drop trigger if exists product_packaging_check_trg on product_packaging;
create trigger product_packaging_check_trg before insert or update on product_packaging
  for each row execute function product_packaging_check();

-- ---- Selling products -------------------------------------------------------------------------------------------------
-- Customers order PRODUCTS (a box, a punnet), not bare crops. A price is per product: customer_id null = your default price,
-- a row with a customer_id is that customer's own price and wins. A price change is a new row with a new valid_from, and an
-- order line stores the price it was charged (order_lines.unit_price), so old orders never change.
create table if not exists product_prices (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  customer_id bigint,
  product_id  bigint not null,
  unit_price  numeric(12,4) not null check (unit_price >= 0 and unit_price <= 100000),
  valid_from  date not null default current_date,
  valid_to    date,
  notes       text check (char_length(notes) <= 1000),
  created_at  timestamptz not null default now(),
  foreign key (customer_id, user_id) references customers (id, user_id) on delete cascade,
  foreign key (product_id, user_id) references products (id, user_id) on delete cascade,
  check (valid_to is null or valid_to >= valid_from)
);
create unique index if not exists product_prices_key on product_prices (user_id, coalesce(customer_id, 0), product_id, valid_from);
create index if not exists product_prices_lookup_idx on product_prices (user_id, product_id);

-- The price that applies to a customer for a product on a date: their own price if they have one, else the default price.
create or replace function price_for_product(p_customer bigint, p_product bigint, p_date date) returns numeric
language sql stable as $$
  select unit_price from product_prices
   where user_id = app_user() and product_id = p_product
     and (customer_id = p_customer or customer_id is null)
     and valid_from <= p_date and (valid_to is null or valid_to >= p_date)
   order by (customer_id is not null) desc, valid_from desc, id desc
   limit 1
$$;

-- An order line is for a product OR (older data) a bare crop, never both and never neither.
alter table order_lines add column if not exists product_id bigint;
alter table order_lines alter column crop_id drop not null;
do $$ begin
  alter table order_lines add constraint order_lines_product_fk foreign key (product_id, user_id) references products (id, user_id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table order_lines add constraint order_lines_crop_or_product check ((crop_id is null) <> (product_id is null));
exception when duplicate_object then null; end $$;
create unique index if not exists order_lines_order_product_key on order_lines (order_id, product_id);
create index if not exists order_lines_product_idx on order_lines (user_id, product_id);

-- A one-off goes when the order line it was made for goes.
create or replace function one_off_cleanup() returns trigger language plpgsql as $$
begin
  delete from products p where p.id = old.product_id and p.user_id = old.user_id and p.one_off
     and not exists (select 1 from order_lines l where l.product_id = p.id and l.user_id = p.user_id)
     and not exists (select 1 from customer_rota r where r.product_id = p.id and r.user_id = p.user_id);
  return null;
end $$;
drop trigger if exists one_off_cleanup_trg on order_lines;
create trigger one_off_cleanup_trg after delete on order_lines for each row when (old.product_id is not null) execute function one_off_cleanup();

-- Same for standing orders.
alter table customer_rota add column if not exists product_id bigint;
alter table customer_rota alter column crop_id drop not null;
do $$ begin
  alter table customer_rota add constraint customer_rota_product_fk foreign key (product_id, user_id) references products (id, user_id);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table customer_rota add constraint customer_rota_crop_or_product check ((crop_id is null) <> (product_id is null));
exception when duplicate_object then null; end $$;
create unique index if not exists customer_rota_product_key on customer_rota (user_id, customer_id, product_id, weekday, cycle, valid_from);

-- Sales by product, per Monday-start week (crop lines are in weekly_sales_by_crop; product lines are here).
drop view if exists weekly_sales_by_product;
create view weekly_sales_by_product as
select o.user_id, date_trunc('week', coalesce(o.booked_on, o.delivery_date))::date as week_start, l.product_id, p.name as product_name,
       sum(l.qty_sold)::int as items_sold, sum(l.line_total) as revenue, count(distinct o.customer_id)::int as customers
  from orders o
  join order_lines l on l.order_id = o.id and l.user_id = o.user_id
  join products p on p.id = l.product_id and p.user_id = l.user_id
 where o.user_id = app_user() and o.status in ('confirmed','delivered')
 group by o.user_id, date_trunc('week', coalesce(o.booked_on, o.delivery_date)), l.product_id, p.name;

-- The standing-order lines that fall due on a given date: right weekday, within valid_from..valid_to, customer still
-- active, not a delivery the user deleted (rota_skips), and for week1 / week2 lines the right alternate week (from user_settings.rota_week1_start).
-- Each line is for a crop (older data) or a product; the other column is null.
drop function if exists rota_due(date);
create function rota_due(p_date date)
returns table (rota_id bigint, customer_id bigint, crop_id integer, product_id bigint, qty integer, unit text)
language sql stable as $$
  select r.id, r.customer_id, r.crop_id, r.product_id, r.qty, r.unit
    from customer_rota r
    join customers c on c.id = r.customer_id and c.user_id = r.user_id
    left join user_settings s on s.user_id = r.user_id
   where r.user_id = app_user() and c.active
     and r.weekday = extract(isodow from p_date)::int
     and r.valid_from <= p_date and (r.valid_to is null or r.valid_to >= p_date)
     and not exists (select 1 from rota_skips k where k.user_id = r.user_id and k.customer_id = r.customer_id and k.rota_date = p_date)
     and not exists (select 1 from breaks b where b.user_id = r.user_id and b.delivering and (b.customer_id is null or b.customer_id = r.customer_id)
                        and p_date between b.first_day and b.last_day)
     and (r.cycle = 'every'
          or (s.rota_week1_start is not null and r.cycle = 'week' || rota_week_of(p_date, s.rota_week1_start)::text))
$$;
