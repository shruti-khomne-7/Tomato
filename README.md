# Tomato Live

Order dispatch and live rider tracking for a city that orders food 50,000 times a day.

[**Live app**](https://tomato-production-ad893690.up.railway.app) | [**API docs**](https://tomato-production-ad893690.up.railway.app/docs) | [**Guided demos**](https://tomato-production-ad893690.up.railway.app/demos) | [**Proof page**](https://tomato-production-ad893690.up.railway.app/proof)

![The Tomato home page: a 3D town with a rider on the way to a customer](docs/images/home.jpg)

## The problem

When food is ready, the nearest free rider must be assigned within seconds. No order may go to two riders, no rider may take more than they can carry, and customers must see the rider move live with an ETA. The full brief is in [docs/BRIEF.md](docs/BRIEF.md).

**Contest load, 100 moving riders and 300 orders in 2 minutes, on 1 CPU and 512 MB:** 300 of 300 delivered, 0 double assignments, 0 riders over capacity, 0 stuck. Food ready to rider offered: 8 ms (median).

## Architecture

![Architecture of Tomato Live: one order in six steps, through one Node.js app, PostgreSQL and Redis](docs/architecture.svg)

**Stack:** Node.js 22, TypeScript, Fastify, PostgreSQL 18, Redis 8.2, BullMQ, React, Docker, Railway. The reason behind each choice is in [docs/decisions.md](docs/decisions.md).

## Every requirement

| | Asked for | Built with | Proof |
|---|---|---|---|
| **M1** | Roles, validation, one error format | JWT role guards, Zod | [auth](tests/auth.test.ts), [errors](tests/errors.test.ts) |
| **M2** | Legal order steps, no duplicate orders | State machine, database constraint, `Idempotency-Key` | [orders](tests/orders.test.ts) |
| **M3** | Frequent pings, offline after 60 seconds | Redis GEO, one entry per rider | [locations](tests/locations.test.ts) |
| **M4** | Nearest rider, 30-second offers, safe in parallel | BullMQ worker, row locks, unique index | [races](tests/dispatch-races.test.ts), [dispatch](tests/dispatch.test.ts) |
| **M5** | Live rider, status and ETA | Server-Sent Events, Redis pub/sub | [tracking](tests/tracking.test.ts), [ETA](tests/eta.test.ts) |
| **M6** | Signed payments, processed once | HMAC over the raw bytes, event ID as primary key | [payments](tests/payments.test.ts) |
| **M7** | AI support that never invents a status, delay reasons | Tools read the database, every AI answer is checked | [support](tests/support-ask.test.ts), [delays](tests/delay.test.ts) |
| **G1** | Tests for dispatch races | Real Postgres and Redis | [races](tests/dispatch-races.test.ts), [in a surge](tests/dispatch-races-surge.test.ts) |
| **G2** | Simulator, 200 orders and 100 riders | Plays every part through the public API | [simulate.ts](scripts/simulate.ts) |
| **Bonus** | Batching two orders on one route | Same restaurant, close drop-offs, detour under 1 km | [batching](tests/batching.test.ts) |
| **Bonus** | Surge-aware assignment | Oldest orders first, search widens from 5 to 8 km | [surge](tests/surge.test.ts) |
| **Bonus** | Rate limiting | Per user, email and address, with `Retry-After` | [limits](tests/rate-limit.test.ts) |

## The three hard questions

**How is double assignment prevented?** Offering and accepting are Postgres transactions that lock the order, the offer and the rider, always in that order. A unique index allows one live offer per order, and a check constraint keeps each rider within capacity. The queue is only a nudge, so lost or repeated jobs do no harm.

**What happens when a rider accepts after the timeout?** They get a 409, `OFFER_EXPIRED`, and nothing changes. The expiry is compared with the database clock after the last lock is held, so it does not matter whether the timer job has run.

**How do location writes scale?** A ping never touches Postgres. It replaces one entry per rider in Redis, so memory depends on riders, not pings. One app process handled about 6,000 pings per second, where 100 riders send 20. More app instances raise that, and after that riders can be split by city.

## API

Full details, with examples, are at [`/docs`](https://tomato-production-ad893690.up.railway.app/docs). Send tokens as `Authorization: Bearer <token>`.

| Endpoint | What it does |
|---|---|
| `POST /api/orders` | Places an order. Needs an `Idempotency-Key` header |
| `GET /api/orders/:id` | `id`, `status`, `total`, rider position and ETA |
| `POST /api/orders/:id/status` | `PLACED` → `ACCEPTED` → `READY` → `PICKED_UP` → `DELIVERED`, or `CANCELLED` before pickup |
| `GET /api/orders/:id/track` | Live stream (SSE) |
| `POST /api/riders/:id/location` | `{"lat", "lng"}`, every 5 seconds |
| `GET /api/riders/:id/offers` | Offers this rider can accept |
| `POST /api/riders/:id/offers/:offerId/accept` | Takes the order |
| `POST /api/payments/webhook` | Signed `payment.succeeded` event |
| `POST /api/support/ask` | `{"question", "order_id"}`, answered from real order data |
| `GET /api/admin/late-orders`, `GET /api/admin/surge` | Delay reasons and surges, for ops |
| `POST /api/eval/actors` | Test users with tokens, on with `EVAL_HOOKS_ENABLED=true` |

**Tracking:** every message has the `status`, `rider_location`, `eta_seconds` and `eta_minutes`. Browsers cannot send headers with `EventSource`, so this route also takes `?token=`.

**Support:** Gemini receives the question, the order ID and the order's facts, never names, addresses or items. On its free tier, Google may use that text to improve its products. Without a `GEMINI_API_KEY`, a sentence built from the same facts answers.

## Run and test

```sh
docker compose up --build -d --wait    # then open http://localhost:3000
```

Put `EVAL_HOOKS_ENABLED=true` in `.env` first for the sample logins. Every setting is described in [.env.example](.env.example).

```sh
npm ci
npm run services                       # Postgres and Redis for development
npm run check                          # lint, types, 512 tests and build
```

Repeat the contest load against the live server:

```sh
npx tsx scripts/simulate.ts --contest --url https://tomato-production-ad893690.up.railway.app --secret whsec_aiopen_r2_test
```

## Test logins

Open the [live app](https://tomato-production-ad893690.up.railway.app) and click Customer, Restaurant, a Rider or Operations. There is no password: every visitor gets private sample accounts that use the real API.

For the API, `POST /api/eval/actors` creates test users and returns their tokens.

## AI usage log

| Tool | Used for |
|---|---|
| Claude | Planning the steps, reviewing results, documentation and diagrams |
| Claude Code | Writing the code and tests, race and load testing, comparing the result with the brief |
| Gemini | Inside the product: wording support answers from real order data |
