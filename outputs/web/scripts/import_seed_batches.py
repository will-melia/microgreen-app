#!/usr/bin/env python3
"""Copy the Seed Batches tab of the Costing + Grow Log sheet into the app's seed_batches table.

Read-only on the sheet. Dry-run by default (prints what it would insert); --commit writes.
Batches whose ref already exists for the user are skipped, so it is safe to re-run.
Product links are not in the sheet; fill them in from the app.

  AI_OS_GOOGLE_SA_JSON=~/.config/ai-os/google-sa.json \
  python3 scripts/import_seed_batches.py --email you@example.com [--commit]
"""
import argparse, os, subprocess, sys
from pathlib import Path

CONNECTORS = Path(__file__).resolve().parents[5] / "tools" / "connectors"   # <ai os>/tools/connectors
sys.path.insert(0, str(CONNECTORS))
import sheets  # noqa: E402

SHEET = "1luevLHhak73NDV-4MouQkhCQ2khA3qe6YMl8X4sp-cg"
MODE = {"TRACKING": "tracking", "WAITING": "waiting", "IGNORE": "ignored"}


def q(v):
    return "null" if v in (None, "") else "'" + str(v).replace("'", "''") + "'"


def num(v):
    v = str(v).replace("£", "").replace(",", "").strip()
    try:
        return float(v)
    except ValueError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--email", required=True, help="app user who owns the batches")
    ap.add_argument("--db", default=os.environ.get("DATABASE_URL", "postgresql://willmelia@localhost:5432/microgreen"))
    ap.add_argument("--commit", action="store_true")
    a = ap.parse_args()

    rates = {}
    for r in sheets.read_values(SHEET, worksheet="Variables"):
        if r and r[0].lower().endswith(" seed rate") and len(r) > 2 and r[2].strip() == "g/tray":
            rates[r[0][: -len(" seed rate")].strip().lower()] = num(r[1])

    # First / last sow date per seed batch from the Grow Log, for the start/end use dates.
    gl = sheets.read_values(SHEET, worksheet="Grow Log")
    gh = [h.strip() for h in gl[1]]
    uses = {}
    for r in gl[2:]:
        r = r + [""] * (len(gh) - len(r))
        b, d = r[gh.index("Seed Batch")].strip(), r[gh.index("Sow Date")].strip()
        if b and d:
            uses.setdefault(b, []).append(d)

    vals = sheets.read_values(SHEET, worksheet="Seed Batches")
    head = [h.strip() for h in vals[1]]
    col = {h: i for i, h in enumerate(head)}
    stmts, shown = [], []
    for row in vals[2:]:
        row = row + [""] * (len(head) - len(row))
        g = lambda h: row[col[h]].strip()
        ref = g("Seed Batch")
        if not ref:
            continue
        mode = MODE.get(g("Stock Tracking"), "waiting")
        used = num(g("Used (g)")) if mode == "tracking" else None
        bought = num(g("Bought (g)"))
        cols = dict(
            batch_ref=q(ref), crop_name=q(g("Crop")), variety=q(g("Variety")), supplier=q(g("Supplier")),
            purchased_on=q(g("Purchase Date")), bought_g=q(bought), cost=q(num(g("Cost (£)"))),
            tracking=q(mode), seed_g_per_tray=q(rates.get(g("Crop").lower())),
            used_before_g=q(used or 0), notes=q(g("Notes")),
        )
        names = ", ".join(cols)
        stmts.append(
            f"insert into seed_batches (user_id, crop_id, {names}) "
            f"select u.id, (select id from crops where lower(name) = lower({cols['crop_name']}) and (user_id is null or user_id = u.id) order by user_id nulls first limit 1), {', '.join(cols.values())} "
            f"from users u where lower(u.email) = lower({q(a.email)}) on conflict (user_id, batch_ref) do nothing;"
        )
        if mode != "ignored" and ref in uses:
            first, last = min(uses[ref]), max(uses[ref])
            finished = mode == "tracking" and bought is not None and used is not None and bought - used <= 0
            stmts.append(
                f"update seed_batches set start_used_on = {q(first)}"
                + (f", end_used_on = {q(last)}" if finished else "")
                + f" where batch_ref = {q(ref)} and start_used_on is null "
                f"and user_id = (select id from users where lower(email) = lower({q(a.email)}));"
            )
        shown.append((ref, g("Crop"), mode, bought, used or 0, rates.get(g("Crop").lower())))

    for s in shown:
        print("%-24s %-18s %-9s bought=%-8s used_before=%-7s rate=%s" % s)
    print(f"\n{len(shown)} batches", "— committing" if a.commit else "— dry run, nothing written (add --commit)")
    if a.commit:
        sql = "begin;\n" + "\n".join(stmts) + "\ncommit;\n"
        subprocess.run(["psql", a.db, "-v", "ON_ERROR_STOP=1", "-q"], input=sql, text=True, check=True)
        print("done")


if __name__ == "__main__":
    main()
