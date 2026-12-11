-- What the app does by itself (automatic.js). Idempotent. Runs after 12_rule_names.sql. No new tables, so row-level security already covers it.
--
--   orders.follows_rota     true  = still exactly what the standing order says, so the app keeps it in step when that changes
--                           false = you changed it by hand, so the app leaves it alone
--                           null  = made before this existed; the app works out which it is the first time it looks
--   orders.auto_deliver     false = you said this one was NOT delivered, so it is not marked delivered again by itself
--   cost_settings.inputs_changed_at   the last time anything a cost is worked out from changed, so a missing cost is only tried again
--                                     when there is something new to work it out from

alter table orders add column if not exists follows_rota boolean;
alter table orders add column if not exists auto_deliver boolean not null default true;
alter table cost_settings add column if not exists inputs_changed_at timestamptz;

create or replace function cost_inputs_changed() returns trigger language plpgsql as $$
begin
  insert into cost_settings (user_id, inputs_changed_at) values (new.user_id, clock_timestamp())
    on conflict (user_id) do update set inputs_changed_at = excluded.inputs_changed_at;
  return null;
end $$;

-- inserts and updates only: taking something away never makes a missing cost possible (and an account being deleted must not write here)
do $$
declare t text;
begin
  foreach t in array array['purchases','recipe_lines','equipment_assets','overheads','planting_guide','pack_weights','product_crops',
                           'product_packaging','mix_components'] loop
    execute format('drop trigger if exists cost_inputs_changed_trg on %I', t);
    execute format('create trigger cost_inputs_changed_trg after insert or update on %I for each row execute function cost_inputs_changed()', t);
  end loop;
end $$;
-- a harvest only matters once it is weighed (grams per tray)
drop trigger if exists cost_inputs_changed_trg on harvests;
create trigger cost_inputs_changed_trg after insert or update on harvests for each row when (new.yield_g is not null) execute function cost_inputs_changed();

create index if not exists order_lines_uncosted_idx on order_lines (user_id) where unit_cost is null;
create index if not exists plantings_uncosted_idx on plantings (user_id) where tray_cost is null;
