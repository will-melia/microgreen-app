-- From outputs/web, run psql -X -d microgreen -v farm_email=... -v as_of=YYYY-MM-DD -f scripts/forecast_history_audit.sql
-- Counts depend on the requested date and the current customer classification.
\set ON_ERROR_STOP on
\pset pager off
begin isolation level repeatable read read only;
set local statement_timeout = '15s';
set local timezone = 'Europe/London';

-- Fail if the farm email does not resolve to exactly one account.
select id as farm_id from users where lower(email) = lower(:'farm_email') \gset
select set_config('role', 'microgreen_app', true), set_config('app.user_id', :'farm_id', true) \g /dev/null

-- Only customers eligible for prediction today. Shop stock drops and bills are separate records.
with bounds as (
  select :'as_of'::date as as_of, :'as_of'::date - 364 as start_on,
         date_trunc('week', :'as_of'::date)::date as current_week
), cohort as (
  select id, user_id, name, terms, order_pattern,
         case when terms = 'sale_and_return' then 'Sale or return'
              when customer_type = 'farm_shop' then 'Other shop'
              else order_pattern end as channel
  from customers
  where user_id = :'farm_id' and stage = 'customer' and active
    and (order_pattern in ('random', 'mixed') or customer_type = 'farm_shop' or terms = 'sale_and_return')
), history as (
  select c.id as customer_id, o.id, o.delivery_date, o.status, o.source, o.import_ref, o.date_verified,
         o.order_date, o.created_at::date as entered_on,
         o.delivery_date between b.current_week - 56 and b.current_week - 1 as recent,
         case when c.terms = 'sale_and_return' and (o.shop_stock or o.notes like 'Historic shop stock record%')
              then 'shop stock' when c.terms = 'sale_and_return' then 'shop accounting' else 'direct' end as kind,
         o.shop_left or o.notes like 'Historic shop stock record%' as stock_was_placed
  from cohort c
  join orders o on o.user_id = c.user_id and o.customer_id = c.id
  cross join bounds b
  where o.delivery_date between b.start_on and b.as_of and o.shop_bill_for is null and not o.is_estimate
    and (o.source = 'ad_hoc' or c.terms = 'sale_and_return')
), lines as (
  select h.*, l.unit, l.shop_sold, coalesce(l.qty_delivered, l.qty_ordered) as placed,
         case when l.product_id is not null then exists (
           select 1 from product_crops pc join crops crop on crop.id = pc.crop_id
           where pc.user_id = l.user_id and pc.product_id = l.product_id
           group by pc.product_id
           having bool_and(not crop.is_mix or exists (
             select 1 from mix_components mc where mc.user_id = l.user_id and mc.mix_crop_id = pc.crop_id))
         ) else exists (
           select 1 from pack_weights pw where pw.user_id = l.user_id and pw.crop_id = l.crop_id and pw.unit = l.unit
         ) and (not cr.is_mix or exists (
           select 1 from mix_components mc where mc.user_id = l.user_id and mc.mix_crop_id = l.crop_id))
         end as crop_convertible
  from history h
  join order_lines l on l.user_id = :'farm_id' and l.order_id = h.id
  left join crops cr on cr.id = l.crop_id
), direct_orders as (
  select customer_id, id, delivery_date, recent, import_ref, date_verified, order_date, entered_on,
         bool_or(unit <> 'receipt') as itemised,
         bool_and(crop_convertible) filter (where unit <> 'receipt') as convertible
  from lines
  where kind = 'direct' and status = 'delivered'
  group by customer_id, id, delivery_date, recent, import_ref, date_verified, order_date, entered_on
), direct as (
  select customer_id, count(*) as orders, count(*) filter (where not itemised) as receipt_only,
         count(*) filter (where itemised) as itemised,
         count(*) filter (where itemised and convertible) as convertible,
         count(*) filter (where itemised and recent) as recent_itemised,
         count(*) filter (where itemised and date_verified) as verified_itemised,
         count(*) filter (where itemised and order_date = delivery_date) as same_day_itemised,
         count(*) filter (where itemised and import_ref is null and entered_on <= delivery_date) as timely_itemised,
         count(*) filter (where itemised and import_ref is null and entered_on <= order_date
                     and order_date <= delivery_date - 7) as entered_seven_days_early,
         min(delivery_date) filter (where itemised) as first_itemised,
         max(delivery_date) filter (where itemised) as last_itemised
  from direct_orders group by customer_id
), shop as (
  select customer_id, count(distinct id) filter (where kind = 'shop stock') as drops,
         count(*) filter (where kind = 'shop stock') as stock_lines,
         count(*) filter (where kind = 'shop stock' and shop_sold between 0 and placed) as valid_counts,
         count(*) filter (where kind = 'shop stock' and shop_sold = 0) as zero_sales,
         count(*) filter (where kind = 'shop stock' and shop_sold = placed) as sold_out,
         count(*) filter (where kind = 'shop stock' and shop_sold is null) as uncounted,
         count(*) filter (where kind = 'shop stock' and shop_sold > placed) as inconsistent,
         count(*) filter (where kind = 'shop stock' and crop_convertible and shop_sold between 0 and placed) as convertible,
         count(*) filter (where kind = 'shop stock' and crop_convertible and shop_sold between 0 and placed and recent) as recent_convertible,
         count(distinct date_trunc('week', delivery_date)) filter (where kind = 'shop stock' and crop_convertible and shop_sold between 0 and placed and recent) as recent_convertible_weeks,
         min(delivery_date) filter (where kind = 'shop stock' and crop_convertible and shop_sold between 0 and placed) as first_convertible,
         max(delivery_date) filter (where kind = 'shop stock' and crop_convertible and shop_sold between 0 and placed) as last_convertible
  from lines
  where kind = 'shop stock' and stock_was_placed and status <> 'cancelled' and unit <> 'receipt'
  group by customer_id
)
select c.channel, c.name, c.order_pattern, d.orders, d.receipt_only, d.itemised,
       d.convertible as direct_crop_convertible, d.recent_itemised, d.verified_itemised,
       d.same_day_itemised, d.timely_itemised, d.entered_seven_days_early, d.first_itemised, d.last_itemised,
       s.drops, s.stock_lines, s.valid_counts, s.zero_sales, s.sold_out, s.uncounted, s.inconsistent,
       s.convertible as shop_crop_convertible, s.recent_convertible, s.recent_convertible_weeks,
       s.first_convertible, s.last_convertible
from cohort c
left join direct d on d.customer_id = c.id
left join shop s on s.customer_id = c.id
order by c.channel, c.name;

-- How much of the replay window has physical records, independent of the sales data?
select count(distinct p.id) as sowings,
       count(distinct date_trunc('week', p.sown_on)) as weeks_with_sowings,
       count(distinct h.id) as harvests,
       count(distinct h.id) filter (where h.yield_g is not null) as weighed_harvests,
       min(p.sown_on) as first_sowing, max(p.sown_on) as last_sowing
from plantings p
  left join harvests h on h.user_id = p.user_id and h.planting_id = p.id and h.harvested_on < date_trunc('week', :'as_of'::date)
where p.user_id = :'farm_id'
  and p.sown_on between date_trunc('week', :'as_of'::date)::date - 56 and date_trunc('week', :'as_of'::date)::date - 1;

rollback;
