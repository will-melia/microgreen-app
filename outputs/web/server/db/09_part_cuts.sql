-- Part-cut trays: some greens are snipped from a tray and the tray stays on the shelf for later orders. Idempotent. Runs before 10_security.sql
-- (which locks the table down per user).
--
--   part_cuts   one snip of so many grams from a sowing. It is not a harvest: it counts in no yield average. What is still gone from the opened
--               tray = the snips written down after the last harvest or loss of that sowing (finishing a tray takes the opened one first)
create table if not exists part_cuts (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  planting_id  bigint not null,
  cut_on       date not null,
  grams        numeric not null check (grams > 0 and grams <= 100000),
  automatic    boolean not null default false,
  created_at   timestamptz not null default clock_timestamp(),
  foreign key (planting_id, user_id) references plantings (id, user_id) on delete cascade
);
create index if not exists part_cuts_planting_idx on part_cuts (planting_id);
-- the order things were written down must hold inside one save too
alter table harvests alter column created_at set default clock_timestamp();
alter table discards alter column created_at set default clock_timestamp();
