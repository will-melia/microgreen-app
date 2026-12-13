alter table user_settings add column if not exists forecast_enabled boolean not null default false;
alter table user_settings add column if not exists forecast_margin integer not null default 0 check (forecast_margin between 0 and 100);
alter table user_settings add column if not exists forecast_days integer check (forecast_days between 7 and 42);
-- what the farm last told the forecasting model; every run reuses it until it is changed (null = nothing)
alter table user_settings add column if not exists forecast_instructions text check (char_length(forecast_instructions) <= 400);

create table if not exists planting_forecast_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id) on delete cascade,
  as_of date not null,
  through date not null,
  evidence_hash text not null,
  model text,
  predictions jsonb not null default '[]',
  evidence jsonb,
  failed boolean not null default false,
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists planting_forecast_runs_user_idx on planting_forecast_runs (user_id, id desc);

create table if not exists planting_forecast_edits (
  user_id uuid not null references users(id) on delete cascade,
  customer_id bigint not null,
  product_id bigint not null,
  delivery_date date not null,
  qty integer not null check (qty between 0 and 100000),
  updated_at timestamptz not null default now(),
  primary key (user_id, customer_id, product_id, delivery_date),
  foreign key (customer_id, user_id) references customers(id, user_id) on delete cascade,
  foreign key (product_id, user_id) references products(id, user_id) on delete cascade
);

create table if not exists planting_forecast_checks (
  user_id uuid not null references users(id) on delete cascade,
  sow_on date not null,
  through date not null,
  plan jsonb not null,
  predictions jsonb not null,
  actual jsonb,
  checked_at timestamptz,
  primary key (user_id, sow_on)
);

do $$
declare t text;
begin
  foreach t in array array['planting_forecast_runs','planting_forecast_edits','planting_forecast_checks'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to microgreen_app', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to microgreen_app using (user_id = app_user()) with check (user_id = app_user())', t);
  end loop;
end $$;
grant usage, select on sequence planting_forecast_runs_id_seq to microgreen_app;

-- Forecast extras may be cut for a real order while they are usable.
alter table plantings add column if not exists forecast_surplus boolean not null default false;

create table if not exists planting_forecast_absences (
  user_id uuid not null references users(id) on delete cascade,
  customer_id bigint not null,
  first_day date not null,
  last_day date not null check (last_day >= first_day),
  primary key (user_id, customer_id, first_day, last_day),
  foreign key (customer_id, user_id) references customers(id, user_id) on delete cascade
);
alter table planting_forecast_absences enable row level security;
grant select, insert, update, delete on planting_forecast_absences to microgreen_app;
drop policy if exists own_rows on planting_forecast_absences;
create policy own_rows on planting_forecast_absences for all to microgreen_app
  using (user_id = app_user()) with check (user_id = app_user());
alter table planting_forecast_checks add column if not exists locked boolean not null default false;
