-- Give the "either / or" rules fixed names. Postgres numbers unnamed rules in creation order (recipe_lines_check, _check1 ...), so the
-- same name meant different rules in different databases, and the API could not say which rule was broken (auth/middleware.js RULES).
-- Idempotent: finds each rule by what it checks, renames it once, and drops an exact duplicate.
do $$
declare
  r record;
  c record;
begin
  for r in select * from (values
    ('recipe_lines',     'recipe_lines_dates_check',       '%valid_to >= valid_from%'),
    ('recipe_lines',     'recipe_lines_not_both',          '%NOT (from_planting_guide AND%'),
    ('recipe_lines',     'recipe_lines_needs_amount',      '%(from_planting_guide OR (qty_per_tray IS NOT NULL))%'),
    ('equipment_assets', 'equipment_resale_below_price',   '%resale_each <= price_each%'),
    ('equipment_assets', 'equipment_needs_years',          '%life_years IS NOT NULL%'),
    ('equipment_assets', 'equipment_needs_uses',           '%life_uses IS NOT NULL%'),
    ('overheads',        'overheads_dates_check',          '%valid_to >= valid_from%'),
    ('overheads',        'overheads_needs_amount',         '%frequency IS NOT NULL%'),
    ('overheads',        'overheads_needs_estimate',       '%watts IS NOT NULL%')
  ) as v(tbl, want, def) loop
    for c in select conname from pg_constraint
              where conrelid = r.tbl::regclass and contype = 'c' and conname <> r.want and pg_get_constraintdef(oid) like r.def loop
      if exists (select 1 from pg_constraint where conrelid = r.tbl::regclass and conname = r.want) then
        execute format('alter table %I drop constraint %I', r.tbl, c.conname);
      else
        execute format('alter table %I rename constraint %I to %I', r.tbl, c.conname, r.want);
      end if;
    end loop;
  end loop;
end $$;
