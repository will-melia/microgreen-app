// "Download my data": every farm record as CSV files in one zip. It needs only a sign-in, not a plan, so it still works
// at a trial limit and after a subscription ends. Queries run as the user, so row-level security limits them to their own.
import { Router } from 'express'
import { noStore, requireAuth } from './auth/middleware.js'
import { userDb } from './db.js'
import { todayIso } from './dates.js'
import { makeZip } from './agent/memory/zip.js'

export const router = Router()
router.use(noStore, requireAuth)

// file name -> table. (The assistant's notes have their own download on the Memory page.)
export const TABLES = {
  'farm': 'farm_profile', 'team': 'farm_staff', 'settings': 'user_settings',
  'customers': 'customers', 'standing-orders': 'customer_rota', 'standing-orders-skipped': 'rota_skips',
  'orders': 'orders', 'order-lines': 'order_lines', 'payments': 'order_payments',
  'products': 'products', 'product-crops': 'product_crops', 'product-packaging': 'product_packaging', 'product-prices': 'product_prices',
  'crop-prices': 'prices', 'pack-weights': 'pack_weights', 'crops-you-grow': 'growing_crops', 'growing-guide': 'planting_guide', 'mixes': 'mix_components',
  'sowings': 'plantings', 'harvests': 'harvests', 'part-cuts': 'part_cuts', 'discards': 'discards',
  'seed-bags': 'seed_batches', 'seed-weighings': 'seed_weighings',
  'cost-items': 'cost_items', 'purchases': 'purchases', 'recipes': 'recipe_lines', 'equipment': 'equipment_assets', 'running-costs': 'overheads',
  'trials': 'experiments', 'trial-trays': 'experiment_trays', 'time-off': 'breaks',
}

function cell(v) {
  if (v == null) return ''
  let s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v)
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`            // a spreadsheet must not run it as a formula
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}
export const csv = (columns, rows) => [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'

router.get('/', async (req, res) => {
  const db = userDb(req.auth.userId)
  const files = await db.tx(async (c) => {
    // dates come out as written (2026-12-13), not shifted into a time zone
    await c.query("set local datestyle = 'ISO'")
    const out = []
    for (const [name, table] of Object.entries(TABLES)) {
      const { rows, fields } = await c.query({ text: `select * from ${table}`, types: { getTypeParser: () => (v) => v } })
      const columns = fields.map((f) => f.name).filter((n) => n !== 'user_id')
      out.push({ name: `${name}.csv`, data: Buffer.from('﻿' + csv(columns, rows)) })
    }
    // the crops those files refer to by number: the shared list and your own
    const { rows } = await c.query('select id, name, crop_group, category, (user_id is not null) as yours from crops order by id')
    out.push({ name: 'crop-names.csv', data: Buffer.from('﻿' + csv(['id', 'name', 'crop_group', 'category', 'yours'], rows)) })
    return out
  })
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="farm-data-${todayIso()}.zip"` })
  res.send(makeZip(files))
})
