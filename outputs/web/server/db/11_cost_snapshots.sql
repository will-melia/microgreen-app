-- Cost snapshots: what a tray / a unit sold cost AT THE TIME it was logged. Idempotent. Runs after 10_security.sql (no new tables,
-- so the existing row-level security and grants already cover the new columns).
--
-- Why: costs are derived from purchases, recipes, equipment and overheads, all of which change. A customer's order must keep the
-- cost it had on the day, so later price changes, edited recipes or a re-priced product never rewrite past profit.
--
--   plantings.tray_cost      cost of ONE tray as at the sowing day (ingredients + tray wear + share of overheads)
--   order_lines.unit_cost    cost of ONE unit sold (a punnet...) as at the day the order line was logged
--   *.cost_snapshot          the working: every input used, so the number can be audited later
--   *.cost_logged_at         when it was written
--
-- A snapshot with a number in it is locked: the database refuses to change it unless the API says it is deliberately re-logging
-- (app.recost = 'on'). A snapshot with NO number (a price was missing that day) can be filled in later.

alter table plantings add column if not exists tray_cost numeric(12,4) check (tray_cost >= 0);
alter table plantings add column if not exists cost_snapshot jsonb;
alter table plantings add column if not exists cost_logged_at timestamptz;

alter table order_lines add column if not exists unit_cost numeric(12,4) check (unit_cost >= 0);
alter table order_lines add column if not exists cost_snapshot jsonb;
alter table order_lines add column if not exists cost_logged_at timestamptz;
-- cost of what was actually sold (after returns); null until a unit cost has been logged
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'order_lines' and column_name = 'line_cost') then
    alter table order_lines add column line_cost numeric generated always as
      ((coalesce(qty_delivered, qty_ordered) - qty_returned)::numeric * unit_cost) stored;
  end if;
end $$;

create or replace function lock_cost_snapshot() returns trigger language plpgsql as $$
declare
  old_cost numeric;
  new_cost numeric;
begin
  if tg_table_name = 'plantings' then old_cost := old.tray_cost; new_cost := new.tray_cost;
  else old_cost := old.unit_cost; new_cost := new.unit_cost; end if;
  if old_cost is not null and coalesce(current_setting('app.recost', true), '') <> 'on'
     and (new_cost is distinct from old_cost
          or new.cost_snapshot is distinct from old.cost_snapshot
          or new.cost_logged_at is distinct from old.cost_logged_at) then
    raise exception 'the cost logged for this row is locked; re-log it deliberately to change it' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists lock_cost_snapshot_trg on plantings;
create trigger lock_cost_snapshot_trg before update on plantings for each row execute function lock_cost_snapshot();
drop trigger if exists lock_cost_snapshot_trg on order_lines;
create trigger lock_cost_snapshot_trg before update on order_lines for each row execute function lock_cost_snapshot();

create index if not exists orders_user_status_idx on orders (user_id, status, delivery_date);
