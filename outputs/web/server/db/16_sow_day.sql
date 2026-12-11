-- The weekday you sow a crop on. Idempotent. No new tables, so row-level security already covers it.
--
--   planting_guide.sow_day   1 = Monday … 7 = Sunday. The sowing plan puts this crop on that weekday; empty means any of your planting days
--                            (user_settings.planting_days).
alter table planting_guide add column if not exists sow_day smallint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'planting_guide_sow_day_check') then
    alter table planting_guide add constraint planting_guide_sow_day_check check (sow_day between 1 and 7);
  end if;
end $$;
