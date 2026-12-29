// When a sowing day has passed and that crop is still short, spare trays of another crop can make it up, instead of a late extra sowing.
// Only where a customer would get the same greens anyway: both crops are in the same product or mix, and no more than SWAP_SHARE of the crop's
// part in those mixes is swapped. A crop sold on its own is never replaced. Spare = trays on the shelf, ready on the days that are short, that no
// order, standing order or expected order for their own crop needs. The safety extra on expected orders is left out on both sides.
import { EARLY_DAYS } from './harvestplan.js'
import { addDays } from './dates.js'

/** At most this much of a crop's part in the mixes is made up with another crop. */
export const SWAP_SHARE = 1 / 3
const KEEPS = 3                              // no harvest days set: a grown tray is good this many days (as when cutting every day)
const sum = (rows, f) => rows.reduce((a, r) => a + f(r), 0)

/** The days the grams run out: from the first harvest day `have` no longer covers, to the last. */
function shortDays(deliveries, have) {
  const days = [...deliveries].sort((a, b) => a.harvest_by.localeCompare(b.harvest_by))
  let left = have
  const first = days.find((d) => { left -= d.grams; return left < -1e-6 }) ?? days.at(-1)
  return [first.harvest_by, days.at(-1).harvest_by]
}

/**
 * Hands out the spare trays, each gram once. (No database, no clock.)
 *   sowings  onTheShelf(): [{ crop_id, opens_on, final_on, left, used, unattended_from }]
 *   wanted   Map crop_id -> [{ harvest_by, grams }]: everything that crop is needed for
 *   crops    Map crop_id -> { name, g_per_tray }
 *   weekdays the farm has harvest days
 * The answer is a function: (deliveries of the short crop, grams of it there are, grams it is short) -> { swaps: [{ crop_id, crop_name, grams }], or, short, keep }
 * One crop does it alone where it can: the one with the least to spare over, so the bigger spares stay free. `or` = the others that could, for you to choose by taste.
 */
export function spareTrays({ sowings, wanted, crops, weekdays }) {
  const window = (s) => (weekdays ? [s.opens_on, s.final_on] : [addDays(s.opens_on, -EARLY_DAYS), addDays(s.final_on, KEEPS)])
  const taken = new Map()                     // crop -> what it has already been promised to
  return (deliveries, have, short) => {
    const [from, to] = shortDays(deliveries, have)
    const shared = new Map()
    for (const d of deliveries) for (const [id, g] of d.shared ?? []) shared.set(id, (shared.get(id) ?? 0) + g)
    let room = sum(deliveries, (d) => d.mixed ?? 0) * SWAP_SHARE
    const offers = [...shared].map(([crop_id, grams]) => {
      const crop = crops.get(crop_id)
      const mine = sowings.filter((s) => s.crop_id === crop_id && window(s)[0] <= from && window(s)[1] >= to && !(s.unattended_from && s.unattended_from <= to))
      if (!crop?.g_per_tray || !mine.length) return null
      const first = mine.map((s) => window(s)[0]).sort()[0], last = mine.map((s) => window(s)[1]).sort().at(-1)
      const needed = sum([...(wanted.get(crop_id) ?? []), ...(taken.get(crop_id) ?? [])].filter((w) => w.harvest_by >= first && w.harvest_by <= last), (w) => w.grams)
      const spare = sum(mine, (s) => Math.max(0, s.left * crop.g_per_tray - (s.used ?? 0))) - needed
      return { crop_id, crop_name: crop.name, most: Math.min(spare, grams * SWAP_SHARE) }
    }).filter((o) => o?.most > 0).sort((a, b) => b.most - a.most || a.crop_id - b.crop_id)
    const alone = room >= short ? offers.filter((o) => o.most >= short - 1e-6).reverse() : []
    const out = []
    for (const o of alone.length ? alone : offers) {
      const grams = Math.min(o.most, room, short)
      if (!(grams > 1e-6)) break
      room -= grams
      short -= grams
      out.push({ crop_id: o.crop_id, crop_name: o.crop_name, grams })
    }
    /** Keep these grams for this: they are not spare for anything else. */
    const keep = () => { for (const o of out) taken.set(o.crop_id, [...(taken.get(o.crop_id) ?? []), { harvest_by: to, grams: o.grams }]) }
    return { swaps: out, or: alone.slice(1).map(({ crop_id, crop_name }) => ({ crop_id, crop_name })), short, keep }
  }
}
