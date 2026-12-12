-- The assistant's action ledger and chat-scoped confirmation proposals.
create table if not exists agent_actions (
  id              bigserial primary key,
  user_id         uuid not null references users(id) on delete cascade,
  chat_id         text not null,
  request_id      text not null,
  call_key        text not null,
  args_hash       text not null,
  tool            text not null,
  args            jsonb not null,
  result          jsonb not null,
  undo            jsonb,
  created_at      timestamptz not null default clock_timestamp(),
  undo_started_at timestamptz,
  undone_at       timestamptz,
  unique (user_id, call_key)
);

create index if not exists agent_actions_chat_idx on agent_actions (user_id, chat_id, id desc);

create table if not exists agent_proposals (
  user_id      uuid not null references users(id) on delete cascade,
  chat_id      text not null,
  tool         text not null,
  args_hash    text not null,
  request_id   text not null,
  expires_at   timestamptz not null,
  primary key (user_id, chat_id, tool, args_hash)
);

-- Reserve a call before talking to the API. An uncertain transport failure must never replay a write.
-- The ledger above contains successful actions only.
create table if not exists agent_call_claims (
  user_id     uuid not null references users(id) on delete cascade,
  call_key    text not null,
  request_id  text not null,
  args_hash   text not null,
  created_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, call_key),
  unique (user_id, request_id, args_hash)
);

do $$
declare
  t text;
begin
  foreach t in array array['agent_actions','agent_proposals','agent_call_claims'] loop
    execute format('alter table %I enable row level security', t);
    execute format('grant select, insert, update, delete on %I to microgreen_app', t);
    execute format('drop policy if exists own_rows on %I', t);
    execute format('create policy own_rows on %I for all to microgreen_app using (user_id = app_user()) with check (user_id = app_user())', t);
  end loop;
end $$;
grant usage, select on sequence agent_actions_id_seq to microgreen_app;
