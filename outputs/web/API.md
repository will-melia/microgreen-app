# API reference (for building the front end)

Base: `/api`. JSON in, JSON out. Every response has `ok: true|false`; failures have `error` (a message fit to show the user).
Everything except `/api/health`, `/api/auth/*` and the JWKS needs `Authorization: Bearer <access token>` (see AUTH.md; `api()` in
`src/auth.jsx` does this and refreshes the token). **One login = one farm**: you only ever get your own data, enforced in the
database (row-level security), not just the routes. There is no farm id, team login or user id anywhere in the API.

Conventions: dates are `YYYY-MM-DD`; money is a number in the user's currency (`settings.currency`, display only);
weekdays are ISO numbers (1 = Monday … 7 = Sunday); ids are numbers. Optional fields can be omitted or sent as `null`/`""`.
Status codes: 400 bad input (message says which field), 401 not signed in, 404 not yours / not found, 409 clash or in use
(duplicate, still referenced, not enough trays left…).

**Generic CRUD routes** (marked ⚙): `GET /x` list (`{ items }`, optional `?col=value` filters shown), `GET /x/:id` (`{ item }`),
`POST /x` (201, `{ id, item }`), `PATCH /x/:id` (send only what changes), `DELETE /x/:id`.

## Plans and tokens
Three things, kept simple: **free** (an account exists, no app access), **paid** (app access), **tokens** (credit for the AI agent).
- A free account can sign in, finish onboarding and call `/billing`. Every other data route returns **402** with `code: "plan_required"`: show the upgrade screen.
- Access is checked on every request, so ending a plan or disabling an account takes effect immediately.
- Platform owners/admins always have access.

| Route | Notes |
|---|---|
| `GET /billing` | `{ plan: free\|paid, access, paid_until, cancelling, tokens }` |
| `GET /billing/plans` | `{ plans, token_packs }` for the pricing screen. Prices are `null` until you set them in `server/plans.js` |
| `GET /billing/tokens` | `{ balance, history[] }` last 100 movements |
| `PUT /admin/users/:id/plan` | admin: `{ plan: 'paid'\|'free', until?: 'YYYY-MM-DD' }` (no `until` = no end date) |
| `POST /admin/users/:id/tokens` | admin: `{ amount, note }` positive = grant, negative = take away. Returns `balance` |

Users cannot change their own plan or balance (no database access to those tables). Not built yet: taking payment. When a provider is added, its webhook calls `activatePaid()` / `creditTokens()` in `server/billing.js`; the agent calls `spendTokens(userId, amount, requestId)`, which gives **402** `tokens_required` when the balance is too low and charges once per request id. The balance can never go below zero.

## Account, farm, settings
| Route | Notes |
|---|---|
| `GET /auth/me`, auth routes | see AUTH.md. `user` has `onboarded` (no `farmId`/`farmRole` any more) |
| `GET /onboarding` | `{ needsOnboarding, me, farm, staff }` (`farm` is `null` until saved) |
| `PUT /onboarding/me` | `{ displayName, jobTitle, aboutMe, phone }` |
| `PUT /onboarding/farm` | `{ name*, addressLine1*, addressLine2, town*, county, postcode, country, phone, website, farmType, teamSize, about }` |
| `PUT /onboarding/farm/notes` | `{ aiNotes }` text for the future AI assistant |
| `PUT /onboarding/staff` | `{ staff: [{ name, job, kind }] }` replaces the list. Names only: staff cannot sign in |
| `POST /onboarding/complete` | needs a farm profile |
| `GET /settings` · `PUT /settings` | `currency, timezone, rota_week1_start, planting_days[], harvest_days[], delivery_days[], tray_name, tray_length_cm, tray_width_cm, default_unit`. `PUT` takes any subset. `saved:false` until first save |

`rota_week1_start` = any date inside a "week 1". Alternate-week customers (`week1`/`week2` rota lines) follow from it. Set it before using alternate weeks.

## Crops
| Route | Notes |
|---|---|
| `GET /crops` | shared catalogue + your own. Filters `q, category, group, allergen (or none), custom=true\|false`. Each has `is_custom` |
| `POST /crops` | your own crop: `{ name*, crop_group*, category*, allergens[], is_mix, allergen_notes, notes }` (slug is made for you) |
| `PATCH /crops/:id`, `DELETE /crops/:id` | own crops only (catalogue = 404). Delete is 409 while anything uses it |
| `GET /crops/:id/mix` · `PUT /crops/:id/mix` | what a mix is made of: `{ components: [{ crop_id, share_pct }] }`, parts add to ≤ 100 |

