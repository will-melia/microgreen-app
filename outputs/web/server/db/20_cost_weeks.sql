-- Weekly profit like the farm's tracker. Idempotent. No new tables, so row-level security already covers it.
--   cost_settings.counted_from   weeks ending before this day show sales only, no costs or profit (null = from the first sowing)
alter table cost_settings add column if not exists counted_from date;
