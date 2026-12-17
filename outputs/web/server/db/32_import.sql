-- Spreadsheets a farm has uploaded to bring its records in (server/import/). Idempotent. The cells are kept only until the
-- data has been loaded, or until the next upload. Runs after 10_security.sql, so it locks its own table down at the end.
create table if not exists imports (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  files       text[] not null,
  sheets      jsonb,                         -- [{ key, file, name, rows: [[cell]] }]; null once loaded
  plan        jsonb,                         -- what the assistant worked out: which columns mean what
  summary     text check (char_length(summary) <= 20000),
  report      jsonb,                         -- what the last dry run, or the load itself, found
  status      text not null default 'new' check (status in ('new','planned','loaded')),
  created_at  timestamptz not null default now()
);
create index if not exists imports_user_idx on imports (user_id, id desc);

alter table imports enable row level security;
revoke all on imports from microgreen_app;
grant select, insert, update, delete on imports to microgreen_app;
grant usage, select on sequence imports_id_seq to microgreen_app;
drop policy if exists own_rows on imports;
create policy own_rows on imports for all to microgreen_app using (user_id = app_user()) with check (user_id = app_user());
