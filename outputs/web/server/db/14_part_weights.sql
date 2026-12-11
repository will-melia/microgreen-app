-- A harvest's weight can be for some of its trays only (weigh 1 of 10, or 3 of 10). Idempotent. No new tables, so row-level security already covers it.
--
--   harvests.weighed_trays   how many of the trays yield_g is the weight of; null = all of them (or nothing weighed, when yield_g is null too)
--
-- Grams per tray is always yield_g / coalesce(weighed_trays, trays), so weighing one tray never makes the other nine look empty.
alter table harvests add column if not exists weighed_trays integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'harvests_weighed_trays_check') then
    alter table harvests add constraint harvests_weighed_trays_check
      check (weighed_trays is null or (yield_g is not null and weighed_trays > 0 and weighed_trays < trays));
  end if;
end $$;
