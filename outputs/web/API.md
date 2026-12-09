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
| `GET /settings` · `PUT /settings` | `currency, timezone, rota_week1_start, planting_days[], harvest_days[], delivery_days[], tray_name, tray_length_cm, tray_width_cm, default_unit, invoice_prefix, invoice_next_no, payment_details`. `PUT` takes any subset. `saved:false` until first save |

`rota_week1_start` = any date inside a "week 1". Alternate-week customers (`week1`/`week2` rota lines) follow from it. Set it before using alternate weeks.

## Crops
| Route | Notes |
|---|---|
| `GET /crops` | shared catalogue + your own. Filters `q, category, group, allergen (or none), custom=true\|false, growing=true`. Each has `is_custom`, `growing` |
| `PUT /crops/:id/growing` | `{ growing: true\|false }`: switch a crop on or off as one you grow. The app's crop dropdowns only offer these; the API itself does not refuse others |
| `POST /crops` | your own crop: `{ name*, crop_group*, category*, allergens[], is_mix, allergen_notes, notes }` (slug is made for you) |
| `PATCH /crops/:id`, `DELETE /crops/:id` | own crops only (catalogue = 404). Delete is 409 while anything uses it |
| `GET /crops/:id/mix` · `PUT /crops/:id/mix` | what a mix is made of: `{ components: [{ crop_id, share_pct }] }`, parts add to ≤ 100 |

categories: `brassica mustard legume herb root/leaf flower grain/grass shoot mix`. allergens: UK-14 (`celery gluten crustaceans eggs fish lupin milk molluscs mustard nuts peanuts sesame soya sulphites`).

## Growing
| Route | Notes |
|---|---|
| `GET /guide` · `PUT /guide/:cropId` · `DELETE /guide/:cropId` | your planting guide, one row per catalogue crop (`has_entry`), with logged averages |
| `PATCH /guide/:cropId` | change only the guide fields sent (`PUT` replaces the whole entry). A longer `days_to_harvest` puts trays harvested automatically too soon back on the shelves |
| `GET/POST /plantings`, `PATCH/DELETE /plantings/:id` | `{ crop_id*, sown_on*, trays*, seed_g_per_tray, medium, notes, seed_batch_id }`. Rows include `trays_harvested, trays_unweighed, trays_discarded, trays_remaining, expected_harvest_on, auto_harvest`. Posting a sowing identical to one already logged adds its trays to that one (`200`, `merged: true`) |
| `GET/POST /harvests`, `PATCH/DELETE /harvests/:id` | `{ planting_id*, harvested_on*, trays*, yield_g, notes }`. Leave `yield_g` out to harvest now and weigh later. `planting_ids: [...]` instead of `planting_id` harvests several sowings of one crop and day at once (trays taken from each in turn, weight shared by trays; returns `ids`). Trays older than the crop's `days_to_harvest` are harvested automatically (`automatic: true`, `yield_g: null`, left out of yields); `PATCH` a `yield_g` to weigh them, `DELETE` to put them back and switch `auto_harvest` off for that planting. A crop with no `days_to_harvest` is never harvested automatically |
| `GET/POST /discards`, `PATCH/DELETE /discards/:id` | trays that failed: `{ planting_id*, discarded_on, trays*, reason, notes }`. reason: `mould damping_off pests dried_out poor_germination contamination overgrown unsold other` |
| `POST /seed-batches/record-purchases` | records every unlinked bag that has a size, price and date as a purchase, so costs use it. Answers `{ count }` |
| `GET /yield` | `{ yield[], totals, losses[] }` weighted g/tray per crop from harvests; `losses` = discard rate per crop |
| `GET/POST /seed-batches`, `PATCH/DELETE /seed-batches/:id` | seed bag log. `purchase_id` links a cost-sheet purchase (then size and price come from it, and changing them here changes the purchase). `record_purchase: true` also creates the seed cost item, the purchase and the recipe line, and links them. Derived: `used_g, left_g, trays_left, status, start_used_on, end_used_on, cost_per_g` |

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
| `POST /customers/:id/pause` | `{ paused* }` same as setting `active`. Pausing cancels their coming standing orders (not invoiced, paid or one-off ones); resuming restores them. Answers `{ taken_off, put_back, still_on }` |
| `GET /customers/summary` | one row per customer: orders, total_sold, balance_owed, last_delivery, oldest_unpaid_delivery |
| ⚙ `/customers` (`?active=&order_pattern=&customer_type=`) | `{ name*, customer_type, order_pattern (standing\|mixed\|random), terms (invoice\|sale_and_return\|cash\|prepaid), payment_days, contact_name, email, phone, address_line1, town, postcode, delivery_notes, notes, active }`. **random** = orders whenever, no set amount, no rota |
| ⚙ `/rota` (`?customer_id=&crop_id=&weekday=`) | standing orders: `{ customer_id*, product_id* (or, for older data, crop_id: exactly one), weekday*, qty*, cycle (every\|week1\|week2), unit, valid_from, valid_to }`. `valid_from` defaults to **today**: send an earlier date to cover past weeks. Random customers are refused. End a line by setting `valid_to` |
| `POST /standing-orders` | a whole standing order: `{ customer_id*, weekday*, valid_from*, valid_to, cycle, lines*: [{ product_id*, qty* }], make_regular }`, one rota line per product. `make_regular: true` changes a random customer to `mixed` |
| `GET /rota/week?start=` | what is due each day of that week + `rota_week` (1/2) + whether an order already exists |
| ⚙ `/prices` (`?customer_id=&crop_id=`) | `{ crop_id*, unit_price*, unit, customer_id, valid_from, valid_to }`. No `customer_id` = default price list; a customer's own price wins |
| ⚙ `/pack-weights` (`?crop_id=`) | `{ crop_id*, unit, grams* }` grams in one punnet/bag. Needed by the forecast |

