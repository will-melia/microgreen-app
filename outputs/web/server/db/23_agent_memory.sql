-- The assistant's memory. Idempotent. Runs AFTER 10_security.sql (the number sorts later), so this file locks its own tables down
-- per user at the end, the same way 10_security.sql does; 10_security.sql also lists the names, so a later re-run picks them up too.
--
--   agent_folders         a folder of pages, e.g. '/customers/' or '/customers/shops/' (at most three deep), with the one line that goes in the index
--   agent_files           one page: markdown text under a path like '/customers/example-cafe'. prompt_slot says the page is always in the
--                         prompt ('farm' or 'rules'), with prompt_text as its short version. status leaves 'live' when a page is archived,
--                         finished or dropped, and then it drops out of the normal search. check_on is the day a plan is looked at again
--   agent_file_versions   the OLD state of a page, kept every time it changes, moves, is restored or deleted (file_id is not a foreign key,
--                         so the history of a deleted page stays)
--   agent_reminders       things that only matter for a while; the end date does the ending (ended_early = ended by hand)
--   agent_memory_changes  the undo ledger: one plain-English line per change to anything above, with what it was before and after
--
-- Text search: Postgres full-text search over title, summary and content, plus trigram similarity on the title so a misspelt name still
-- finds its page. If pg_trgm cannot be installed here the store falls back to ilike (server/agent/memory/store.js).

do $$
begin
  create extension if not exists pg_trgm;
exception when others then
  raise notice 'pg_trgm is not available (%): page titles will be searched with ilike instead', sqlerrm;
end $$;

create table if not exists agent_folders (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  path         text not null check (path ~ '^(/[a-z0-9]+(-[a-z0-9]+)*){1,3}/$' and char_length(path) <= 200),
  description  text not null default '' check (char_length(description) <= 200),
  created_at   timestamptz not null default now(),
  unique (user_id, path)
);

create table if not exists agent_files (
  id              bigserial primary key,
  user_id         uuid not null references users(id) on delete cascade,
  path            text not null check (path ~ '^(/[a-z0-9]+(-[a-z0-9]+)*){2,4}$' and char_length(path) <= 200),
  title           text not null check (char_length(title) between 1 and 120),
  summary         text not null default '' check (char_length(summary) <= 200),
  content         text not null default '' check (char_length(content) <= 20000),
  prompt_slot     text check (prompt_slot in ('farm','rules')),
  prompt_text     text check (char_length(prompt_text) <= 20000),
  status          text not null default 'live' check (status in ('live','archived','done','dropped')),
  check_on        date,
  opened_count    integer not null default 0 check (opened_count >= 0),
  last_opened_at  timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  tsv             tsvector generated always as (
                    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
                    setweight(to_tsvector('english', coalesce(summary, '')), 'B') ||
                    setweight(to_tsvector('english', coalesce(content, '')), 'C')) stored,
  unique (user_id, path)
);
create index if not exists agent_files_tsv_idx on agent_files using gin (tsv);
create index if not exists agent_files_status_idx on agent_files (user_id, status);
create index if not exists agent_files_slot_idx on agent_files (user_id, prompt_slot) where prompt_slot is not null;
-- Reading a page counts how often it is opened (opened_count); that must not look like an edit, so updated_at only moves on a real change.
drop trigger if exists touch_updated_at on agent_files;
create trigger touch_updated_at before update on agent_files for each row
  when (old.opened_count = new.opened_count) execute function touch_updated_at();

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_trgm') then
    execute 'create index if not exists agent_files_title_trgm_idx on agent_files using gin (title gin_trgm_ops)';
  end if;
end $$;

create table if not exists agent_file_versions (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  file_id      bigint,
  path         text not null,
  title        text not null,
  summary      text not null default '',
  content      text not null default '',
  prompt_slot  text,
  prompt_text  text,
  status       text not null default 'live',
  saved_at     timestamptz not null default clock_timestamp(),
  saved_by     text not null check (saved_by in ('agent','owner','tidy','undo'))
);
create index if not exists agent_file_versions_file_idx on agent_file_versions (user_id, file_id, saved_at desc);
create index if not exists agent_file_versions_path_idx on agent_file_versions (user_id, path, saved_at desc);

create table if not exists agent_reminders (
  id           bigserial primary key,
  user_id      uuid not null references users(id) on delete cascade,
  text         text not null check (char_length(text) between 1 and 500),
  starts_on    date not null default current_date,
  ends_on      date not null,
  ended_early  boolean not null default false,
  created_at   timestamptz not null default now(),
  check (ends_on >= starts_on)
);
create index if not exists agent_reminders_user_idx on agent_reminders (user_id, ends_on);

create table if not exists agent_memory_changes (
  id          bigserial primary key,
  user_id     uuid not null references users(id) on delete cascade,
  at          timestamptz not null default clock_timestamp(),
  actor       text not null check (actor in ('agent','owner','tidy')),
  kind        text not null,
  summary     text not null,
  before      jsonb,
  after       jsonb,
  undone_at   timestamptz
);
create index if not exists agent_memory_changes_user_idx on agent_memory_changes (user_id, at desc);

-- Row-level security (as in 10_security.sql, which ran before these tables existed on a new database).
do $$
declare
  t text;
  seq text;
begin
  foreach t in array array['agent_folders','agent_files','agent_file_versions','agent_reminders','agent_memory_changes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from microgreen_app', t);
    execute format('grant select, insert, update, delete on %I to microgreen_app', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to microgreen_app using (user_id = app_user()) with check (user_id = app_user())', t);
    seq := pg_get_serial_sequence(format('%I', t), 'id');
    if seq is not null then execute format('grant usage, select on sequence %s to microgreen_app', seq); end if;
  end loop;
end $$;
