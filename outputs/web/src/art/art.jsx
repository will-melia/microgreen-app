import { keys, useResource } from '../data.jsx'

// The drawings: one per crop (art/crops/<slug>.svg), and the things built from them: a punnet of a product, a tray as it grows, a bag of seed.
// Every crop drawing is put in the page once as a <symbol> and reused, so a tray of twelve clumps costs twelve references, not twelve copies.
const FILES = import.meta.glob('./crops/*.svg', { eager: true, query: '?raw', import: 'default' })
const HAVE = new Set()
const symbols = Object.entries(FILES).map(([path, svg]) => {
  const slug = path.split('/').pop().slice(0, -4)
  HAVE.add(slug)
  return `<symbol id="crop-${slug}" viewBox="0 0 64 64" fill="none">${svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')}</symbol>`
})
if (typeof document !== 'undefined' && !document.getElementById('crop-art')) {
  document.body.insertAdjacentHTML('afterbegin', `<svg id="crop-art" aria-hidden="true" style="position:absolute;width:0;height:0;overflow:hidden">${symbols.join('')}</svg>`)
}

// a crop someone added themselves has no drawing: use the closest one
const LIKE = [[/pea|bean|lentil/, 'pea-tendril'], [/radish/, 'radish-china-rose'], [/sunflower/, 'sunflower-black-oil-small-black-seeded'], [/basil/, 'basil-genovese'], [/kale/, 'kale-red-russian'],
  [/cress/, 'cress-plain-common'], [/mustard/, 'mustard-white'], [/beet/, 'beetroot-bulls-blood'], [/chard/, 'swiss-chard-fire-fresh'], [/cabbage/, 'red-cabbage'], [/broccoli|brassica/, 'broccoli-calabrese'],
  [/rocket|arugula/, 'rocket-cultivated'], [/fennel|dill/, 'fennel-florence'], [/corn|maize/, 'sweetcorn-shoots'], [/grass|barley|wheat/, 'wheatgrass'], [/coriander|cilantro/, 'coriander'], [/onion|leek|chive/, 'chives'],
  [/mint|lemon|sage|thyme|parsley|herb/, '_herb'], [/flower|viola|marigold|nasturtium/, '_flower']]
export function artFor(crop) {
  if (!crop) return '_leaf'
  if (HAVE.has(crop.slug)) return crop.slug
  if (crop.is_mix) return '_mix'
  const words = `${crop.name ?? ''} ${crop.crop_group ?? ''} ${crop.category ?? ''}`.toLowerCase()
  return LIKE.find(([re]) => re.test(words))?.[1] ?? '_leaf'
}

/** crop id -> crop, for pages that only know the id. */
export function useCropMap() {
  const crops = useResource(keys.crops).data?.crops
  return (id) => crops?.find((c) => c.id === id)
}
/** Short crop name: "Sunflower (Black Oil / Small Black Seeded)" is far too long for a tile. The full name stays in the title. */
// Two catalogue sunflowers differ only inside the brackets, so those keep a short form of it: "Sunflower (Black Oil)", "Sunflower (Tiny)".
const SAME_WITHOUT_BRACKETS = /^Sunflower \(/
export const shortName = (name) => {
  const s = String(name ?? '')
  const short = SAME_WITHOUT_BRACKETS.test(s) ? s.replace(/(?: Seeded)?(?: *\/[^)]*)?\)/, ')') : s.replace(/\s*\([^)]*\)/g, '')
  return short.replaceAll('/', ' / ').replace(/ +/g, ' ').trim()
}

/** One crop. Give it a crop, or just its id. */
export function CropArt({ crop, id, size = 44, className = '' }) {
  const byId = useCropMap()
  const slug = artFor(crop ?? byId(id))
  return <svg className={`art ${className}`} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true"><use href={`#crop-${slug}`} /></svg>
}

/** A clear punnet filled with what goes in the product, with the farm's green label on the front. `crops` = [{ crop_id }]. */
export function ProductArt({ crops = [], size = 64, className = '' }) {
  const byId = useCropMap()
  const slugs = (crops.length ? crops : [{}]).slice(0, 4).map((c) => artFor(c.crop_id ? byId(c.crop_id) : null))
  const spots = [[16, 0], [33, 1], [50, 2], [24.500, 3], [41.500, 4]]                              // back row last, so it is drawn first
  return (
    <svg className={`art ${className}`} width={size} height={size * 0.9} viewBox="0 0 80 72" aria-hidden="true">
      <path d="M7 34h66l-4.500 32a3 3 0 0 1-3 2.600h-51a3 3 0 0 1-3-2.600Z" fill="#eef2ea" />
      {spots.slice().reverse().map(([x, i]) => <use key={i} href={`#crop-${slugs[i % slugs.length]}`} x={x - 11} y={i > 2 ? 10 : 15} width="36" height="36" />)}
      <path d="M8 36h64l-4.200 29.500a3 3 0 0 1-3 2.600H15.200a3 3 0 0 1-3-2.600Z" fill="#fff" fillOpacity=".58" stroke="#aebda9" strokeWidth="1.400" />
      <path d="M5 33.500h70a2 2 0 0 1 0 4H5a2 2 0 0 1 0-4Z" fill="#f7faf4" stroke="#aebda9" strokeWidth="1.400" />
      <path d="M24 46h32a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H24a2 2 0 0 1-2-2V48a2 2 0 0 1 2-2Z" fill="#405247" />
      <path d="M40 57.500V52M40 52.500c0-2.500 1.600-4 4.600-4 0 3-1.700 4.300-4.600 4ZM40 54.500c0-2.200-1.500-3.400-4.200-3.400 0 2.600 1.600 3.700 4.200 3.400Z" fill="#cbd6a7" stroke="#cbd6a7" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  )
}

