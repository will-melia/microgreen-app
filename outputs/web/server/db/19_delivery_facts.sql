-- Products off the main list, and losses somebody should check. Idempotent. No new tables, so row-level security already covers it.
--
--   products.only_for   made for one customer: offered on their orders only (null = anybody)
--   products.shelved    true = kept off the main list and the order form, still on sale. false = somebody decided to keep it on. null = never looked
--   discards.check_note why this loss does not agree with the farm's other records; cleared once somebody has said what happened
--   discards.checked_on when they said, so the same question is not asked again
alter table products add column if not exists only_for bigint;
alter table products add column if not exists shelved boolean;
create or replace function customers_free_products() returns trigger language plpgsql as $$
begin
  update products set only_for = null where only_for = old.id and user_id = old.user_id;
  return old;
end $$;
drop trigger if exists customers_free_products_trg on customers;
create trigger customers_free_products_trg before delete on customers for each row execute function customers_free_products();

alter table discards add column if not exists check_note text check (char_length(check_note) <= 500);
alter table discards add column if not exists checked_on date;
