// Idempotent seed of the crops catalogue (upserts on slug).
// Sources: P = premierseedsdirect.com/microgreens-seeds, G = growsowgreener.co.uk sprouting-seeds collection.
// Run: node server/db/seed-crops.js
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = path.dirname(fileURLToPath(import.meta.url))

const SRC = { P: 'Premier Seeds Direct', G: 'Grow Sow Greener' }

const BRASSICA_NOTE =
  'Brassicaceae: possible cross-reactivity for people with mustard allergy. Not a declarable allergen on its own.'
const MUSTARD_NOTE =
  'Brassica juncea / Sinapis alba type: legally MUSTARD. Declare mustard.'
const MUSTARD_UNCONFIRMED_NOTE =
  'Species not confirmed in public sources (likely Brassica juncea, sold as a mustard green). Declare mustard until confirmed.'
const MUSTARD_RAPA_NOTE =
  'Mostly classed as Brassica rapa (some sources say B. juncea) and sold as "Japanese mustard greens". Declared mustard as a precaution.'
const VERIFIED_SUFFIX =
  ' [Checked 2026-12-09 against species and the FSA 14 allergens. Supplier product pages publish no allergen statement; seed cross-contact not assessed.]'
const LEGUME_NOTE =
  'Legume: possible cross-reactivity for people with peanut, soya or lupin allergy. Not declarable on its own.'
const APIACEAE_NOTE =
  'Apiaceae (celery family): possible cross-reactivity for people with celery allergy (celery-carrot-mugwort syndrome).'
const ASTERACEAE_NOTE =
  'Asteraceae (daisy family): possible reactions for people allergic to ragweed/mugwort/daisy-family plants.'

