import { useSowPlan } from './actions.jsx'
import { keys, useResource } from './data.jsx'
import { NONE, addDays, day10 } from './lib.js'
import { tagger } from './tags.js'

/** tagFor(cropId, sown, due?) for any sowing, there already or still to be made. */
export function useTags() {
  const plantings = useResource(keys.plantings).data?.plantings ?? NONE
  const guide = useResource(keys.guide).data?.guide ?? NONE
  const planned = useSowPlan().rows
  const dueOf = (cropId, sown) => {
    const days = Number(guide.find((g) => g.crop_id === cropId)?.days_to_harvest)
    return days > 0 ? addDays(sown, Math.round(days)) : null
  }
  // the week is the one the batch is fully grown in, whatever day it is cut. Sowings still to be made count too, so two planned batches for one week already have their two colours
  const tag = tagger([...plantings.map((p) => ({ crop_id: p.crop_id, sown: day10(p.sown_on), due: day10(p.expected_harvest_on) })),
    ...planned.map((r) => ({ crop_id: r.crop_id, sown: r.day, due: dueOf(r.crop_id, r.day) }))])
  return (cropId, sown, due) => tag(cropId, sown, due || dueOf(cropId, sown))
}

/** The colour and the week it is for. `before` = words in front ("For week"). */
export function WeekTag({ tag, before = '' }) {
  if (!tag) return null
  return <span className="wtag" style={{ background: tag.bg, color: tag.ink }}>{before}{tag.colour} · {tag.words}</span>
}
