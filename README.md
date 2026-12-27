# Tomato Live

[![CI](https://github.com/shruti-khomne-7/Tomato/actions/workflows/ci.yml/badge.svg)](https://github.com/shruti-khomne-7/Tomato/actions/workflows/ci.yml)

Order dispatch and live rider tracking for a food delivery service. **Live:** https://tomato-production-ad893690.up.railway.app ([API docs](https://tomato-production-ad893690.up.railway.app/docs), [health](https://tomato-production-ad893690.up.railway.app/health))

When food is ready, the nearest free rider is offered the order within milliseconds. No order goes to two riders, no rider gets more than they can carry, and the customer watches the rider come closer with a live ETA.

The brief is in [docs/BRIEF.md](docs/BRIEF.md) and the reasons behind the design are in [docs/decisions.md](docs/decisions.md).

| Try it | How |
|---|---|
| Order food and follow the rider, without an account | Open the site and log in as a sample user. See [Showcase](#showcase) |
| Contest load against the live server | `npx tsx scripts/simulate.ts --contest --url https://tomato-production-ad893690.up.railway.app --secret whsec_aiopen_r2_test`, after `npm ci` |
| Everything on your machine | [Run it](#run-it) |
| Tests | [Check](#check) |

## What is built

| Part of the brief | Status | See it |
|---|---|---|
| **M1** Roles, validation, one error format | Live | [Accounts](#accounts-and-roles), [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| **M2** Order states, no duplicate orders | Live | [Orders](#orders), [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| **M3** Rider locations, offline after 60 seconds | Live | [Rider locations](#rider-locations), [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| **M4** Nearest rider, 30-second offers, no double assignment | Live | [Dispatch](#dispatch), [guided demos](https://tomato-production-ad893690.up.railway.app/demos) |
| **M5** Live tracking with an ETA | Live | [Live tracking](#live-tracking), [customer login](https://tomato-production-ad893690.up.railway.app) |
| **M6** Signed payments, forged and replayed ones have no effect | Live | [Payments](#payments), [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| **M7** AI support from real data, delay reasons | Live | [Support](#support), [guided demos](https://tomato-production-ad893690.up.railway.app/demos) |
| **G1** Tests for dispatch races | Done | [dispatch-races.test.ts](tests/dispatch-races.test.ts) |
| **G2** Simulator, 200 orders and 100 moving riders | Done | [Simulator](#simulator) |
| **Bonus** Batching two orders on one route | Live | [Dispatch](#dispatch), [guided demos](https://tomato-production-ad893690.up.railway.app/demos) |
| **Bonus** Rate limiting | Live | [Rate limits](#rate-limits), [proof page](https://tomato-production-ad893690.up.railway.app/proof) |
| **Bonus** Surge-aware assignment | Not built | Next on the list |

On 27 December 2026 the contest run against the live server delivered 300 of 300 orders, with no double assignment and no rider over capacity.

## Architecture

Postgres is the source of truth for orders, offers, payments and rider load. Redis is for speed: positions, the job queue and messages between the parts. Losing Redis loses no order.

The API and the worker are separate modules that share only the database and Redis, so they could be deployed apart without changing their code.

## The three hard questions

**How is double assignment prevented?** In Postgres, in three layers:

1. Offering and accepting are transactions that lock the order, then the offer, then the rider. Two workers looking at one order take turns, and the second sees what the first did.
2. A partial unique index allows only one open or accepted offer per order, and a check constraint keeps a rider's load within capacity. Even buggy code could not store a violation.
3. Accepting checks again, with the locks held, that the order has no rider and the rider has room. Open offers count as load, so parallel orders cannot overfill a rider.

The queue is only a nudge to look at an order. Lost, late or repeated jobs do no harm, and a sweep every 3 seconds finds anything that was missed.

**What happens when a rider accepts after the timeout?** They get a 409 with the code `OFFER_EXPIRED`, and nothing changes. The offer's `expires_at` is compared with the database clock inside the transaction, after the last lock is held. So it does not matter whether the timer job has run yet, or how long the accept waited for a lock.

**How do location writes scale?** A ping never touches Postgres. It overwrites one entry per rider in a Redis GEO index, so memory depends on the number of riders, not of pings. One app process handled about 6,000 pings per second, where the brief's 100 riders send 20. Redis was then about 13% busy, and pings share no state inside the app, so more app instances raise the limit first. After that, riders can be split by city, because no search crosses one.

## Run it

With Docker:

```sh
docker compose up --build -d --wait
```

Set `EVAL_HOOKS_ENABLED=true` in `.env` first if you want demo orders and test users.

Only port 3000 is opened on your machine. Postgres and Redis stay inside the Compose network. Stop everything with `docker compose down`.

| Address | What it is |
|---|---|
| http://localhost:3000 | Showcase |
| http://localhost:3000/system | System page |
| http://localhost:3000/docs | API docs |
| http://localhost:3000/health | Health check |

## Develop

Needs Node.js 22 and Docker. Copy `.env.example` to `.env` first.

```sh
npm ci
npm run services   # Postgres and Redis, opened to this machine
npm run dev        # API and worker on port 3000
npm run dev:web    # frontend on port 5173, in a second terminal
```

`npm run services` adds [docker-compose.dev.yml](docker-compose.dev.yml), which opens Postgres on port 15432 and Redis on port 16379. If a port is taken, or Windows says it is "forbidden by its access permissions", choose another in `.env`: set `POSTGRES_PORT` or `REDIS_PORT`, and use the same port in `DATABASE_URL` or `REDIS_URL`.

## Check

Tests use a real Postgres and Redis, so run `npm run services` first. They delete and recreate the database `tomato_test`, and empty Redis database 15. `TEST_DATABASE_URL` and `TEST_REDIS_URL` point them elsewhere.

```sh
npm run lint
npm run typecheck
npm test
npm run check      # all of the above, then the build
```

GitHub Actions runs the same checks on every push, and also builds and starts the Docker image.

## Configuration

Settings come from environment variables, described in [.env.example](.env.example). The server checks them at startup and lists every problem at once.

## Accounts and roles

Send a token as `Authorization: Bearer <token>`. It lasts 24 hours.

| Endpoint | What it does |
|---|---|
| `POST /api/auth/register` | Creates a customer, restaurant or rider, and returns a token |
| `POST /api/auth/login` | Returns a token for an email and password |
| `GET /api/auth/me` | Shows who the token belongs to |

Nobody can register as an admin. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` to create one at startup.

With `EVAL_HOOKS_ENABLED=true`, `POST /api/eval/actors` creates test users and returns their tokens:

```json
{ "riders": 2, "restaurants": 1, "customers": 1, "near": { "lat": 12.97, "lng": 77.59 }, "rider_capacity": 2 }
```

## Orders

| Endpoint | Who | What it does |
|---|---|---|
| `POST /api/orders` | Customer | Places an order. Needs an `Idempotency-Key` header |
| `GET /api/orders/:id` | People on the order, admin | Reads it |
| `POST /api/orders/:id/status` | See below | Moves it to its next status |

```json
{
  "restaurant_id": "7817a3d6-2dd8-4030-982e-6277e805d7fc",
  "items": [{ "name": "Masala dosa", "quantity": 2, "price": 89.5 }],
  "delivery": { "lat": 18.53, "lng": 73.85 }
}
```

Prices are in rupees. The server works out `total`. `quantity` defaults to 1 and may also be called `qty`; if both are sent and differ, the answer is 400. Unknown fields have no effect. `delivery` is optional and defaults to the restaurant's location.

Sending the same request again with the same key returns the original order with 200 instead of 201. A different request with that key is a 409.

| Step | Who may take it |
|---|---|
| `PLACED` → `ACCEPTED` | The restaurant, once the order is paid |
| `ACCEPTED` → `READY` | The restaurant |
| `READY` → `PICKED_UP` → `DELIVERED` | The assigned rider |
| `PLACED` → `CANCELLED` | The customer |
| `PLACED`, `ACCEPTED` or `READY` → `CANCELLED` | The restaurant or an admin |

## Payments

`POST /api/payments/webhook` takes the provider's signed event. The signature covers the exact bytes of the body, and expires after 5 minutes.

| Event | Answer |
|---|---|
| Good | 200, and the order is marked paid. Its status does not change |
| Repeated event ID | 200, and nothing changes |
| Bad signature or old timestamp | 401 |
| Wrong amount | 409, and nothing is recorded |
| For a cancelled order | 200. The payment is recorded and the order stays cancelled |

## Rider locations

| Endpoint | Who | What it does |
|---|---|---|
| `POST /api/riders/:id/location` | That rider | Sends `{"lat", "lng"}`, every 5 seconds |
| `GET /api/riders/:id` | That rider, admin | Shows online or offline, last seen and position |

A rider is offline after 60 seconds without a ping, and online again with the next one. Pings go to Redis only.

With the app limited to 1 CPU and 512 MB, 100 riders pinging every 5 seconds used about 4% of the CPU. The most it handled was about 6,000 pings per second.

## Dispatch

When an order becomes `READY`, the nearest online rider within 5 km who has room is offered it.

| Endpoint | Who | What it does |
|---|---|---|
| `GET /api/riders/:id/offers` | That rider | Lists offers that can still be accepted |
| `POST /api/riders/:id/offers/:offerId/accept` | That rider | Takes the order |

- An offer lasts 30 seconds, then the order goes to the next rider. After everyone has been asked, it starts again.
- With nobody free, the order waits. It is offered as soon as a delivery frees a place or a rider comes online.
- **Batching:** a rider already collecting at the same restaurant gets the next order from there if the drop-offs are close and the detour is under 1 km. A nearer idle rider always goes first. `BATCHING_ENABLED=false` turns it off.
- A late accept, a taken order or a full rider is a 409. Repeating a successful accept is a 200.

### Simulator

`scripts/simulate.ts` plays a whole evening through the public API. Riders move, ping and accept; customers order, pay and watch their order live.

```sh
npx tsx scripts/simulate.ts             # 200 orders in 2 minutes, 100 moving riders
npx tsx scripts/simulate.ts --contest   # 300 orders in 2 minutes, 100 moving riders
```

It prints delivered orders, double assignments, capacity breaches, stuck orders and timings, and exits with 1 if anything is wrong. Add `--url` and `--secret` for a deployed server, or `--help` for every option. Riders ride 15 times faster than real ones, so orders arrive sooner than their ETA says.

If connections break, it also says why and when. Broken connections all at one moment and no 502s point at the network between you and the server. Answers of 502 point at a restart of the app. Slow answers without breaks point at a busy server.

### Load test

The app was limited to 1 CPU and 512 MB, with Postgres 18 and Redis 8.2 beside it. Every order had a customer watching its stream.

| Run | Delivered | Double assignments, capacity breaches, stuck | READY to offer: median, 99th percentile | Peak app memory |
|---|---|---|---|---|
| Contest: 300 orders in 2 minutes, every customer also asks support | 300 | 0, 0, 0 | 8 ms, 18 ms | 142 MB |
| 200 orders, 10% of offers ignored, app and Redis killed midway | 200 | 0, 0, 0 | 9 ms, 2.1 s | 157 MB |
| Burst: 300 orders in 5 seconds, for 200 places | 300 | 0, 0, 0 | 231 ms, 18.4 s | 166 MB |

In the contest run the API answered in 2 ms (median) and 17 ms (99th percentile), and all 300 customers saw their order delivered. In the burst, 100 orders had to wait for a rider to finish a delivery. Support questions were answered by the template, without Gemini.

"READY to offer" is read from the database, because the simulator only looks for offers once a second. [scripts/audit-dispatch.sql](scripts/audit-dispatch.sql) checks the stored result a second time, with seven queries that must all find 0.

To repeat it with Docker:

```sh
docker compose -f docker-compose.yml -f docker-compose.load.yml up --build -d --wait
npx tsx scripts/simulate.ts --contest --questions 1
docker compose exec app cat /sys/fs/cgroup/memory.peak
docker compose exec -T postgres psql -U tomato -d tomato < scripts/audit-dispatch.sql
```

In PowerShell, the last line is `Get-Content scripts/audit-dispatch.sql | docker compose exec -T postgres psql -U tomato -d tomato`.

## Live tracking

`GET /api/orders/:id/track` is a stream of Server-Sent Events for the order's customer, restaurant, assigned rider or an admin.

```sh
curl -N -H "Authorization: Bearer $TOKEN" http://localhost:3000/api/orders/$ORDER/track
```

```js
const events = new EventSource(`/api/orders/${orderId}/track?token=${token}`);
events.onmessage = ({ data }) => show(JSON.parse(data));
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

- Every message is complete. `type` is `snapshot` (first), `status`, `rider_assigned`, `location` or `heartbeat` (every 15 seconds).
- `rider_location` is null until a rider is assigned and again once the order is finished.
- After `DELIVERED` or `CANCELLED` the stream closes. A browser that reconnects gets a 204 and stops.
- Browsers cannot send headers with `EventSource`, so this route also takes `?token=`. The server never logs it, but URLs can stay in browser history, so prefer the header elsewhere.
- `GET /api/orders/:id` shows the same position and ETA.
- Railway ends every request after 15 minutes. A browser reconnects by itself after 3 seconds and starts with a fresh snapshot, so nothing is missed.

The customer screen of the showcase follows its order through this stream.

With 300 streams and 100 riders pinging every 5 seconds, on 1 CPU and 512 MB, every update arrived. The median time from ping to viewer was 1 ms, the 99th percentile 5 ms, and peak memory 154 MB.

## Showcase

| Page | What to see |
|---|---|
| `/` | One-click logins for the customer, restaurant, three riders and operations |
| `/demos` | Three guided demos: nearest rider, two orders on one trip, support |
| `/proof` | Eight proofs with the real requests and answers, a small rush, and where to see M1 to M7 |

The site has one-click sample logins, only with `EVAL_HOOKS_ENABLED=true`. Each visitor gets a private customer, restaurant and three riders, and the pages call the same API as everyone else.

| Endpoint | What it does |
|---|---|
| `POST /api/demo/visits` | Creates the sample users. Returns their tokens and a visit key |
| `GET /api/demo/visit` | The orders and riders of this visit |
| `POST /api/demo/visit/casts` | Fresh sample users for one demo |
| `POST /api/demo/visit/payments` | Signs a payment for one of the visit's own orders and sends it to the webhook |
| `GET /api/demo/visit/late-orders` | Late orders of this visit and their reasons, for the Operations screen |
| `POST /api/demo/visit/rush`, then `GET` | A rush of 10 riders and 30 orders, with counts from the database |
| `DELETE /api/demo/visit` | Ends the visit |

Everything except the first needs the visit key as a bearer token. The key opens nothing else, and nobody gets an admin token. A visit ends after 30 minutes without a visitor, or after 3 hours, and all its users and orders are deleted.

The contest run was repeated with 20 visitors and two rushes at a time beside it, on 1 CPU and 512 MB: 300 of 300 orders delivered, no double assignment, READY to offer 16 ms (median) and 38 ms (99th percentile), 244 MB peak app memory.

## Support

`POST /api/support/ask` answers questions such as "where is my order?" and "why is it late?".

```json
{ "question": "Why is it late?", "order_id": "0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11" }
```

`order_id` is optional and defaults to your latest order. `message` works as another name for `question`.

```json
{
  "answer": "Your order is on the way. It should arrive in about 7 minutes. That is 12 minutes later than promised, because the kitchen needed longer than usual.",
  "order_id": "0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11",
  "status": "PICKED_UP",
  "eta_minutes": 7,
  "eta_at": "2026-12-26T09:06:55.000Z",
  "delay_reason": "KITCHEN_SLOW",
  "late_minutes": 12,
  "source": "template"
}
```

Everything except `answer` comes straight from the database. With a `GEMINI_API_KEY`, Gemini writes the answer after looking the facts up with tools (`"source": "ai"`). If its answer does not match the facts, or there is no key, a timeout or a rate limit, a template built from the same facts is sent (`"source": "template"`).

A real answer from the live server, written by Gemini on 27 December 2026 for an order that had just been placed:

> **Where is my order?**
> Your order is placed and waiting for the restaurant. It is expected to arrive in 25 minutes!

On Gemini's free tier, Google may use the text it receives to improve its products. It gets the question, the order ID and the facts above, but no names, addresses or items.

`GET /api/admin/late-orders` lists late orders for ops, with a count for each reason:

| Reason | Meaning |
|---|---|
| `PAYMENT_PENDING` | Not paid yet |
| `RESTAURANT_SLOW_TO_ACCEPT` | Paid, but accepted late or not at all |
| `KITCHEN_SLOW` | Cooking took too long |
| `NO_RIDER_FOUND` | Ready, but no rider took it in time |
| `RIDER_OFFLINE` | The rider has it, and has gone silent |
| `RIDER_SLOW` | The delivery took, or will take, longer than normal for its distance |

## Rate limits

| What | Limit per minute |
|---|---|
| All requests of one signed-in user | 600 |
| Support questions of one user | 30 |
| Login attempts for one email | 10 |
| Logins and registrations from one address | 60 |
| Demo orders from one address | 6, and 5 at a time for everyone |

Above a limit the answer is 429, with a `Retry-After` header. The payment webhook, the eval hook and the users it creates are never limited, apart from their support questions.

To see a real 429, log in wrongly 11 times within a minute. In PowerShell:

```powershell
$url = 'https://tomato-production-ad893690.up.railway.app'
$login = @{ email = 'nobody@example.com'; password = 'wrong-password' } | ConvertTo-Json
1..11 | ForEach-Object {
  try { Invoke-RestMethod "$url/api/auth/login" -Method Post -ContentType 'application/json' -Body $login }
  catch { [int]$_.Exception.Response.StatusCode }
}
```

Or in a Unix shell, with the `Retry-After` header:

```sh
url=https://tomato-production-ad893690.up.railway.app
for i in $(seq 11); do
  curl -si "$url/api/auth/login" -H 'content-type: application/json' \
    -d '{"email":"nobody@example.com","password":"wrong-password"}' | grep -iE '^HTTP|^retry-after'
done
```

The first ten answers are 401 and the eleventh is 429. Only that email has to wait, for at most a minute.

## Test the live server

From Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-live.ps1
```

Two slower checks are optional: `-WaitForTimeout` ignores an offer until it moves to the next rider, and `-WaitForOffline` watches a silent rider go offline.

It stops with "deploy not finished" if the server does not have the newest routes yet.

To watch the main features step by step, with an explanation of each:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\show-features.ps1
```

It takes about a minute and ends with "Everything worked."

## How it fits together

One process runs the HTTP API and the BullMQ worker. Postgres is the source of truth. Redis holds rider positions and the job queue.

```
migrations/     SQL files, applied in order at startup
src/main.ts     starts the server and handles stop signals
src/server.ts   starts each part in order and closes them in reverse
src/app.ts      the Fastify app: routes, docs, errors, static files
src/shared/     config, database, migrations, Redis, errors, logging
src/modules/    one folder per feature
src/worker/     background jobs
web/            React frontend
tests/          tests
scripts/        simulator, database audit, live server checks
```

Every error has the same shape, and every response has an `X-Request-Id` header that matches the logs:

```json
{ "error": { "code": "NOT_FOUND", "message": "No route for GET /nope", "details": [] } }
```
