# 🍅 Tomato Live

**Order dispatch and live rider tracking for a city that orders food 50,000 times a day.**

[![CI](https://github.com/shruti-khomne-7/Tomato/actions/workflows/ci.yml/badge.svg)](https://github.com/shruti-khomne-7/Tomato/actions/workflows/ci.yml)

[**Live app**](https://tomato-production-ad893690.up.railway.app) | [**API docs**](https://tomato-production-ad893690.up.railway.app/docs) | [**Guided demos**](https://tomato-production-ad893690.up.railway.app/demos) | [**Proof page**](https://tomato-production-ad893690.up.railway.app/proof) | [**Health**](https://tomato-production-ad893690.up.railway.app/health)

![The Tomato home page: a 3D town with a rider on the way to a customer](docs/images/home.jpg)

When food is ready, the nearest free rider is offered the order within milliseconds. No order goes to two riders, no rider gets more than they can carry, and the customer watches the rider come closer with a live ETA.

| Contest load: 100 moving riders, 300 orders in 2 minutes | Result |
|---|---|
| Orders delivered | **300 of 300** |
| Double assignments | **0** |
| Riders over capacity | **0** |
| Orders left stuck | **0** |
| Food ready to rider offered, median | **8 ms** |
| Automated tests | **512 passing** |

**Contents:** [Problem](#the-problem) | [Requirements](#every-requirement-and-where-to-see-it) | [Architecture](#architecture) | [Three hard questions](#the-three-hard-questions) | [API contract](#api-contract) | [How each part works](#how-each-part-works) | [Bonus](#bonus-features) | [Load results](#load-results) | [Run it](#run-it) | [Test it](#test-it) | [Code](#code-map)

## The problem

Tomato delivers 50,000 orders a day in one city. The backend has to solve five things at the same time:

1. **Speed.** The moment food is ready, the nearest free rider must be assigned within seconds.
2. **Correctness under load.** Hundreds of orders become ready together. No order may go to two riders, and no rider may take more than they can carry.
3. **Riders who do not answer.** An offer lasts 30 seconds, then moves to the next rider.
4. **Live tracking.** Customers see the rider move and an ETA that updates, from phones that report every 5 seconds.
5. **Trust.** Only signed payments count, repeated requests do no harm, and support never invents a status.

The brief asks for an order API, a dispatch worker driven by a queue and never inside the HTTP request, rider location ingestion, and a realtime gateway. The full text is in [docs/BRIEF.md](docs/BRIEF.md).

## Every requirement, and where to see it

### Mandatory

| | The brief asks for | How it is built | Proof |
|---|---|---|---|
| **M1** | Customer, restaurant, rider and admin roles with JWT, input validation, one error format | JWT and role guards on every private route, Zod schemas that also generate the docs, one error shape | [auth tests](tests/auth.test.ts), [error tests](tests/errors.test.ts) |
| **M2** | Only legal order transitions, cancellation rules, idempotent creation | State machine in code and again as a database constraint, `Idempotency-Key` unique per customer | [order tests](tests/orders.test.ts), [schema tests](tests/schema.test.ts) |
| **M3** | Efficient storage of frequent pings, offline after 60 silent seconds | Redis GEO with one entry per rider, silent riders removed inside the search itself | [location tests](tests/locations.test.ts) |
| **M4** | Offer to the nearest rider in a radius, 30 seconds, safe in parallel | BullMQ worker, row locks in Postgres, a unique index and a capacity check | [race tests](tests/dispatch-races.test.ts), [dispatch tests](tests/dispatch.test.ts) |
| **M5** | Rider location, status and a changing ETA in real time | Server-Sent Events fed by Redis pub/sub | [tracking tests](tests/tracking.test.ts), [ETA tests](tests/eta.test.ts) |
| **M6** | Signed webhook, processed once, order accepted only after payment | HMAC over the raw bytes, event ID as primary key, unpaid orders cannot be accepted | [payment tests](tests/payments.test.ts) |
| **M7** | Support answers from real data through tool calls, delay reasons for ops | Tools read the database, every AI answer is checked against the facts before it is sent | [support tests](tests/support-ask.test.ts), [delay tests](tests/delay.test.ts) |

### Good to have

| | The brief asks for | Where |
|---|---|---|
| **G1** | Integration tests for dispatch races | [dispatch-races.test.ts](tests/dispatch-races.test.ts) and [dispatch-races-surge.test.ts](tests/dispatch-races-surge.test.ts), on a real Postgres and Redis |
| **G2** | Simulator with 200 orders and 100 moving riders | [scripts/simulate.ts](scripts/simulate.ts), also with a 300-order contest mode |

### Bonus

| The brief asks for | What it does here | Proof |
|---|---|---|
| Batching two orders on one route | A rider already collecting at a restaurant gets a second order going the same way | [batching tests](tests/batching.test.ts), [guided demo](https://tomato-production-ad893690.up.railway.app/demos) |
| Surge-aware assignment | When orders outnumber riders, the oldest go first and the search widens to 8 km | [surge tests](tests/surge.test.ts), [guided demo](https://tomato-production-ad893690.up.railway.app/demos) |
| Rate limiting | Limits per user, email and address, with `Retry-After` | [rate limit tests](tests/rate-limit.test.ts), [proof page](https://tomato-production-ad893690.up.railway.app/proof) |

### The evaluation checklist

| Area | What to look at |
|---|---|
| API design and auth | [`/docs`](https://tomato-production-ad893690.up.railway.app/docs), [API contract](#api-contract) |
| State machine and idempotency | [Orders](#orders-m2). Send the same order twice on the [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| Location store | [Rider locations](#rider-locations-m3). About 6,000 pings per second on one CPU |
| Dispatch under concurrency | [Three hard questions](#the-three-hard-questions), [Load results](#load-results) |
| Realtime tracking and ETA | [Live tracking](#live-tracking-m5). Ping to viewer in 1 ms, median |
| Payment webhook | [Payments](#payments-m6). Forge and replay one on the [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| AI support | [Support](#ai-support-m7). Try to trick it in the app |
| Engineering | [Tests](#test-it), [CI](.github/workflows/ci.yml), [Docker](Dockerfile), [design decisions](docs/decisions.md) |
| Bonus | [Bonus features](#bonus-features), all three |

## Architecture

The animation follows one order in nine numbered steps, from the first tap to the door.

![Architecture of Tomato Live: people on the left, one Node.js app with its modules in the middle, PostgreSQL and Redis on the right. Nine numbered steps follow one order](docs/architecture.svg)

| Step | What happens | Code |
|---|---|---|
| 1 | The customer orders. Token, input and `Idempotency-Key` are checked, and the order is stored once | [orders](src/modules/orders) |
| 2 | The payment provider sends a signed event. The order is marked paid | [payments](src/modules/payments) |
| 3 | The restaurant accepts, then marks `READY`. A job goes into the queue and the request returns at once | [orders](src/modules/orders), [dispatch-queue.ts](src/modules/dispatch/dispatch-queue.ts) |
| 4 | The worker takes the job and asks Redis for the nearest online riders | [worker](src/worker), [locations](src/modules/locations) |
| 5 | It locks the order and a rider with room, and makes one 30-second offer. A timer job moves it on | [dispatch](src/modules/dispatch) |
| 6 | The rider accepts. One transaction decides, so only one rider can win | [offers.service.ts](src/modules/dispatch/offers.service.ts) |
| 7 | The rider's phone pings every 5 seconds. Only Redis is written | [location-store.ts](src/modules/locations/location-store.ts) |
| 8 | Pub/sub wakes the customer's stream, which sends the position, status and a new ETA | [tracking](src/modules/tracking) |
| 9 | Support reads the facts with tools. AI words them, and the answer is checked | [support](src/modules/support) |

**Two stores, two jobs.**

- **PostgreSQL is the truth:** orders, offers, payments, rider load and every status change. The rules that must never break are constraints there, so no code path can get around them.
- **Redis is the speed:** rider positions, the job queue and messages to the live streams. If Redis restarts empty, no order, offer or payment is lost. Positions return with the next pings, and a sweep every 3 seconds finds waiting orders in Postgres.

**One deployable, clear modules.** The API and the worker share only the database and Redis, so they can also be deployed apart.

**Stack:** Node.js 22, TypeScript (strict), Fastify, Zod, PostgreSQL 18, Redis 8.2, BullMQ, Vitest, React, Docker, Railway.

## The three hard questions

### How is double assignment prevented?

In Postgres, in three layers:

1. **Locks.** Offering and accepting are transactions that always lock in the same order: order, offer, rider. Two workers looking at one order take turns, and the second sees what the first did. The fixed order also rules out deadlocks.
2. **Constraints.** A partial unique index allows one open or accepted offer per order. A check constraint keeps a rider's load within capacity. Even buggy code could not store a violation.
3. **A second look.** Accepting checks again, with the locks held, that the order has no rider and the rider has room. Open offers count as load, so parallel orders cannot overfill a rider.

The queue is only a nudge to look at an order. Postgres decides, so lost, late or repeated jobs do no harm.

### What happens when a rider accepts after the timeout?

They get a 409 with the code `OFFER_EXPIRED`, and nothing changes. The offer's `expires_at` is compared with the database clock inside the transaction, after the last lock is held. So it does not matter whether the timer job has run yet, or how long the accept waited for a lock.

### How do location writes scale?

A ping never touches Postgres. It replaces one entry per rider in a Redis GEO index, so memory depends on the number of riders, not of pings.

One app process handled about **6,000 pings per second**, where the brief's 100 riders send 20. Redis was then about 13% busy, and pings share no state inside the app, so more app instances raise the limit. After that, riders can be split by city, because no search crosses one.

## API contract

Everything is documented and can be tried at [`/docs`](https://tomato-production-ad893690.up.railway.app/docs). Send a token as `Authorization: Bearer <token>`.

| Endpoint | Who | What it does |
|---|---|---|
| `POST /api/orders` | Customer | Places an order. Needs an `Idempotency-Key` header |
| `GET /api/orders/:id` | People on the order, admin | `id`, `status`, `total`, rider position and ETA |
| `POST /api/orders/:id/status` | By role | Moves the order to its next status |
| `GET /api/orders/:id/track` | People on the order, admin | Live stream (SSE) |
| `POST /api/riders/:id/location` | That rider | `{"lat", "lng"}`, every 5 seconds |
| `GET /api/riders/:id/offers` | That rider | `{"offers": [{"offer_id", "order_id"}]}` |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider | Takes the order |
| `POST /api/payments/webhook` | Payment provider | Signed `payment.succeeded` event |
| `POST /api/support/ask` | Customer | Answers from real order data |
| `POST /api/eval/actors` | Tests | Creates riders, restaurants and customers with tokens. On with `EVAL_HOOKS_ENABLED=true` |

<details>
<summary><b>More endpoints</b></summary>

| Endpoint | What it does |
|---|---|
| `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me` | Accounts. Tokens last 24 hours. Nobody can register as an admin |
| `GET /api/riders/:id` | Online or offline, last seen and position |
| `GET /api/admin/late-orders` | Late orders with a count for each reason |
| `GET /api/admin/surge` | Where a surge is going on |
| `GET /health` | Postgres, Redis and worker |
| `/api/demo/...` | Private sample users for the web app |

</details>

**Test hook**

```json
POST /api/eval/actors
{ "riders": 2, "restaurants": 1, "customers": 1, "near": { "lat": 12.97, "lng": 77.59 }, "rider_capacity": 2 }
```

**Place an order**

```json
POST /api/orders
Idempotency-Key: any-unique-text

{
  "restaurant_id": "7817a3d6-2dd8-4030-982e-6277e805d7fc",
  "items": [{ "name": "Masala dosa", "quantity": 2, "price": 89.5 }],
  "delivery": { "lat": 18.53, "lng": 73.85 }
}
```

Prices are in rupees and the server works out `total`. `quantity` defaults to 1, and `delivery` to the restaurant's location. Common other spellings such as `qty`, `restaurantId`, `unitPrice` and `dropoff` work too. Two spellings that disagree are a 400.

**Every error has the same shape,** and every response has an `X-Request-Id` header that matches the logs:

```json
{ "error": { "code": "OFFER_EXPIRED", "message": "The time to accept this offer has passed", "details": [] } }
```

## How each part works

### Orders (M2)

```mermaid
stateDiagram-v2
    direction LR
    [*] --> PLACED: customer orders
    PLACED --> ACCEPTED: restaurant, once paid
    ACCEPTED --> READY: restaurant
    READY --> PICKED_UP: assigned rider
    PICKED_UP --> DELIVERED: assigned rider
    PLACED --> CANCELLED: customer, restaurant, admin
    ACCEPTED --> CANCELLED: restaurant, admin
    READY --> CANCELLED: restaurant, admin
    DELIVERED --> [*]
    CANCELLED --> [*]
```

- Any other step is a 409. A role that may never take a step gets a 403.
- Every change is written to `order_events` in the same transaction, and the database checks the step again.
- The same request with the same key returns the original order with 200 instead of 201. A different request with that key is a 409.

### Payments (M6)

The signature covers the exact bytes of the body and is valid for 5 minutes.

| Event | Answer |
|---|---|
| Good | 200, and the order is marked paid |
| Repeated event ID | 200, and nothing changes |
| Forged signature or old timestamp | 401 |
| Wrong amount | 409, and nothing is recorded |
| For a cancelled order | 200. The payment is recorded and the order stays cancelled |

The restaurant can accept only a paid order. A database constraint enforces it too.

### Rider locations (M3)

- One ping is four Redis writes in one round trip: position, last-seen time, last known record, and a message for live tracking.
- One Lua script removes silent riders and then searches, so the nearest results are always riders who are online.
- A rider is offline after 60 seconds without a ping, and online again with the next one.

### Dispatch (M4)

- `READY` puts a job in the queue. The HTTP request never waits for dispatch.
- The nearest online rider within 5 km who has room gets a 30-second offer. Then the next rider is asked, and after everyone has had a turn it starts again.
- With nobody free, the order waits, and is offered as soon as a delivery frees a place or a rider comes online.
- A late accept, a taken order or a full rider is a 409. Repeating a successful accept is a 200.

### Live tracking (M5)

![A customer follows the rider on the map, with the ETA, the order's steps and support](docs/images/tracking.jpg)

```sh
curl -N -H "Authorization: Bearer $TOKEN" https://tomato-production-ad893690.up.railway.app/api/orders/$ORDER/track
```

```json
{
  "type": "location",
  "order_id": "0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11",
  "status": "PICKED_UP",
  "rider_id": "ee6870dc-b44a-41b7-8ce7-8c56ca8570c2",
  "rider_location": { "lat": 18.5204, "lng": 73.8567, "online": true, "last_seen_at": "2026-12-26T09:00:00.000Z" },
  "eta_seconds": 415,
  "eta_minutes": 7,
  "eta_at": "2026-12-26T09:06:55.000Z"
}
```

- `type` is `snapshot` (first), `status`, `rider_assigned`, `location` or `heartbeat` (every 15 seconds). Every message is complete, so a viewer who reconnects is up to date at once.
- The stream closes after `DELIVERED` or `CANCELLED`.
- Browsers cannot send headers with `EventSource`, so this route also takes `?token=`. The server never logs it.
- **The ETA** estimates the road distance at city speed, a stop at each door, what is left of the cooking, and the rider's other order if they carry two.

### AI support (M7)

```json
POST /api/support/ask
{ "question": "Why is it late?", "order_id": "0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11" }
```

```json
{
  "answer": "Your order is on the way. It should arrive in about 7 minutes. That is 12 minutes later than promised, because the kitchen needed longer than usual.",
  "order_id": "0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11",
  "status": "PICKED_UP",
  "eta_minutes": 7,
  "eta_at": "2026-12-26T09:06:55.000Z",
  "delay_reason": "KITCHEN_SLOW",
  "late_minutes": 12,
  "source": "ai"
}
```

A status is never invented, for three reasons:

1. **Facts come from the database.** Every field except `answer` is read directly, whatever the AI says.
2. **The AI must use tools.** `get_order_status`, `get_order_eta` and `get_delay_reason` are its only sources, and each call checks that the order belongs to the caller.
3. **Every answer is checked.** It must state the real status, and may not name a number, a cause or a promise that is not in the facts. Otherwise a sentence built from the same facts is sent, with `"source": "template"`. That also answers when no `GEMINI_API_KEY` is set.

Gemini receives the question, the order ID and these facts, never names, addresses or items. On its free tier, Google may use that text to improve its products.

**Delay reasons for ops,** from `GET /api/admin/late-orders`:

| Reason | Meaning |
|---|---|
| `PAYMENT_PENDING` | Not paid yet |
| `RESTAURANT_SLOW_TO_ACCEPT` | Paid, but accepted late or not at all |
| `KITCHEN_SLOW` | Cooking took too long |
| `NO_RIDER_FOUND` | Ready, but no rider took it in time |
| `RIDER_OFFLINE` | The rider has it, and has gone silent |
| `RIDER_SLOW` | The delivery takes longer than normal for its distance |

## Bonus features

### Batching

A rider already collecting at a restaurant gets the next order from there when the drop-offs are within 1.5 km of each other and the detour is under 1 km. A nearer idle rider always goes first.

### Surge-aware assignment

![Six orders wait and nobody is near, so the search circle grows to 7 km](docs/images/surge.jpg)

A surge starts at a restaurant when at least 5 ready orders wait and outnumber the free places nearby. The oldest order then goes first, and the search widens from 5 km to 6, 7 and 8 km. In a test with riders spread far apart, the median wait for a rider fell from **58 to 14 seconds**.

Both only change who is asked. The locks, the 30 seconds and the capacity stay the same. `BATCHING_ENABLED` and `SURGE_ENABLED` turn them off.

### Rate limiting

| What | Limit per minute |
|---|---|
| All requests of one signed-in user | 600 |
| Support questions of one user | 30 |
| Login attempts for one email | 10 |
| Logins and registrations from one address | 60 |

Above a limit the answer is 429 with `Retry-After`. The payment webhook and the eval hook are never limited, so no payment is lost and no test is slowed.

## Load results

The app ran on 1 CPU and 512 MB, with a customer watching every order live.

| Run | Delivered | Double assignments, over capacity, stuck | Peak app memory |
|---|---|---|---|
| **Contest:** 300 orders in 2 minutes, 100 riders | 300 of 300 | 0, 0, 0 | 142 MB |
| **Failure:** 200 orders, 10% of offers ignored, app and Redis killed midway | 200 of 200 | 0, 0, 0 | 157 MB |
| **Burst:** 300 orders in 5 seconds, for 200 places | 300 of 300 | 0, 0, 0 | 166 MB |

- In the contest run, food ready to rider offered took 8 ms (median) and 18 ms (99th percentile). The API answered in 2 ms and 17 ms.
- With 300 live streams and 100 moving riders, every update arrived: 1 ms (median) and 5 ms (99th percentile) from ping to viewer.
- The contest run against the live server on 27 December 2026 also delivered 300 of 300, with no double assignment.
- [scripts/audit-dispatch.sql](scripts/audit-dispatch.sql) checks the stored result independently, with seven queries that must all find 0.

Repeat it against the live server, after `npm ci`:

```sh
npx tsx scripts/simulate.ts --contest --url https://tomato-production-ad893690.up.railway.app --secret whsec_aiopen_r2_test
```

## Try it in the browser

One click logs you in as a customer, a restaurant, one of three riders, or operations. Each visitor gets a private town, and every page uses the public API.

![Operations sees the whole town from above, with every rider and every waiting order](docs/images/operations.jpg)

| Page | What to see |
|---|---|
| [`/`](https://tomato-production-ad893690.up.railway.app) | Order from three kitchens and follow the rider |
| [`/demos`](https://tomato-production-ad893690.up.railway.app/demos) | Four guided demos: nearest rider, batching, support, surge |
| [`/proof`](https://tomato-production-ad893690.up.railway.app/proof) | Eight proofs with the real requests and answers, and a small rush |
| [`/system`](https://tomato-production-ad893690.up.railway.app/system) | Health of the parts |

## Run it

```sh
docker compose up --build -d --wait
```

Then open http://localhost:3000. For the sample logins and the test hook, put `EVAL_HOOKS_ENABLED=true` in `.env` first. Stop with `docker compose down`.

<details>
<summary><b>Develop without rebuilding the image</b></summary>

Needs Node.js 22 and Docker. Copy `.env.example` to `.env` first.

```sh
npm ci
npm run services   # Postgres and Redis, opened to this machine
npm run dev        # API and worker on port 3000
npm run dev:web    # frontend on port 5173, in a second terminal
```

If a port is taken, set `POSTGRES_PORT` or `REDIS_PORT` in `.env`, and use the same port in `DATABASE_URL` or `REDIS_URL`.

</details>

**Settings** are environment variables, described in [.env.example](.env.example). The server checks them at startup and lists every problem at once.

| Variable | Meaning |
|---|---|
| `DATABASE_URL`, `REDIS_URL` | Where Postgres and Redis are |
| `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET` | Sign tokens, verify payments |
| `EVAL_HOOKS_ENABLED` | Turns on `POST /api/eval/actors` and the sample logins |
| `DISPATCH_RADIUS_KM`, `OFFER_SECONDS` | 5 km and 30 seconds |
| `BATCHING_ENABLED`, `SURGE_ENABLED` | Both on |
| `GEMINI_API_KEY` | Lets AI word the support answers |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Create the admin at startup |

**Deployed on Railway** from the [Dockerfile](Dockerfile), with Postgres and Redis beside it. Migrations run at startup.

## Test it

```sh
npm run services
npm run check      # lint, types, tests and build
```

The tests use a real Postgres and Redis. They recreate the database `tomato_test` and empty Redis database 15. GitHub Actions runs the same checks on every push, then builds and starts the Docker image.

Some of the races they cover:

- 50 riders accept one order at the same moment, and exactly one wins
- 30 orders are dispatched at once to a rider with room for 2, who gets 2
- An accept runs out of time while it waits for a lock, and is refused
- The same payment event arrives 20 times at once, and counts once
- An order is accepted and cancelled at the same moment, and ends in one valid state

Check the live server from Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-live.ps1 -WaitForTimeout -WaitForOffline
```

[scripts/show-features.ps1](scripts/show-features.ps1) walks through the main features with an explanation of each.

The simulator plays a whole evening through the public API: riders move, ping and accept, and customers order, pay and watch.

```sh
npx tsx scripts/simulate.ts             # 200 orders, 100 moving riders
npx tsx scripts/simulate.ts --contest   # 300 orders in 2 minutes
```

## Code map

```
migrations/              SQL files, applied in order at startup
src/
  main.ts, server.ts     start each part in order, close them in reverse
  app.ts                 routes, docs, errors, static files
  shared/                config, database, Redis, errors, rate limits
  worker/                queue worker: dispatch, sweep, heartbeat
  modules/
    auth/                accounts, tokens, role guards
    orders/              creation and the state machine
    payments/            signed webhook
    locations/           Redis GEO store
    dispatch/            offers, queue, batching, surge
    tracking/            SSE stream and ETA
    support/             AI support and delay reasons
    eval/                test hook
    demo/                sample users for the web app
web/                     React app
tests/                   integration and unit tests
scripts/                 simulator, database audit, live checks
docs/                    brief, design decisions, architecture
```

The reason behind each choice is in [docs/decisions.md](docs/decisions.md).
