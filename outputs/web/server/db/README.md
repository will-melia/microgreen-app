# Database map

Apply with `npm run db:migrate` (files run in name order, all idempotent, one advisory lock so two runs cannot collide).
**One login = one farm.** Every data table has `user_id` and is erased with the user. The only shared rows are catalogue crops (`crops.user_id is null`).

| File | Tables / views / functions |
|---|---|
| `00_functions.sql` | `app_user()`, `touch_updated_at()`, `rota_week_of()` |
| `01_auth.sql` | users, oauth_identities, refresh_tokens, invites, password_resets, registrations, audit_log (account data: **no access for the app role**) |
| `02_profile.sql` | farm_profile (1 per user), farm_staff (names only), user_settings |
| `03_crops.sql` | crops (catalogue + own), mix_components, `crop_visible()` |
| `04_grow.sql` | growing_crops (what the dropdowns offer), planting_guide → plantings → harvests / discards → user_crop_stats. `harvests.yield_g` null = not weighed yet; `harvests.weighed_trays` (14_part_weights.sql) = how many of the trays the weight is for, null = all of them; `harvests.automatic` = the app wrote it down after a cutting day (server/harvestplan.js), nobody pressed it |
| `05_costs.sql` | cost_settings, cost_items → purchases / recipe_lines (dated, no overlapping lines per ingredient) / equipment_assets / overheads; views item_unit_costs, recipe_line_costs, crop_consumable_cost_per_tray, tray_depreciation_per_use, daily_overhead_costs; `item_unit_cost_asof()` |
| `06_seed.sql` | seed_batches (optional link to a purchase); adds plantings.seed_batch_id |
| `07_sales.sql` | customers, prices, pack_weights, customer_rota, orders → order_lines / order_payments; views order_totals, customer_sales, weekly_sales (week × customer), weekly_sales_by_crop (week × crop); `price_for()`, `rota_due()`. `orders.rota_date` is the standing-order day an order was made for, so moving its delivery date never creates it twice. `rota_skips` = single standing deliveries the user deleted (`rota_due()` leaves them out). `customers.active` = false pauses a customer: a trigger cancels their coming standing orders and `orders.paused_status` brings them back |
| `08_experiments.sql` | experiments → experiment_trays |
| `09_everyday.sql` | breaks (farm closed or a customer away; `rota_due()` leaves those days out), saved_requests (one-press saves that are safe to send twice), pack_ticks, run_stops (stop order per weekday), seed_weighings (what was really left in a bag). Adds `orders.held_status / break_choice / missed_at / missed_note / shop_stock / shop_left / shop_bill_for`, `order_lines.shop_sold`, `plantings.held_from`. Only adds: no existing row is changed |
| `09_billing.sql` | subscriptions (free/paid), token_ledger (append-only), `token_balance()`. Account data: no access for the app role |
| `09_products.sql` | products → product_crops (grams of each crop per unit) / product_packaging (packaging cost items per unit, only `packaging`/`label` consumables). `products.one_off` marks one made on an order for that order only; it is deleted with its order line |
| `11_cost_snapshots.sql` | `plantings.tray_cost` / `order_lines.unit_cost` (+ `cost_snapshot`, `cost_logged_at`, `line_cost`): the cost AT THE TIME it was logged; a trigger locks a logged number (no new tables) |
| `12_rule_names.sql` | fixed names for the either/or rules on recipes, equipment and overheads, so `auth/middleware.js` can explain them in plain words |
| `14_part_weights.sql` | `harvests.weighed_trays`, so a weight can be for some of the trays (no new tables) |
| `15_yield_estimates.sql` | `planting_guide.est_yield_g_per_tray`: what you expect a tray to give, used for the sowing plan (forecast) and the harvest plan until one is weighed |
| `16_sow_day.sql` | `planting_guide.sow_day`: the weekday each crop is sown, used by the sowing plan before the farm's planting days |
| `17_customer_stage.sql` | `customers.stage` (to contact ... sampled, customer, used to buy, lost, do not contact) and the triggers that keep `active` in step with it: only a customer is active or paused, and new business makes someone a customer. `stage_set_at` null = not decided yet, for `scripts/import_customer_stages.js` (no new tables) |
| `18_tray_weights.sql` | `harvests.tray_weights`: each tray's own weight when weighed one by one; `yield_g` is their total (no new tables) |
| `19_delivery_facts.sql` | `products.only_for` and `products.shelved`, `discards.check_note` and `checked_on` (no new tables). The order columns it goes with (`booked_on`, `date_verified`, `is_estimate`, `import_ref`) are in `07_sales.sql`, beside the views that read them |
| `25_planting_forecast.sql` | Planting forecast runs, owner edits, absences and checks; forecast settings on `user_settings`; `plantings.forecast_surplus`. Applies its own row-level-security policy. |
| `10_security.sql` | role `microgreen_app`, grants, row-level security policies |
| `23_agent_memory.sql` | `agent_folders`, `agent_files` (pages: markdown, status, `prompt_slot` = always in the prompt, full-text `tsv` + title trigram index), `agent_file_versions` (old state of every change), `agent_reminders`, `agent_memory_changes` (the undo ledger). Sorts after `10_security.sql`, so it applies its own row-level-security policy; 10 also lists the tables and skips any that do not exist yet. Needs `pg_trgm` (the store falls back to ilike without it) |
| `24_agent_actions.sql` | Chat-scoped assistant write history, confirmation proposals and call claims. Applies its own row-level-security policy. |

## How links stay inside one user
Child rows reference parents by `(id, user_id)` (e.g. `harvests → plantings`, `orders → customers`), so a row can never point at another
user's parent. Crops are referenced by id only, so row-level security checks `crop_visible(crop_id)` on every write (catalogue or own crops only).

## How data is kept private
The API runs each request as role `microgreen_app` with `app.user_id` set (`server/db.js`, `asUser` / `req.db`). Policies are
`user_id = app_user()` on every data table. Views filter by `app_user()` themselves (Postgres 14 views would otherwise skip row-level security).
`security.test.js` fails if a table with a `user_id` is added without being listed in `10_security.sql`.

## Single sources of truth
- Seed cost: a seed batch linked to a purchase reads size and price from it.
- Seed rate (g/tray): planting's own → batch → planting guide → logged average.
- Per-tray costs, balances owed, yields and totals are always derived, never typed in.
- Which weeks are rota week 1/2: `user_settings.rota_week1_start`.
