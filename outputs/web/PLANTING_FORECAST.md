# Planting forecast

Apply migrations before starting the API. Enable **Predict orders** under **Setup → Planting forecast**. The automatic horizon is the longest configured growing time plus seven days, bounded to 21–42 days. Spare demand starts at 0% and applies to expected grams before whole-tray rounding.

The assistant uses `FORECAST_MODEL`, or the configured chat model when that is unset. The existing OpenRouter key and zero-retention provider settings apply. A refresh sends one evidence pack per farm. Unchanged evidence is reused and successful order, settings, time-off and memory writes queue a single refresh after a brief pause. An unavailable model leaves the sowing list on written orders and the rota. To sow shows the last successful update.

`planting_forecast_runs`, `planting_forecast_edits` and `planting_forecast_absences` store forecasts and owner decisions. They do not create order or billing records. Confirmed tray demand is filled first. Extra trays recorded from the sow list can serve actual orders that arrive while the crop is still usable. Once past their final cutting day, they can be cleared from the physical shelf through the usual outcome form. The app does not write them down as harvested just to clear them.

## Evaluation

To sow saves a snapshot for the current sowing day. **All sown** freezes it when the sowing is recorded. **Forecast check** compares snapshots with recorded orders and shop sales after the delivery window has settled. Modelled leftover trays are shown separately from trays actually logged as discarded. Margin suggestions require eight weeks with usable observations and report how much observed irregular demand could have been covered under the chosen margin. History imported before forecasts were recorded does not reliably show what was known on a sowing date.

Run the offline comparison from `outputs/web`.

```sh
node scripts/backtest_planting_forecast.js <farm-email> <from> <to> [model ...]
```

With no candidate models the script uses stored predictions. Candidate models make one model request per saved weekly evidence pack. The reports identify observed quantities and estimated surplus. Overlapping windows are reported individually. Use `scripts/forecast_history_audit.sql` to inspect the historical records available for a farm.

## Agent integration

The chat on this branch exposes forecast lookup, changes to an expected order, spare margin, and customer absence reminders. After merging the other agent's chat rewrite, register these same handlers under that chat's tool registry with `FORECAST_TOOLS` and `runForecastTool` from `server/planting-forecast/agent.js`. The memory reader and lesson writer use the other branch's memory tables and store when present. Setup notes and saved forecast lessons supply context before that merge.
