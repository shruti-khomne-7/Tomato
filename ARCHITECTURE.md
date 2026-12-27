# Architecture

One Node.js app holds the HTTP API, the dispatch worker and the live tracking gateway, in separate modules. **Postgres is the source of truth. Redis is for speed.**

```mermaid
flowchart TD
  customer["Customer"]
  restaurant["Restaurant"]
  provider["Payment provider"]
  orders["Orders"]
  payments["Payments"]
  queue["Redis queue"]
  worker["Dispatch worker"]
  rider["Rider"]
  locations["Rider locations"]
  positions["Redis positions"]
  postgres["PostgreSQL"]
  tracking["Live tracking"]
  support["AI support"]
  screen["Customer screen"]

  customer -->|"places order"| orders
  restaurant -->|"food is READY"| orders
  provider -->|"signed event"| payments
  orders -->|"adds a job"| queue
  orders -->|"saves once"| postgres
  payments -->|"marks paid"| postgres
  queue -->|"next job"| worker
  worker -->|"30-second offer"| rider
  rider -->|"accepts, one wins"| postgres
  rider -->|"ping every 5 s"| locations
  locations -->|"newest only"| positions
  positions -->|"nearest riders"| worker
  positions -->|"pub/sub"| tracking
  postgres -->|"status"| tracking
  postgres -->|"facts"| support
  tracking -->|"rider and ETA"| screen
  support -->|"checked answer"| screen
```

| Module | Job |
|---|---|
| `orders` | State machine, idempotent creation |
| `payments` | Checks the signature, applies each event once |
| `locations` | Saves pings, finds the nearest online riders |
| `dispatch` | Queue worker, offers, timeouts, batching, surge |
| `tracking` | SSE streams and the ETA |
| `support` | AI answers from tool calls, delay reasons |
| `auth`, `eval` | Tokens and roles, test users |

## One order, step by step

1. **Placed.** The customer sends an `Idempotency-Key`. A unique index makes sure one key creates one order.
2. **Paid.** The webhook's HMAC is checked over the raw body. The event, the payment and `paid_at` are saved together.
3. **Ready.** The restaurant marks it READY and a job goes into the BullMQ queue. Nothing is dispatched inside the HTTP request.
4. **Offered.** The worker asks Redis for the nearest online riders, checks their free places in Postgres, and saves a 30-second offer.
5. **Accepted.** One transaction locks the order, the offer and the rider, then checks everything again.
6. **Followed.** Each ping goes to Redis, through pub/sub to the tracking stream, and to the customer with a new ETA.

## Data model

```mermaid
erDiagram
  users ||--o| restaurants : "is a"
  users ||--o| riders : "is a"
  users ||--o{ orders : places
  restaurants ||--o{ orders : cooks
  riders ||--o{ orders : delivers
  orders ||--o{ order_events : "every status change"
  orders ||--o{ offers : "asked for"
  riders ||--o{ offers : gets
  orders ||--o| payments : "paid by"
  webhook_events ||--o| payments : records
```

The database itself refuses what must never happen:

| Rule | Enforced by |
|---|---|
| One key, one order | Unique `(customer_id, idempotency_key)` |
| One live offer per order | Partial unique index on `offers` |
| Rider never over capacity | Check: `active_orders` between 0 and `capacity` |
| Only legal status changes | Check on `order_events` |
| Paid before accepted | Check on `orders` |
| Each payment event applied once | Primary key of `webhook_events` |
| Paid amount equals the total | Foreign key on `(order_id, amount)` |

Redis holds rider positions (GEO), the job queue and live updates (pub/sub).

## The three key questions

**How is double assignment prevented?** Accepting locks the order row first, so parallel accepts take turns. The first sets the rider, and the next sees the order is taken and gets a 409. The rider's row is locked too, so capacity is checked safely. The unique index and the capacity check stand behind the code. Queue jobs only say "look at this order", so a lost or repeated job does no harm.

**What happens when a rider accepts after the timeout?** They get a 409 with `OFFER_EXPIRED`, and nothing changes. The database clock decides, inside the transaction and after the last lock, so it is right even if the timer job runs late. The order goes to the next rider.

**How do location writes scale?** A ping overwrites one entry per rider in Redis and never touches Postgres, so memory depends on riders, not on pings. One process handled about 6,000 pings per second, where 100 riders send 20. More app instances raise that further, and riders can then be split by city.

## Trade-offs

| Choice | Why | Instead of |
|---|---|---|
| Row locks in Postgres | Correct even if Redis restarts, and easy to reason about | A lock in Redis |
| One deployable app | Simple to run. Modules share only the databases, so the worker can be split out later | Microservices |
| SSE | Updates go one way, browsers reconnect by themselves, plain HTTP | WebSockets |
| Pings only in Redis | High-frequency writes stay away from orders. The next ping restores a position within seconds | A database row per ping |
| Plain SQL | Locks and constraints are visible in the code | An ORM |
| Rules for delay reasons, AI only for wording | The same facts always give the same reason | Letting the AI decide |
| ETA from distance, speed and stage | Fast, predictable and explainable | A paid routing service |

The reasoning behind smaller decisions is in [docs/decisions.md](docs/decisions.md).
