-- Moving a delivery whose greens are already cut. Idempotent. A new column only, so row-level security already covers it and no row changes.
--
--   orders.cut_crops   the crops of this order that are cut already (it was moved to a later day and the greens kept). The harvest plan and the
--                      sowing plan do not ask for them again
alter table orders add column if not exists cut_crops integer[];
