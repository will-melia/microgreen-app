-- Trays weighed one by one keep their own weights. Idempotent. No new tables, so row-level security already covers it.
--
--   harvests.tray_weights   grams of each tray that was weighed; null = one weight was typed for the lot (or nothing weighed)
--
-- yield_g stays their total and weighed_trays how many there are, so nothing that adds up weights has to know about this.
alter table harvests add column if not exists tray_weights numeric[];
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'harvests_tray_weights_check') then
    alter table harvests add constraint harvests_tray_weights_check
      check (tray_weights is null or (yield_g is not null and cardinality(tray_weights) between 1 and trays));
  end if;
end $$;
