# Tomato Live

Order dispatch and live rider tracking for a food delivery service. **Live:** https://tomato-production-ad893690.up.railway.app ([API docs](https://tomato-production-ad893690.up.railway.app/docs), [health](https://tomato-production-ad893690.up.railway.app/health))

The brief is in [docs/BRIEF.md](docs/BRIEF.md) and the design choices are in [docs/decisions.md](docs/decisions.md).

Built so far: the server, database schema, job queue, API docs, frontend layout, accounts and roles, orders and payments, rider locations and dispatch. Live tracking comes next.

## Run it

With Docker:

```sh
docker compose up --build -d --wait
```

Only port 3000 is opened on your machine. Postgres and Redis stay inside the Compose network. Stop everything with `docker compose down`.

| Address | What it is |
|---|---|
| http://localhost:3000 | System page |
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

Prices are in rupees. The server works out `total`. `quantity` defaults to 1, and unknown fields have no effect. `delivery` is optional and defaults to the restaurant's location.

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
- A late accept, a taken order or a full rider is a 409. Repeating a successful accept is a 200.

### Load test

`scripts/load-test.ts` plays 100 riders and 300 orders through the real API, and `scripts/audit-dispatch.sql` then checks the stored result.

```sh
npx tsx scripts/load-test.ts
psql "$DATABASE_URL" -f scripts/audit-dispatch.sql
```

Measured with the app limited to 1 CPU and 512 MB, on Postgres 18 and Redis 8.2:

| Run | Delivered | Violations | READY to offer: median, 99th percentile | Peak app memory |
|---|---|---|---|---|
| 300 orders in 2 minutes | 300 | 0 | 5 ms, 11 ms | 149 MB |
| The same, 10% of offers ignored, app and Redis killed midway | 300 | 0 | 5 ms, 1.0 s | 151 MB |
| 300 orders in 5 seconds, for 200 places | 300 | 0 | 43 ms, 16.8 s | 148 MB |

In the last run, 100 orders had to wait for a rider to finish a delivery.

## Test the live server

From Windows PowerShell:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-live.ps1
```

Two slower checks are optional: `-WaitForTimeout` ignores an offer until it moves to the next rider, and `-WaitForOffline` watches a silent rider go offline.

It stops with "deploy not finished" if the server does not have the newest routes yet.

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
scripts/        checks to run against a live server
```

Every error has the same shape, and every response has an `X-Request-Id` header that matches the logs:

```json
{ "error": { "code": "NOT_FOUND", "message": "No route for GET /nope", "details": [] } }
```
