-- Experiments (plan step 15): change one thing, compare trays, write down what you learned. Idempotent. Per-user.
--   experiments        one row per test: what you changed, what you expected, what you concluded
--   experiment_trays   the arms of the test (control, variant A...) with the trays and yield each gave; optionally linked
--                      to the planting the trays came from so the result can be traced back to the sowing record
create table if not exists experiments (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 120),
  variable    text not null check (char_length(variable) between 1 and 200),   -- the one thing changed: shelf level, seed rate, medium...
  hypothesis  text check (char_length(hypothesis) <= 2000),
  crop_id     integer references crops(id),                                    -- null when the test spans crops
  status      text not null default 'planned' check (status in ('planned','running','finished','abandoned')),
  started_on  date,
  ended_on    date,
  conclusion  text check (char_length(conclusion) <= 4000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, user_id),
  check (ended_on is null or started_on is null or ended_on >= started_on)
);
create index if not exists experiments_user_idx on experiments (user_id, started_on desc);
drop trigger if exists touch_updated_at on experiments;
create trigger touch_updated_at before update on experiments for each row execute function touch_updated_at();

create table if not exists experiment_trays (
  id             bigserial primary key,
  user_id        uuid not null references users(id) on delete cascade,
  experiment_id  bigint not null,
  variant        text not null check (char_length(variant) between 1 and 80),   -- "control", "10% more seed", "top shelf"...
  planting_id    bigint,
  trays          integer not null check (trays > 0 and trays <= 10000),
  yield_g        numeric check (yield_g >= 0 and yield_g <= 10000000),          -- null until harvested
  notes          text check (char_length(notes) <= 2000),
  created_at     timestamptz not null default now(),
  foreign key (experiment_id, user_id) references experiments (id, user_id) on delete cascade,
  foreign key (planting_id, user_id) references plantings (id, user_id)
);
create index if not exists experiment_trays_exp_idx on experiment_trays (user_id, experiment_id);
create index if not exists experiment_trays_planting_idx on experiment_trays (planting_id);
