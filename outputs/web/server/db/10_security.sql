-- Row-level security: the database itself keeps each user's data private. Idempotent. Runs last, after every table exists.
--
-- How it works: the API runs every data query as the role `microgreen_app` with `app.user_id` set to the signed-in user
-- (server/db.js, asUser). Each table below has a policy "user_id = app_user()", so SELECT/INSERT/UPDATE/DELETE only touch
-- that user's rows, and an INSERT naming another user_id is refused. This holds even if a route forgets its own
-- `where user_id = $1`. The role has no access at all to the auth tables (users, tokens, invites, audit log).
-- The owner role (migrations, CLI, tests) is unaffected: table owners skip row-level security.
--
-- A NEW TABLE with a user_id column must be added to the lists below; server/test/security.test.js fails if one is missed.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'microgreen_app') then
    create role microgreen_app nologin noinherit;
  end if;
  -- the connecting role must be allowed to SET ROLE to it (superusers always may)
  if not pg_has_role(current_user, 'microgreen_app', case when current_setting('server_version_num')::int >= 160000 then 'SET' else 'MEMBER' end) then
    execute format('grant microgreen_app to %I', current_user);
  end if;
end $$;

grant usage on schema public to microgreen_app;

do $$
declare
  t text;
  seq text;
  -- tables whose rows belong to exactly one user
  owned text[] := array[
    'farm_profile','farm_staff','farm_logo','user_settings',
    'growing_crops','planting_guide','plantings','harvests','discards','user_crop_stats',
    'cost_settings','cost_items','purchases','recipe_lines','equipment_assets','overheads',
    'seed_batches',
    'customers','customer_rota','rota_skips','prices','pack_weights','orders','order_lines','order_payments',
    'experiments','experiment_trays','mix_components','day_moves','sow_changes',
    'products','product_crops','product_packaging','product_prices',
    'breaks','saved_requests','pack_ticks','run_stops','seed_weighings','part_cuts',
    -- the assistant's memory (23_agent_memory.sql, which sorts after this file and applies the same policy itself on a new database)
    'agent_folders','agent_files','agent_file_versions','agent_reminders','agent_memory_changes',
    -- uploaded spreadsheets (32_import.sql)
    'imports'];
  -- of those, the columns that point at crops: a row may only use a crop the user can see (shared catalogue or their own)
  crop_cols jsonb := '{
    "growing_crops":["crop_id"], "planting_guide":["crop_id"], "plantings":["crop_id"], "user_crop_stats":["crop_id"], "recipe_lines":["crop_id"],
    "seed_batches":["crop_id"], "customer_rota":["crop_id"], "prices":["crop_id"], "pack_weights":["crop_id"],
    "order_lines":["crop_id"], "experiments":["crop_id"], "sow_changes":["crop_id"], "mix_components":["mix_crop_id","component_crop_id"], "product_crops":["crop_id"]}';
  c text;
  check_sql text;
begin
  foreach t in array owned loop
    continue when to_regclass(format('%I', t)) is null;   -- a later file's table, on a database still being built
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from microgreen_app', t);
    execute format('grant select, insert, update, delete on %I to microgreen_app', t);
    check_sql := 'user_id = app_user()';
    if crop_cols ? t then
      for c in select jsonb_array_elements_text(crop_cols -> t) loop
        check_sql := check_sql || format(' and (%I is null or crop_visible(%I))', c, c);
      end loop;
    end if;
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to microgreen_app using (user_id = app_user()) with check (%s)', t, check_sql);
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'id') then
      seq := pg_get_serial_sequence(format('%I', t), 'id');
      if seq is not null then execute format('grant usage, select on sequence %s to microgreen_app', seq); end if;
    end if;
  end loop;
end $$;

-- Crops: everyone sees the shared catalogue (user_id null) plus their own; only their own can be changed.
alter table crops enable row level security;
revoke all on crops from microgreen_app;
grant select, insert, update, delete on crops to microgreen_app;
grant usage, select on sequence crops_id_seq to microgreen_app;
drop policy if exists see_shared_and_own on crops;
create policy see_shared_and_own on crops for select to microgreen_app using (user_id is null or user_id = app_user());
drop policy if exists add_own on crops;
create policy add_own on crops for insert to microgreen_app with check (user_id = app_user());
drop policy if exists change_own on crops;
create policy change_own on crops for update to microgreen_app using (user_id = app_user()) with check (user_id = app_user());
drop policy if exists delete_own on crops;
create policy delete_own on crops for delete to microgreen_app using (user_id = app_user());

-- Views read through app_user() themselves (see their files), so read access is all they need.
grant select on item_unit_costs, recipe_line_costs, crop_consumable_cost_per_tray, tray_depreciation_per_use,
                daily_overhead_costs, order_totals, customer_sales, weekly_sales, weekly_sales_by_crop, weekly_sales_by_product to microgreen_app;
