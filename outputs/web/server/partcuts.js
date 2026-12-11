// Grams already snipped from the opened tray of each sowing (db/09_part_cuts.sql): the snips since its last harvest or loss.
export const OPEN_G = `
  select pc.planting_id, sum(pc.grams)::float8 as g from part_cuts pc
   where pc.user_id = $1
     and pc.created_at > coalesce(greatest((select max(created_at) from harvests h where h.planting_id = pc.planting_id and h.user_id = pc.user_id),
                                           (select max(created_at) from discards d where d.planting_id = pc.planting_id and d.user_id = pc.user_id)), '-infinity')
   group by 1`
