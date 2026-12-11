// Coloured tags: every week (Monday to Sunday) has a colour. A batch is tagged for the week it is fully grown, and keeps it from sowing to cutting, so it can be tagged on the shelf.
// A crop sown twice for the same week (two harvest days) gets a second colour for the later sowing. Plain functions, so they can be tested.
import { addDays, daysBetween, fmt } from './lib.js'

const FIRST = [['Yellow', '#f6c915', '#3a2e00'], ['Green', '#2f8a3c', '#fff'], ['Blue', '#2563c9', '#fff'], ['Pink', '#e55d9c', '#3d0820'], ['Orange', '#ef7d16', '#331800']]
const SECOND = [['Purple', '#7645b5', '#fff'], ['Red', '#c22f26', '#fff'], ['Teal', '#0e8a82', '#fff'], ['Brown', '#80522a', '#fff'], ['Grey', '#6b7178', '#fff']]
const ANCHOR = '2026-12-14'                                          // the Monday of a yellow week

const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7   // 1 = Monday
export const monday = (d) => addDays(d, 1 - weekday(d))

/** "14–20 Dec", "28 Dec – 3 Jan" */
export function weekWords(from) {
  const to = addDays(from, 6), a = fmt(from, { day: 'numeric' }), b = fmt(to, { day: 'numeric', month: 'short' })
  return from.slice(0, 7) === to.slice(0, 7) ? `${a}–${b}` : `${fmt(from, { day: 'numeric', month: 'short' })} – ${b}`
}

/**
 * `sowings` = every sowing there is, [{ crop_id, sown, due }], due = the day it is fully grown. Returns tagFor(cropId, sown, due) -> { week, words, colour, bg, ink }.
 * Sowings a day apart are one sowing (a few more trays put in next morning).
 */
export function tagger(sowings) {
  const by = new Map()                                              // crop|week -> its sowing days
  for (const s of sowings) {
    if (!s.sown || !s.due) continue
    const k = `${s.crop_id}|${monday(s.due)}`
    by.set(k, [...(by.get(k) ?? []), s.sown])
  }
  return (cropId, sown, due) => {
    if (!sown || !due) return null
    const week = monday(due)
    const first = [...(by.get(`${cropId}|${week}`) ?? []), sown].sort()[0]
    const n = ((Math.round(daysBetween(ANCHOR, week) / 7) % FIRST.length) + FIRST.length) % FIRST.length
    const [colour, bg, ink] = (daysBetween(first, sown) > 1 ? SECOND : FIRST)[n]
    return { week, words: weekWords(week), colour, bg, ink }
  }
}