const ROWS = [[[26, .86], [53, .94], [80, .9], [107, .95], [134, .86]], [[14, .98], [40, 1.040], [66, .97], [94, 1.050], [120, .98], [146, 1]]]     // back row, front row: [x, how tall]
/**
 * A tray as it looks today: bare seed on the soil, shoots, then a full canopy on the day it is ready. `grown` is 0 to 1. While it is in
 * blackout a cover sits over it. All drawn from the crop's own picture, so a shelf of pea never looks like a shelf of radish.
 */
export function TrayArt({ crop, grown = 1, covered = false, className = '' }) {
  const slug = artFor(crop)
  const g = Math.max(0, Math.min(1, grown))
  const h = 18 + 46 * g                                                                              // height of a clump
  const seeds = g < 0.12
  return (
    <svg className={`tray-art ${className}`} viewBox="0 0 160 92" aria-hidden="true">
      <path d="M8 62h144l4 10H4Z" fill="#4d3d30" />
      {!seeds && ROWS[0].map(([x, k]) => <use key={x} href={`#crop-${slug}`} x={x - (h * k) / 2} y={66 - h * k} width={h * k} height={h * k} opacity=".82" />)}
      {!seeds && ROWS[1].map(([x, k]) => <use key={x} href={`#crop-${slug}`} x={x - (h * k) / 2} y={73 - h * k} width={h * k} height={h * k} />)}
      {seeds && [[18, 66], [31, 69], [44, 65], [57, 68], [70, 66], [84, 69], [97, 65], [110, 68], [123, 66], [137, 69], [146, 66], [25, 71], [51, 71], [77, 71], [104, 71], [130, 71]]
        .map(([x, y]) => <ellipse key={x} cx={x} cy={y} rx="2.200" ry="1.500" fill="#d9b98a" />)}
      {covered && <><path d="M6 70V30a8 8 0 0 1 8-8h132a8 8 0 0 1 8 8v40Z" fill="#2c352f" fillOpacity=".9" /><path d="M14 64V34a4 4 0 0 1 4-4h40" stroke="#fff" strokeOpacity=".22" strokeWidth="2" strokeLinecap="round" fill="none" />
        <path d="M91 51.500a13 13 0 0 1-16.500-16.500 13 13 0 1 0 16.500 16.500Z" fill="#cbd6a7" /></>}
      <path d="M3 70h154a2 2 0 0 1 2 2.300l-2.200 14a3 3 0 0 1-3 2.500H6.200a3 3 0 0 1-3-2.500L1 72.300A2 2 0 0 1 3 70Z" fill="#39423b" />
      <path d="M3 70h154a2 2 0 0 1 2 2.300l-.300 1.700H1.300L1 72.300A2 2 0 0 1 3 70Z" fill="#55625a" />
    </svg>
  )
}

/** A bag of seed with a window showing how much is left (0 to 1, or null when nobody knows). */
export function BagArt({ crop, level, size = 64 }) {
  const top = 60 - 26 * Math.max(0, Math.min(1, level ?? 0))
  return (
    <svg className="art" width={size * 0.82} height={size} viewBox="0 0 56 68" aria-hidden="true">
      <path d="M8 8h40l4 53a4 4 0 0 1-4 4.300H8A4 4 0 0 1 4 61Z" fill="#e4e9dc" stroke="#aebda9" strokeWidth="1.400" strokeLinejoin="round" />
      <path d="M8 3h40v7H8Z" fill="#405247" />
      <path d="M13 32h30v30H13Z" fill="#fff" />
      {level != null && <path d={`M13 ${top}h30V62H13Z`} fill="#d3ae74" />}
      <path d="M13 32h30v30H13Z" fill="none" stroke="#aebda9" strokeWidth="1.400" strokeLinejoin="round" />
      <use href={`#crop-${artFor(crop)}`} x="18" y="11" width="20" height="20" />
    </svg>
  )
}
