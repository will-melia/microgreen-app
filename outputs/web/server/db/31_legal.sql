-- Who accepted which version of the terms (shared/legal.js). Idempotent.
-- Account data, like the auth tables: the app role (microgreen_app) has NO access. Rows go when the account is deleted.
create table if not exists legal_acceptances (
  user_id      uuid not null references users(id) on delete cascade,
  version      text not null check (char_length(version) between 1 and 40),
  accepted_at  timestamptz not null default now(),
  primary key (user_id, version)
);
revoke all on legal_acceptances from microgreen_app;
