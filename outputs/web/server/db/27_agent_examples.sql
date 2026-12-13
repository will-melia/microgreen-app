-- Only the priority order of task types, never the farm details or model output.
create table if not exists agent_examples (
  user_id uuid not null references users(id) on delete cascade,
  day date not null,
  topics text[] not null,
  primary key (user_id, day)
);
alter table agent_examples enable row level security;
grant select, insert, update, delete on agent_examples to microgreen_app;
drop policy if exists own_rows on agent_examples;
create policy own_rows on agent_examples for all to microgreen_app
  using (user_id = app_user()) with check (user_id = app_user());
