// Growing figures to start a farm off, so a crop is not blank the first time it is switched on. They are the figures one
// working farm uses (days from sowing to harvest, grams of seed a tray), by crop group. Groups that farm does not grow are
// left out on purpose: a blank is better than a guess. The grower's own figures replace them at any time.
const STARTERS = {
  borage: [16, 30], broccoli: [10, 25], coriander: [16, 30], fennel: [16, 20], mustard: [16, 11],
  nasturtium: [16, 80], pea: [11, 250], radish: [10, 60], sunflower: [11, 110],
}
export const STARTER_NOTE = 'Typical starting figures. Check them against your own trays and change them to suit.'

/** Fill in a newly switched-on crop, unless this farm already has figures for it. */
export async function startingFigures(db, userId, cropId) {
  const { rows: [c] } = await db.query('select crop_group, is_mix from crops where id = $1', [cropId])
  const figures = !c?.is_mix && STARTERS[c?.crop_group?.toLowerCase()]
  if (!figures) return
  await db.query(
    `insert into planting_guide (user_id, crop_id, days_to_harvest, seed_g_per_tray, notes) values ($1,$2,$3,$4,$5)
     on conflict (user_id, crop_id) do nothing`, [userId, cropId, ...figures, STARTER_NOTE])
}
