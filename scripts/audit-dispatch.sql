-- Checks dispatch from what is stored, not from what a test counted. Every number must be 0.
-- Run it on any database:  psql "$DATABASE_URL" -f scripts/audit-dispatch.sql
WITH spans AS (
  -- How long each offer held one of its rider's places: until it was closed or ran out, or,
  -- once accepted, until the order was delivered or cancelled.
  SELECT f.rider_id, f.order_id, f.created_at AS started,
         CASE WHEN f.status = 'ACCEPTED'
              THEN (SELECT e.created_at FROM order_events e
                    WHERE e.order_id = f.order_id AND e.to_status IN ('DELIVERED', 'CANCELLED'))
              ELSE least(f.resolved_at, f.expires_at) END AS ended
  FROM offers f
),
changes AS (
  SELECT rider_id, order_id, started AS at, 1 AS change FROM spans
  UNION ALL
  SELECT rider_id, order_id, ended, -1 FROM spans WHERE ended IS NOT NULL
),
rider_load AS (
  SELECT rider_id, sum(change) OVER (PARTITION BY rider_id ORDER BY at, change) AS load FROM changes
),
order_offers AS (
  SELECT order_id, sum(change) OVER (PARTITION BY order_id ORDER BY at, change) AS open FROM changes
)
SELECT 'orders accepted by more than one rider' AS problem,
       (SELECT count(*) FROM (SELECT order_id FROM offers WHERE status = 'ACCEPTED'
                              GROUP BY order_id HAVING count(*) > 1) x)::int AS found
UNION ALL
SELECT 'orders whose rider is not the one who accepted',
       (SELECT count(*) FROM orders o
        LEFT JOIN offers f ON f.order_id = o.id AND f.status = 'ACCEPTED'
        WHERE o.rider_id IS DISTINCT FROM f.rider_id)::int
UNION ALL
SELECT 'orders picked up or delivered by someone else',
       (SELECT count(*) FROM order_events e JOIN orders o ON o.id = e.order_id
        WHERE e.to_status IN ('PICKED_UP', 'DELIVERED') AND e.actor_id <> o.rider_id)::int
UNION ALL
SELECT 'orders ever offered to two riders at once',
       (SELECT count(DISTINCT order_id) FROM order_offers WHERE open > 1)::int
UNION ALL
SELECT 'riders ever over capacity, counting accepted and pending',
       (SELECT count(DISTINCT l.rider_id) FROM rider_load l JOIN riders r ON r.id = l.rider_id
        WHERE l.load > r.capacity)::int
UNION ALL
SELECT 'riders whose stored load is wrong',
       (SELECT count(*) FROM riders r WHERE r.active_orders <>
         (SELECT count(*) FROM orders o WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP')))::int
UNION ALL
SELECT 'open offers on orders that are not waiting',
       (SELECT count(*) FROM offers f JOIN orders o ON o.id = f.order_id
        WHERE f.status = 'PENDING' AND (o.status <> 'READY' OR o.rider_id IS NOT NULL))::int;
