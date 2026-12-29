# Planting forecast

Apply migrations before starting the API. Enable **Predict orders** under **Setup → Planting forecast**. The automatic horizon is the longest configured growing time plus seven days, bounded to 21–42 days. Spare demand starts at 0% and applies to expected grams before whole-tray rounding.

The assistant uses `FORECAST_MODEL`, or the configured chat model when that is unset. The existing OpenRouter key and zero-retention provider settings apply. A refresh saves one farm snapshot and sends a focused request per eligible customer. Unchanged evidence is reused and successful order, settings, time-off and memory writes queue a single refresh after a brief pause. An unavailable model leaves the sowing list on written orders and the rota. To sow shows the last successful update.

`planting_forecast_runs`, `planting_forecast_edits` and `planting_forecast_absences` store forecasts and owner decisions. They do not create order or billing records. Confirmed tray demand is filled first. Extra trays recorded from the sow list can serve actual orders that arrive while the crop is still usable. Once past their final cutting day, they can be cleared from the physical shelf through the usual outcome form. The app does not write them down as harvested just to clear them.

## Coverage and revenue

Each request has an inclusive planning calendar, the target customer’s product history, active delivery rules, relevant saved demand notes, dated commitments and a farm sales comparison. Each customer’s sales list gives accounting date, revenue and known net units. Six complete Monday to Sunday weeks and the current week to date are separate. Missing measurements stay unknown. A receipt alone supplies no evidence of quantity.

The rota determines standing dates. For other buyers, three visits in six weeks can establish a fortnightly cycle even when products change. Allow three days of variation and one skipped cycle. Older observations and frequency hints extracted from customer notes can support weaker patterns. Raw CRM notes stay out of the forecast. Weekly checks distinguish likely and possible visits, off weeks and bookings. A visit without reliable product evidence goes to review. A repeated product can supply a low-confidence median quantity when the model omits a visit. Breaks, cancellations, bookings, edits and saved guidance still take priority. A saved page about one customer leaves that customer to the model, and the repeated-pattern check still covers everyone else. A customer without a standing order, other than a sale-or-return shop, is left out once they are more than four weeks, and twice their usual gap, past their last purchase, not counting weeks with no records, unless the farm's guidance names them.

Orders and the planting forecast show a projected value using bookings, priced standing deliveries, rota estimates and visible predictions at the applicable prices. Projected sales never enter billing. The reference average divides total revenue by the number of recorded weeks in the six-week window. The range check needs at least three recorded weeks and excludes partial or unpriced comparisons. A warning asks for review, and never resizes orders. The review checks expected visits on their own cycle. Without a cycle it also flags uncovered customers who bought in at least 80% of recorded weeks.

## Late top-ups

Once a crop's sowing day has passed and it is still short, the plan does not simply ask for more trays (`forecast()` in `server/reports.js`):

- **Spare trays first** (`server/swaps.js`). Spare trays of a crop in the same products or mixes make up the shortage when they are ready on the days that run short. At most a third of the short crop's part in those mixes is swapped, a crop sold on its own is never replaced, and each spare gram is used once. The gap is measured on booked and expected orders, without the spare percentage. Sowings that would still be asked for come first; one missed longer ago is only covered when the spare covers all of it. The item then carries `swap: { trays, with: [{ crop_id, crop_name, grams }], or: [other crops that could do it alone] }`. To sow lists it under **Covered by spare trays**, with **Sow anyway** while there is time.
- **Only if it can be ready.** On a farm with harvest days, a sowing made today that could not be cut for any of its deliveries is not asked for (`too_late_trays`). Booked orders it leaves short are still listed as not covered.

A tray number the farm has set itself is never changed by either rule.

## Evaluation

To sow saves a snapshot for the current sowing day. **All sown** freezes it when the sowing is recorded. **Forecast check** compares snapshots with recorded orders and shop sales after the delivery window has settled. Modelled leftover trays are shown separately from trays actually logged as discarded. Margin suggestions require eight weeks with usable observations and report how much observed irregular demand could have been covered under the chosen margin. History imported before forecasts were recorded does not reliably show what was known on a sowing date.

Run the offline comparison from `outputs/web`.

```sh
node scripts/backtest_planting_forecast.js <farm-email> <from> <to> [model ...]
```

With no candidate models the script uses stored predictions. Candidate models make one model request per saved weekly evidence pack. The reports identify observed quantities and estimated surplus. Overlapping windows are reported individually. Use `scripts/forecast_history_audit.sql` to inspect the historical records available for a farm.

## Agent integration

The assistant reaches the forecast through its tool registry (`server/agent/tools/defs/forecast.js`): read and change expected orders, refresh, and save a forecast absence. Predict orders and the spare percentage are part of its settings tool.