## Products
What you sell (a "Salad box"): grams of each microgreen and the packaging used in **one unit**, plus its price. Packaging lines point at cost items (`kind consumable`, category `packaging` or `label`), so cost follows the latest purchase price. **Customers order products** (see Orders).
| Route | Notes |
|---|---|
| `GET /products` (`?active=true\|false`) · `GET /products/:id` | each product comes with `crops: [{ id, crop_id, crop_name, grams }]`, `packaging: [{ id, item_id, item_name, unit, qty, unit_cost, cost }]`, `total_g`, `packaging_cost`, `packaging_missing_cost`, `default_price` and `customer_prices: [{ customer_id, customer_name, unit_price }]` (today's prices). `packaging_cost` is `null` while any packaging line has no purchase price yet |
| `POST /products` | `{ name*, description, notes, active, crops: [{ crop_id, grams }], packaging: [{ item_id, qty }], default_price, customer_prices: [{ customer_id, unit_price }] }`. Name is unique per user (409). Same crop/item/customer twice, a zero amount, or a non-packaging item gives 400 |
| `PATCH /products/:id` | send only what changes. `crops` / `packaging` / `customer_prices`, when present, **replace** the whole list; `default_price: null` clears the default. A price change keeps history: the old row ends yesterday and a new one starts today (a second change the same day edits today's row) |
| `GET /products/costs` | what one unit costs to make today: `{ items: [{ product_id, unit_cost, missing[] }] }`, active products only |
| `GET /products/:id/price?customer_id=&date=` | the price that customer would be charged: `{ price, source: 'customer' \| 'default' \| null }` |
| ⚙ `/product-prices` (`?product_id=&customer_id=`) | the raw dated price rows: `{ product_id*, customer_id (blank = default), unit_price*, valid_from, valid_to, notes }`. A customer's own price beats the default; the latest `valid_from` that has started wins |
| `DELETE /products/:id` | removes the product, its lines and prices. A product that appears on an order or standing order cannot be deleted (409): set `active: false` instead |

## Orders
| Route | Notes |
|---|---|
| `GET /orders` | filters `customer_id, status, source, from, to, unpaid=true`. Each has `total, amount_paid, balance_owed` |
| `GET /orders/:id` | order + `lines[]` + `payments[]` |
| `POST /orders` | one-off order: `{ customer_id*, delivery_date*, lines*: [{ product_id*, qty_ordered, unit_price }], delivery_charge, status, order_date, invoice_ref, notes }`. A line is a product (or, for older data, a `crop_id`: exactly one of the two; one line per product per order). Missing `unit_price` is looked up: **the customer's own price for that product, else its default price**; no price = 400, never guessed. Lines come back with `product_id, product_name, crop_id, crop_name` and a generic `name` |
| `PATCH /orders/:id` | `delivery_date, order_date, status (draft\|confirmed\|delivered\|cancelled), invoice_ref, invoiced_on, delivery_charge, notes` |
| `PUT /orders/:id` | save the whole order at once: `{ delivery_date*, delivery_charge, invoice_ref, notes, lines*: [{ id?, product_id, qty_ordered, unit_price, qty_delivered?, qty_returned? }] }`. Lines with an `id` are changed, without one are added, left out are removed. Refused when cancelled |
| `POST /orders/:id/invoice` | gives it the next invoice number and date (safe to repeat). Refused for draft and cancelled orders |
| `POST /customers/:id/payments` | `{ amount*, paid_on, method, notes, order_ids? }` one payment covering several orders, oldest first (the last one in part if the money runs out). `order_ids` limits it to those invoices. Never more than is owed |
| `GET /packing?from=&to=` | per delivery day: `crops[]` grams to cut (mixes split into their parts), `products[]` with what goes in each, `packaging[]`, `orders[]` with addresses, `unknown[]` products with no greens, `not_created` standing orders not yet turned into orders. A month at most |
| `POST /orders/:id/deliver` | `{ lines?: [{ id, qty_delivered, qty_returned }] }` marks delivered; other lines delivered in full. `sold = delivered − returned` |
| `POST /orders/:id/lines` · `PATCH/DELETE /order-lines/:id` | edit lines |
| `POST /orders/:id/payments` · `DELETE /order-payments/:id` | `{ amount*, paid_on, method (cash\|bank_transfer\|card\|other), notes }`. Part payments are fine |
| `POST /orders/generate` | `{ from, to, customer_id?, include_deleted? }` (≤ 62 days): creates rota orders. Safe to repeat. Deliveries the user deleted stay out (`skipped_deleted`) unless `include_deleted: true`. Lines with no price make a **draft** and are listed in `missing_prices` (crops) / `missing_product_prices` (products) |
| `DELETE /orders/:id` | an order made from a standing order removes that one delivery for good (`rota_skips`); the standing order carries on |
| `POST /rota/skip` | `{ customer_id*, date* }` leave out one standing delivery that is not an order yet |
| `GET /orders?lines=true` | the same list with every order's `lines[]` and `payments[]` nested (one request instead of one per order). Orders also carry `cost`, `profit`, `unpriced_lines` |
| `POST /orders/:id/log-costs` | `{ recost?: true }` lines with no cost get one; `recost` re-prices every line at today's costs (refused once delivered) |
| `POST /snapshots/backfill` | for older rows with no logged cost: writes a cost using the prices of their own delivery / sowing day (`basis: 'backfilled'`). Rows that already have a cost are never touched |

### Costs are logged at the time (db/11_cost_snapshots.sql, server/snapshots.js)
Every order line stores `unit_cost` (cost of one unit sold) and every planting stores `tray_cost` (cost of one tray) **when it is logged**, with the working in `cost_snapshot` (recipe lines, prices used, yield, pack weight, what was missing). Later price, recipe, overhead or product changes never rewrite them; the database refuses to change a logged number except through the deliberate `recost` path. If something cannot be priced the number stays `null` and `cost_snapshot.missing` says why (nothing is guessed); fill it in later with `log-costs` / `backfill`. Order lines also expose `line_cost` and `line_profit`; plantings expose `tray_cost`, `total_cost`.

## Reports
| Route | Notes |
|---|---|
| `GET /profit?period=day\|week\|month\|year\|all&date=` or `?from=&to=` | `revenue, costs{consumables, consumables_wasted, tray_depreciation, overheads, equipment_depreciation, equipment_expensed, total}, profit, trays_harvested, trays_discarded, recipe_lines_missing_cost`. Costs are priced as at each harvest day. Failed trays count. If `recipe_lines_missing_cost > 0` profit is overstated by the unpriced lines |
| `GET /sales/weekly?from=&to=` | weekly sales, newest week first (default last 12 weeks). Weeks start Monday, by delivery date. Each week: `orders, items_sold, revenue, delivery_charges, paid, balance_owed`, `customers[]` (who bought, biggest first) and `crops[]` (what sold). Counts confirmed + delivered orders after returns, so it always matches `/profit` |
| `GET /sales/customers?from=&to=` | one row per week x customer: `revenue, cost, profit, orders, unpriced_lines`, using the costs logged on the order lines (default last 2 years). Feeds the customer pie chart / over-time chart on the Sales page |
| `GET /receivables` | unpaid orders with `due_on` and `days_overdue` |
| `GET /forecast?from=&to=` | trays to sow per crop and sow date from orders + rota not yet turned into orders, via pack weights, mixes, logged yield and days to harvest; trays already sown that day are subtracted. `missing` lists what it could not work out (`pack_weights, mix_components, yield, days_to_harvest, rota_anchor`); nothing is guessed. `complete: true` when nothing is missing |
| `GET /reminders?days=7` | `{ sow, harvest, deliveries, unpaid }` due in the window |
| `GET/…` ⚙ `/experiments`, ⚙ `/experiment-trays` (`?experiment_id=`), `GET /experiments/:id/results` | experiment log; results give trays and g/tray per variant |

## Notes for the front end
- `api()` in `src/auth.jsx` resolves to `{ ok:false, error }` on failure rather than throwing.
- Empty state is normal: a new user has no plantings, prices, pack weights or settings. The forecast/profit/per-tray endpoints say what is missing instead of returning zeros that look real.
- Suggested first-run order: settings → your crops (or use the catalogue) → planting guide → cost items/purchases/recipes → customers → products with prices → rota.
