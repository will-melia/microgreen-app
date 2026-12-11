-- How far each person has got with you. Idempotent. Runs after 07_sales.sql (customers, orders, customer_pause) and 10_security.sql. No new tables,
-- so row-level security already covers it.
--
--   customers.stage   researched      to contact: you know of them, nothing has happened yet
--                     contacted       you have been in touch
--                     follow_up       you owe them a call, a visit or a reply
--                     sampled         they have tried your microgreens
--                     customer        they buy from you
--                     dormant         they used to buy
--                     lost            they said no, or it came to nothing
--                     do_not_contact  leave them alone
--
-- customers.active only means something for a customer: stage 'customer' and not active = PAUSED. Nobody else is ever active, and the triggers below
-- keep it that way, whichever of the two is changed:
--   out of 'customer'               -> active = false, so customer_pause() takes their coming standing orders off
--   into 'customer'                 -> active = true, so customer_pause() puts back the ones still to come
--   active = true on a non-customer -> they are a customer
-- New business (an order still to come, or a standing order that has not ended) also makes someone a customer. Drafts and past deliveries do not,
-- so importing old records never brings anybody back.
--
--   customers.stage_set_at   when the stage was last decided. null = nobody has looked since stages were added, which is how
--                            scripts/import_customer_stages.js knows it may still fill the stage in from the notes

alter table customers add column if not exists stage text not null default 'customer'
  check (stage in ('researched','contacted','follow_up','sampled','customer','dormant','lost','do_not_contact'));
do $$ begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'customers' and column_name = 'stage_set_at') then
    alter table customers add column stage_set_at timestamptz;                       -- everyone already here: null
    alter table customers alter column stage_set_at set default now();               -- everyone added from now on: decided when they were added
  end if;
end $$;

create or replace function customer_stage_rules() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.stage <> 'customer' then new.active := false; end if;
    return new;
  end if;
  if new.stage is distinct from old.stage then
    new.active := new.stage = 'customer';
  elsif new.stage <> 'customer' and new.active then
    new.stage := 'customer';
  end if;
  if new.stage is distinct from old.stage then new.stage_set_at := now(); end if;
  return new;
end $$;
drop trigger if exists customer_stage_rules_trg on customers;
create trigger customer_stage_rules_trg before insert or update on customers for each row execute function customer_stage_rules();

-- customer_pause_trg (07_sales.sql) only fires when `active` itself is written. A change of stage moves `active` too, so it needs its own.
-- (When both are written both fire; the second finds nothing left to do.)
drop trigger if exists customer_stage_pause_trg on customers;
create trigger customer_stage_pause_trg after update of stage on customers
  for each row when (old.active is distinct from new.active) execute function customer_pause();

-- New business makes a customer. A paused customer stays paused: their stage is already 'customer'.
create or replace function customer_from_order() returns trigger language plpgsql as $$
begin
  update customers set stage = 'customer' where id = new.customer_id and user_id = new.user_id and stage <> 'customer';
  return null;
end $$;
drop trigger if exists customer_from_order_trg on orders;
create trigger customer_from_order_trg after insert on orders
  for each row when (new.status in ('confirmed','delivered') and new.delivery_date >= current_date) execute function customer_from_order();
-- a draft counts from the moment it is confirmed
drop trigger if exists customer_from_draft_trg on orders;
create trigger customer_from_draft_trg after update of status on orders
  for each row when (old.status = 'draft' and new.status = 'confirmed' and new.delivery_date >= current_date) execute function customer_from_order();
drop trigger if exists customer_from_rota_trg on customer_rota;
create trigger customer_from_rota_trg after insert on customer_rota
  for each row when (new.valid_to is null or new.valid_to >= current_date) execute function customer_from_order();
