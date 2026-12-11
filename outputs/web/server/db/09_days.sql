-- Changing the days for once, and changing what the sowing plan says. Idempotent. Runs after 07_sales.sql, before 10_security.sql (which locks the
-- two tables down per user).
--
--   day_moves       one-off: the sowing or harvest that would be on from_date happens on to_date instead (your usual weekdays stay as they are)
--   sow_changes     you changed how many trays the plan wants of a crop for one sowing day (0 = leave it out). `day` is the plan's usual day for
--                   it, so moving the sowing keeps the change
--   orders.moved_from   the delivery day an order was first for, once it has been moved. Sowing already done for that day still counts
create table if not exists day_moves (
  user_id    uuid not null references users(id) on delete cascade,
  kind       text not null check (kind in ('sow','harvest')),
  from_date  date not null,
  to_date    date not null check (to_date <> from_date),
  primary key (user_id, kind, from_date)
);

create table if not exists sow_changes (
  user_id  uuid not null references users(id) on delete cascade,
  crop_id  integer not null references crops(id) on delete cascade,
  day      date not null,
  trays    integer not null check (trays >= 0 and trays <= 10000),
  primary key (user_id, crop_id, day)
);

alter table orders add column if not exists moved_from date;
create or replace function orders_remember_day() returns trigger language plpgsql as $$
begin
  new.moved_from := nullif(coalesce(old.moved_from, old.delivery_date), new.delivery_date);
  return new;
end $$;
drop trigger if exists orders_remember_day_trg on orders;
create trigger orders_remember_day_trg before update of delivery_date on orders
  for each row when (old.delivery_date is distinct from new.delivery_date) execute function orders_remember_day();
