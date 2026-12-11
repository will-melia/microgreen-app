-- Looks at one account and changes nothing: the whole thing is one read-only transaction.
--
--   psql postgresql://localhost:5432/microgreen -v email=you@farm.co.uk -v from=2026-12-10 -f scripts/check_farm.sql
--
-- Uses only columns the app has had for a while, so it runs the same before and after the delivery-facts migration.
\set QUIET on
\pset pager off
begin transaction read only;
select id as who from users where lower(email) = lower(:'email') \gset

\echo '== Open trays by normal ready date (sow date + the crop''s grow days)'
select (p.sown_on + g.days_to_harvest::int) as ready_on, to_char(p.sown_on + g.days_to_harvest::int, 'Dy') as day, c.name as crop,
       sum(p.trays - coalesce(h.t, 0) - coalesce(x.t, 0)) as trays
  from plantings p
  join crops c on c.id = p.crop_id
  join planting_guide g on g.crop_id = p.crop_id and g.user_id = p.user_id and g.days_to_harvest is not null
  left join (select planting_id, sum(trays) as t from harvests group by 1) h on h.planting_id = p.id
  left join (select planting_id, sum(trays) as t from discards group by 1) x on x.planting_id = p.id
 where p.user_id = :'who' and p.trays - coalesce(h.t, 0) - coalesce(x.t, 0) > 0
 group by 1, 2, 3 order by 1, 3;

\echo '== Drops on the day, and whether any items are written down'
select c.name as customer, o.status, count(l.id) filter (where l.unit <> 'receipt') as item_lines,
       case when o.notes like '%accounting entry date%' then 'date is the accounting date' end as note
  from orders o
  join customers c on c.id = o.customer_id
  left join order_lines l on l.order_id = o.id
 where o.user_id = :'who' and o.delivery_date = :'from' and o.status <> 'cancelled'
 group by o.id, c.name order by c.name;

\echo '== Orders for the next five weeks'
select o.delivery_date, to_char(o.delivery_date, 'Dy') as day, string_agg(c.name, ', ' order by c.name) as customers, count(*) as orders
  from orders o join customers c on c.id = o.customer_id
 where o.user_id = :'who' and o.status <> 'cancelled' and o.delivery_date > :'from' and o.delivery_date <= :'from'::date + 35
 group by 1 order by 1;

\echo '== Products on sale with no default price: who has a price of their own, and coming orders with none'
select p.name,
       (select count(distinct pp.customer_id) from product_prices pp where pp.product_id = p.id and pp.customer_id is not null and (pp.valid_to is null or pp.valid_to >= :'from')) as customer_prices,
       (select count(*) from order_lines l join orders o on o.id = l.order_id where l.product_id = p.id and o.status = 'draft' and o.delivery_date >= :'from' and l.unit_price = 0) as coming_lines_with_no_price
  from products p
 where p.user_id = :'who' and p.active and not p.one_off
   and not exists (select 1 from product_prices pp where pp.product_id = p.id and pp.customer_id is null and (pp.valid_to is null or pp.valid_to >= :'from'))
 order by 1;

\echo '== Trays recorded as lost for a reason of "other" (check them against the tray sheet)'
select d.discarded_on, c.name as crop, d.trays, p.sown_on, split_part(p.notes, ' |', 1) as sowing, d.notes
  from discards d join plantings p on p.id = d.planting_id join crops c on c.id = p.crop_id
 where d.user_id = :'who' and d.reason = 'other' order by d.discarded_on, p.sown_on, c.name;

rollback;
