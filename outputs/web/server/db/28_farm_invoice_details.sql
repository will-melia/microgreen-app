-- What an invoice needs besides the farm's name and address, and the farm's logo. Idempotent.
alter table farm_profile
  add column if not exists legal_name     text check (char_length(legal_name) <= 160),     -- you or your company, if not the farm name
  add column if not exists email          text check (char_length(email) <= 254),          -- printed on invoices; not the sign-in email
  add column if not exists vat_number     text check (char_length(vat_number) <= 20),
  add column if not exists company_number text check (char_length(company_number) <= 20);

-- The logo is kept apart from farm_profile, so reading the profile (pages, the assistant) never carries a picture along.
-- Always a JPEG: the browser makes it one before sending, which the invoice PDF can use as it is.
create table if not exists farm_logo (
  user_id     uuid primary key references users(id) on delete cascade,
  image       bytea not null check (octet_length(image) <= 200000),
  updated_at  timestamptz not null default now()
);

-- 10_security.sql sorts before this file, so on a new database the policy is applied here.
alter table farm_logo enable row level security;
revoke all on farm_logo from microgreen_app;
grant select, insert, update, delete on farm_logo to microgreen_app;
drop policy if exists own_rows on farm_logo;
create policy own_rows on farm_logo for all to microgreen_app using (user_id = app_user()) with check (user_id = app_user());

drop trigger if exists touch_updated_at on farm_logo;
create trigger touch_updated_at before update on farm_logo for each row execute function touch_updated_at();