categories: `brassica mustard legume herb root/leaf flower grain/grass shoot mix`. allergens: UK-14 (`celery gluten crustaceans eggs fish lupin milk molluscs mustard nuts peanuts sesame soya sulphites`).

## Growing
| Route | Notes |
|---|---|
| `GET /guide` · `PUT /guide/:cropId` · `DELETE /guide/:cropId` | your planting guide, one row per catalogue crop (`has_entry`), with logged averages |
| `GET/POST /plantings`, `PATCH/DELETE /plantings/:id` | `{ crop_id*, sown_on*, trays*, seed_g_per_tray, medium, notes, seed_batch_id }`. Rows include `trays_harvested, trays_discarded, trays_remaining, expected_harvest_on` |
| `GET/POST /harvests`, `PATCH/DELETE /harvests/:id` | `{ planting_id*, harvested_on*, trays*, yield_g*, notes }` |
| `GET/POST /discards`, `PATCH/DELETE /discards/:id` | trays that failed: `{ planting_id*, discarded_on, trays*, reason, notes }`. reason: `mould damping_off pests dried_out poor_germination contamination overgrown unsold other` |
| `GET /yield` | `{ yield[], totals, losses[] }` weighted g/tray per crop from harvests; `losses` = discard rate per crop |
| `GET/POST /seed-batches`, `PATCH/DELETE /seed-batches/:id` | seed bag log. `purchase_id` links a cost-sheet purchase (then size and price come from it). Derived: `used_g, left_g, trays_left, status, start_used_on, end_used_on, cost_per_g` |

Trays can never be over-accounted: harvested + discarded ≤ sown (API gives 409, the database refuses too).

## Costs (`/costs/…`)
| Route | Notes |
|---|---|
| `GET/PUT /costs/settings` | `default_unit_cost_method (latest\|average_recent), average_recent_n, include_labour` |
| `GET /costs/items?kind=&archived=` + ⚙ `/costs/items` | `{ name*, kind* (consumable\|equipment\|overhead), unit*, category, unit_cost_method, notes, archived }`. The list adds `unit_cost` |
| ⚙ `/costs/purchases` (`?item_id=`) | `{ item_id*, purchased_on*, price_paid*, pack_size*, supplier, notes }`. Keep every purchase; price changes flow through |
| `GET /costs/recipes?crop_id=` + ⚙ `/costs/recipes` | what goes into one tray of a crop (your own ingredients and amounts; per crop, not per customer): `{ crop_id*, item_id*, qty_per_tray` **or** `from_planting_guide: true, valid_from?, valid_to? }`. **Lines are dated**: empty start = since the beginning, empty end = still current. To change compost, set `valid_to` on the old line and add a new line with `valid_from` the next day. Past profit keeps the recipe that applied on each harvest day. The same ingredient can't overlap itself in time (409); different ingredients can (e.g. two composts in a trial). The list shows `valid_from`, `valid_to`, `is_current` and `cost_per_tray` (for lines that apply today) |
| ⚙ `/costs/equipment` (`?item_id=`) | `{ item_id*, purchased_on*, price_each*, quantity, resale_each, method* (straight_line\|per_use\|expense_now), life_years, life_uses, retired_on }` |
| ⚙ `/costs/overheads` (`?item_id=`) | `{ item_id*, valid_from*, valid_to, basis (amount\|estimate), amount+frequency, or watts+hours_per_day+price_per_kwh }` |
| `GET /costs/daily-overheads` | today's daily figure per overhead / straight-line asset |
| `GET /costs/per-tray` | per crop: `consumables_per_tray, tray_depreciation, overhead_per_tray, total_per_tray`. `total_per_tray` is `null` while a recipe line has no price; `overhead_per_tray` is `null` until trays have been sown |

