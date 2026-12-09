-- Authentication & multi-user schema. Idempotent: safe to re-run.
-- Data minimisation: we store only what is needed to sign people in and contact them.
--   email (required, login identifier), display_name (required), phone (optional, E.164).
-- Never stored: plaintext passwords, raw refresh/reset/invite tokens (only SHA-256 hashes).

create table if not exists users (
  id             uuid primary key default gen_random_uuid(),
  email          text not null,                       -- always stored lower-cased
  email_verified_at timestamptz,
  display_name   text not null,
  phone          text,                                -- optional, E.164 (+447700900123); not verified
  password_hash  text,                                -- argon2id; NULL for SSO-only accounts
  role           text not null default 'member' check (role in ('owner','admin','member')),
  status         text not null default 'active' check (status in ('active','disabled')),
  failed_logins  integer not null default 0,
  locked_until   timestamptz,
  last_login_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index if not exists users_email_key on users (lower(email));

create table if not exists oauth_identities (
  provider    text not null,                          -- 'google'
  subject     text not null,                          -- provider's stable user id ("sub")
  user_id     uuid not null references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (provider, subject)
);
create index if not exists oauth_identities_user_idx on oauth_identities (user_id);

-- One row per issued refresh token. Rotated on every use; a family is one login session.
create table if not exists refresh_tokens (
  id                   uuid primary key default gen_random_uuid(),
  family_id            uuid not null,
  user_id              uuid not null references users(id) on delete cascade,
  token_hash           bytea not null unique,         -- sha256 of the opaque token
  created_at           timestamptz not null default now(),
  expires_at           timestamptz not null,          -- sliding idle expiry
  absolute_expires_at  timestamptz not null,          -- hard cap for the whole family
  used_at              timestamptz,                   -- set when rotated
  revoked_at           timestamptz,
  user_agent           text,
  ip                   text
);
create index if not exists refresh_tokens_family_idx on refresh_tokens (family_id);
create index if not exists refresh_tokens_user_idx on refresh_tokens (user_id);

create table if not exists invites (
  id          uuid primary key default gen_random_uuid(),
  email       text not null,
  role        text not null default 'member' check (role in ('owner','admin','member')),
  token_hash  bytea not null unique,
  invited_by  uuid references users(id) on delete set null,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists invites_email_idx on invites (lower(email));

create table if not exists password_resets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  token_hash  bytea not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);

-- Security event trail. Holds IP + user agent (personal data): purge with `npm run auth:purge`.
create table if not exists audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  user_id     uuid,                                   -- no FK: survives account erasure
  event       text not null,
  ip          text,
  user_agent  text,
  meta        jsonb
);
create index if not exists audit_log_at_idx on audit_log (at);
create index if not exists audit_log_user_idx on audit_log (user_id);

-- Self-registration waits here until the emailed link is clicked; no user row exists before that,
-- so nobody can squat an email address they don't control.
create table if not exists registrations (
  id             uuid primary key default gen_random_uuid(),
  email          text not null,
  display_name   text not null,
  phone          text,
  password_hash  text not null,
  token_hash     bytea not null unique,
  expires_at     timestamptz not null,
  created_at     timestamptz not null default now()
);
create index if not exists registrations_email_idx on registrations (lower(email));