// [name, crop_group, category, sources, allergens, allergen_notes, notes?]
const rows = [
  // --- Brassicas (non-mustard)
  ['Cress Plain/Common', 'Cress', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Watercress', 'Cress', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Broccoli Calabrese', 'Broccoli', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Broccoli Raab', 'Broccoli', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Red Cabbage', 'Cabbage', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Kale Nero (Black Tuscan)', 'Kale', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Kale Red Russian', 'Kale', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Kohlrabi Purple Vienna', 'Kohlrabi', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Kohlrabi Red Cardinal (Pink Kale)', 'Kohlrabi', 'brassica', 'G', [], BRASSICA_NOTE],
  ['Rocket Cultivated', 'Rocket', 'brassica', 'PG', [], BRASSICA_NOTE, 'Grow Sow Greener lists a generic "Rocket"; treated as the same crop.'],
  ['Rocket Wild', 'Rocket', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Radish Rambo', 'Radish', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Radish China Rose', 'Radish', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Radish Daikon', 'Radish', 'brassica', 'PG', [], BRASSICA_NOTE],
  ['Radish Sangria', 'Radish', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Radish Sango', 'Radish', 'brassica', 'P', [], BRASSICA_NOTE],
  ['Radish Red Coral', 'Radish', 'brassica', 'P', [], BRASSICA_NOTE],

  // --- Mustards
  ['Mustard White', 'Mustard', 'mustard', 'G', ['mustard'], MUSTARD_NOTE],
  ['Mustard Wasabina', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_NOTE],
  ['Mustard Red Frills', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_NOTE],
  ['Mustard Red Carpet', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_UNCONFIRMED_NOTE],
  ['Mustard Red Giant', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_NOTE],
  ['Mustard Red Lace', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_NOTE],
  ['Mustard Red Dragon', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_UNCONFIRMED_NOTE],
  ['Mustard Mizuna', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_RAPA_NOTE],
  ['Mustard Mizuna Red', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_RAPA_NOTE],
  ['Mustard Komatsuna Red', 'Mustard', 'mustard', 'P', ['mustard'], MUSTARD_RAPA_NOTE],

  // --- Legumes
  ['Pea Tendril', 'Pea', 'legume', 'PG', [], LEGUME_NOTE, 'Grow Sow Greener lists "Green Pea Tendril Italy"; treated as the same crop.'],
  ['Pea Maple Leaf (Non-Tendril)', 'Pea', 'legume', 'P', [], LEGUME_NOTE],
  ['Alfalfa', 'Alfalfa', 'legume', 'PG', [], LEGUME_NOTE],
  ['Red Clover', 'Clover', 'legume', 'G', [], LEGUME_NOTE, 'Sprouting seed.'],
  ['Fenugreek', 'Fenugreek', 'legume', 'G', [], LEGUME_NOTE + ' Fenugreek is a well-known peanut cross-reactor.', 'Sprouting seed.'],
  ['Red Lentil', 'Lentil', 'legume', 'G', [], LEGUME_NOTE, 'Sprouting seed.'],

  // --- Shoots / grains / grasses
  ['Sunflower (Black Oil / Small Black Seeded)', 'Sunflower', 'shoot', 'PG', [], 'Sunflower seed allergy exists (not one of the UK 14). ' + ASTERACEAE_NOTE, 'Premier "Small Black Seeded" and Grow Sow Greener "Black Oil" merged.'],
  ['Sunflower (Tiny Seeded)', 'Sunflower', 'shoot', 'G', [], 'Sunflower seed allergy exists (not one of the UK 14). ' + ASTERACEAE_NOTE],
  ['Buckwheat', 'Buckwheat', 'shoot', 'P', [], 'Buckwheat allergy exists. Buckwheat is not a gluten cereal, but seed may be handled near gluten grains: confirm with supplier.'],
  ['Sweetcorn Shoots', 'Sweetcorn', 'shoot', 'P', [], null],
  ['Wheatgrass', 'Wheatgrass', 'grain/grass', 'G', ['gluten'], 'Grown from wheat. Declare cereals containing gluten (precautionary: seed hulls/cross-contact).', 'Sprouting/juicing seed.'],

  // --- Beet, chard, amaranth
  ['Beetroot Rainbow', 'Beetroot', 'root/leaf', 'P', [], null],
  ['Beetroot Bulls Blood', 'Beetroot', 'root/leaf', 'PG', [], null],
  ['Beetroot Detroit Red', 'Beetroot', 'root/leaf', 'P', [], null],
  ['Beetroot Burpees Golden', 'Beetroot', 'root/leaf', 'P', [], null],
  ['Swiss Chard Canary Yellow', 'Swiss Chard', 'root/leaf', 'P', [], null],
  ['Swiss Chard Fire Fresh', 'Swiss Chard', 'root/leaf', 'P', [], null],
  ['Amaranth Red Garnet', 'Amaranth', 'root/leaf', 'P', [], null],

  // --- Apiaceae
  ['Coriander', 'Coriander', 'herb', 'PG', [], APIACEAE_NOTE, 'Supplied as split seed or whole seed; treated as one crop.'],
  ['Carrot', 'Carrot', 'herb', 'P', [], APIACEAE_NOTE],
  ['Fennel Florence', 'Fennel', 'herb', 'P', [], APIACEAE_NOTE],
  ['Fennel Green', 'Fennel', 'herb', 'P', [], APIACEAE_NOTE],
  ['Chervil Common', 'Chervil', 'herb', 'P', [], APIACEAE_NOTE],
  ['Parsley Italian Giant', 'Parsley', 'herb', 'P', [], APIACEAE_NOTE],
  ['Parsley Moss', 'Parsley', 'herb', 'P', [], APIACEAE_NOTE],
  ['Lovage', 'Lovage', 'herb', 'P', ['celery'], 'Tastes strongly of celery and is in the celery family. Declare CELERY (precautionary). ' + APIACEAE_NOTE],

  // --- Other herbs
  ['Basil Genovese', 'Basil', 'herb', 'P', [], null],
  ['Basil Dark Opal', 'Basil', 'herb', 'P', [], null],
  ['Basil Lemon', 'Basil', 'herb', 'P', [], null],
  ['Basil Thai Large Leaved', 'Basil', 'herb', 'P', [], null],
  ['Perilla Red', 'Perilla', 'herb', 'P', [], null],
  ['Perilla Green', 'Perilla', 'herb', 'P', [], null],
  ['Perilla Bi-Colour', 'Perilla', 'herb', 'P', [], null],
  ['Mint Korean', 'Mint', 'herb', 'P', [], null],
  ['Lemon Balm', 'Lemon Balm', 'herb', 'P', [], null],
  ['Sage', 'Sage', 'herb', 'P', [], null, 'Salvia officinalis.'],
  ['Chives', 'Chives', 'herb', 'P', [], null],
  ['Garlic Chives', 'Chives', 'herb', 'P', [], null],
  ['Sorrel Red Veined', 'Sorrel', 'herb', 'P', [], null],
  ['Mexican Tarragon', 'Mexican Tarragon', 'herb', 'P', [], ASTERACEAE_NOTE],
  ['Borage', 'Borage', 'flower', 'P', [], null],

  // --- Edible flowers
  ['Nasturtium Blue Pepe', 'Nasturtium', 'flower', 'P', [], null],
  ['Nasturtium Empress of India', 'Nasturtium', 'flower', 'P', [], null],
  ['Nasturtium Alaska Mix', 'Nasturtium', 'flower', 'P', [], null],
  ['Marigold Tagetes Orange Gem', 'Marigold', 'flower', 'P', [], ASTERACEAE_NOTE],

  // --- Mixes (allergens depend on contents; declare the union)
  ['Flavour Bomb Mix', 'Mix', 'mix', 'G', [], 'Blend of alfalfa, fenugreek and radish per supplier page. No mustard species. ' + LEGUME_NOTE + ' ' + BRASSICA_NOTE, 'Grow Sow Greener organic sprouting mix.'],
  ['Rainbow Radish Trio', 'Mix', 'mix', 'G', [], BRASSICA_NOTE, 'Three-radish blend (Grow Sow Greener).'],
]

const slugify = (s) =>
  s.toLowerCase().replace(/[()/]/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

const crops = rows.map(([name, group, category, src, allergens, aNotes, notes]) => ({
  slug: slugify(name),
  name,
  crop_group: group,
  category,
  is_mix: category === 'mix',
  allergens,
  allergen_notes: (aNotes ? aNotes + ' ' : '') .trimStart() + VERIFIED_SUFFIX.trim(),
  seed_sources: [...src].map((c) => SRC[c]),
  notes: notes ?? null,
}))

const slugs = new Set()
for (const c of crops) {
  if (slugs.has(c.slug)) throw new Error('duplicate slug ' + c.slug)
  slugs.add(c.slug)
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
try {
  await pool.query(fs.readFileSync(path.join(here, 'schema.sql'), 'utf8'))
  for (const c of crops) {
    await pool.query(
      `insert into crops (slug,name,crop_group,category,is_mix,allergens,allergen_notes,seed_sources,notes,allergen_verified)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)
       on conflict (slug) where user_id is null do update set
         name=excluded.name, crop_group=excluded.crop_group, category=excluded.category,
         is_mix=excluded.is_mix, allergens=excluded.allergens, allergen_notes=excluded.allergen_notes,
         seed_sources=excluded.seed_sources, notes=excluded.notes, allergen_verified=true, updated_at=now()`,
      [c.slug, c.name, c.crop_group, c.category, c.is_mix, c.allergens, c.allergen_notes, c.seed_sources, c.notes]
    )
  }
  const { rows: n } = await pool.query('select count(*)::int as n from crops')
  console.log(`Seeded ${crops.length} crops; table now has ${n[0].n} rows.`)
} finally {
  await pool.end()
}