## Customers, prices, rota
| Route | Notes |
|---|---|
| `GET /customers/summary` | one row per customer: orders, total_sold, balance_owed, last_delivery, oldest_unpaid_delivery |
| ⚙ `/customers` (`?active=&order_pattern=&customer_type=`) | `{ name*, customer_type, order_pattern (standing\|mixed\|random), terms (invoice\|sale_and_return\|cash\|prepaid), payment_days, contact_name, email, phone, address_line1, town, postcode, delivery_notes, notes, active }`. **random** = orders whenever, no set amount, no rota |
| ⚙ `/rota` (`?customer_id=&crop_id=&weekday=`) | standing orders: `{ customer_id*, crop_id*, weekday*, qty*, cycle (every\|week1\|week2), unit, valid_from, valid_to }`. `valid_from` defaults to **today**: send an earlier date to cover past weeks. Random customers are refused. End a line by setting `valid_to` |
| `GET /rota/week?start=` | what is due each day of that week + `rota_week` (1/2) + whether an order already exists |
| ⚙ `/prices` (`?customer_id=&crop_id=`) | `{ crop_id*, unit_price*, unit, customer_id, valid_from, valid_to }`. No `customer_id` = default price list; a customer's own price wins |
| ⚙ `/pack-weights` (`?crop_id=`) | `{ crop_id*, unit, grams* }` grams in one punnet/bag. Needed by the forecast |

## Orders
| Route | Notes |
|---|---|
| `GET /orders` | filters `customer_id, status, source, from, to, unpaid=true`. Each has `total, amount_paid, balance_owed` |
| `GET /orders/:id` | order + `lines[]` + `payments[]` |
| `POST /orders` | one-off order: `{ customer_id*, delivery_date*, lines*: [{ crop_id, qty_ordered, unit, unit_price }], delivery_charge, status, order_date, invoice_ref, notes }`. Missing `unit_price` is looked up (customer price, then default list); no price = 400, never guessed |
| `PATCH /orders/:id` | `delivery_date, order_date, status (draft\|confirmed\|delivered\|cancelled), invoice_ref, invoiced_on, delivery_charge, notes` |
| `POST /orders/:id/deliver` | `{ lines?: [{ id, qty_delivered, qty_returned }] }` marks delivered; other lines delivered in full. `sold = delivered − returned` |
| `POST /orders/:id/lines` · `PATCH/DELETE /order-lines/:id` | edit lines |
| `POST /orders/:id/payments` · `DELETE /order-payments/:id` | `{ amount*, paid_on, method (cash\|bank_transfer\|card\|other), notes }`. Part payments are fine |
| `POST /orders/generate` | `{ from, to }` (≤ 62 days): creates rota orders. Safe to repeat. Lines with no price make a **draft** and are listed in `missing_prices` |
| `DELETE /orders/:id` | |

## Reports
| Route | Notes |
|---|---|
| `GET /profit?period=day\|week\|month\|year\|all&date=` or `?from=&to=` | `revenue, costs{consumables, consumables_wasted, tray_depreciation, overheads, equipment_depreciation, equipment_expensed, total}, profit, trays_harvested, trays_discarded, recipe_lines_missing_cost`. Costs are priced as at each harvest day. Failed trays count. If `recipe_lines_missing_cost > 0` profit is overstated by the unpriced lines |
| `GET /sales/weekly?from=&to=` | weekly sales, newest week first (default last 12 weeks). Weeks start Monday, by delivery date. Each week: `orders, items_sold, revenue, delivery_charges, paid, balance_owed`, `customers[]` (who bought, biggest first) and `crops[]` (what sold). Counts confirmed + delivered orders after returns, so it always matches `/profit` |
| `GET /receivables` | unpaid orders with `due_on` and `days_overdue` |
| `GET /forecast?from=&to=` | trays to sow per crop and sow date from orders + rota not yet turned into orders, via pack weights, mixes, logged yield and days to harvest; trays already sown that day are subtracted. `missing` lists what it could not work out (`pack_weights, mix_components, yield, days_to_harvest, rota_anchor`); nothing is guessed. `complete: true` when nothing is missing |
| `GET /reminders?days=7` | `{ sow, harvest, deliveries, unpaid }` due in the window |
| `GET/…` ⚙ `/experiments`, ⚙ `/experiment-trays` (`?experiment_id=`), `GET /experiments/:id/results` | experiment log; results give trays and g/tray per variant |

## Notes for the front end
- `api()` in `src/auth.jsx` resolves to `{ ok:false, error }` on failure rather than throwing.
- Empty state is normal: a new user has no plantings, prices, pack weights or settings. The forecast/profit/per-tray endpoints say what is missing instead of returning zeros that look real.
- Suggested first-run order: settings → your crops (or use the catalogue) → planting guide → cost items/purchases/recipes → customers → prices + pack weights → rota.
