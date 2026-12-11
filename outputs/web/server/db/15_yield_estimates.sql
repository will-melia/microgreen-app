-- What you expect a tray to give, until you have weighed one. Idempotent. No new tables, so row-level security already covers it.
--
--   planting_guide.est_yield_g_per_tray   your own estimate, grams per tray. Only the sowing plan uses it, and only for a crop with no weighed
--                                         harvest (user_crop_stats). It never counts as a harvest, an average or a cost.
alter table planting_guide add column if not exists est_yield_g_per_tray numeric;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'planting_guide_est_yield_check') then
    alter table planting_guide add constraint planting_guide_est_yield_check check (est_yield_g_per_tray > 0 and est_yield_g_per_tray <= 100000);
  end if;
end $$;
