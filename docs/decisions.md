# Design decisions

Choices the brief leaves open, and the reason for each.

## Every status change has a user

`order_events.actor_id` is required. The brief has no automatic status change: the restaurant accepts and marks ready, the rider picks up and delivers, and a person cancels. Payment sets `paid_at`, and dispatch creates offers and sets `rider_id`. Neither changes `status`, so neither writes an event.

## Riders cannot decline

The brief defines accepting an offer, or letting it move on after 30 seconds. There is no decline endpoint, so there is no `DECLINED` status.

## Rider position and availability

| Fact | Where it lives |
|---|---|
| Position and time of last ping | Redis only |
| Online | Worked out: last ping under 60 seconds ago |
| Capacity, accepted orders, pending offers | Postgres |

A rider is available when online and `active_orders` plus pending offers is below `capacity`.

If Redis restarts:

- Positions return with the next pings, about 5 seconds later. Until then no new offers go out, and orders stay `READY` in Postgres.
- Old positions reloaded from disk are ignored once their last ping is over 60 seconds old.
- Orders, offers, payments and rider load are untouched, because they are in Postgres.
- Queued jobs reload from Redis's append-only file. If that is lost too, the worker puts its schedule back when it reconnects, and the dispatch sweep (Step 5) finds waiting orders and expired offers in Postgres.

## Payment and cancellation

| Case | Result |
|---|---|
| A paid order is cancelled | Status becomes `CANCELLED`. The payment row and `paid_at` stay |
| Payment arrives after cancellation | The event and payment are recorded and `paid_at` is set. Status stays `CANCELLED`. The webhook answers 200, so the provider stops retrying |

In both cases a cancelled order with a payment row means a refund is owed. The brief has no refund flow, so nothing is refunded automatically.
