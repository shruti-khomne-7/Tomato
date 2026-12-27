# Tomato Live

Order dispatch and live tracking backend. Solo contest project, due Sun 27 Dec 2026, 11:59 PM IST.
`docs/BRIEF.md` is the source of truth. Read it before every step. If this file and the brief disagree, the brief wins: tell me.

## How we work

- Build only the step I name. Do not start the next one.
- Show a short plan first and wait for my OK.
- A step is done when its tests pass and I have run it. Never claim something works without running it.
- After each step, explain the code simply: what each file does, why, and 3 questions an interviewer could ask. I must be able to defend every line.
- Quality bar is 10/10 for backend, frontend, tests, security and docs, from step 1. No placeholder code, TODOs, swallowed errors or skipped tests.
- Before calling a step done, review it against the brief's evaluation checklist, score each relevant area out of 10, and fix anything below 10.
- Prefer simple, readable code over clever code. Ask before adding a dependency not listed here.
- Never push, force-push or change the GitHub repo's visibility. I do all of that myself, and I make the repo public on submission day.
- Commit locally only, with the GitHub no-reply email set in this repo's git config. After each step, give me the exact push command.

## Stack

- Node.js 22, TypeScript (strict), Fastify, `@fastify/jwt`, Zod for validation, OpenAPI generated from the schemas at `/docs`
- PostgreSQL with `pg`, plain SQL and SQL migrations (no ORM, so locks stay visible)
- Redis: GEO for rider locations, pub/sub for tracking, BullMQ for the queue
- Vitest, with integration tests against real Postgres and Redis
- Frontend: React, TypeScript and Vite in `/web`, served by the same deployment
- Docker Compose locally, one Dockerfile for deployment

One deployable. API and worker start together but live in separate modules.

## Layout

    src/modules/{auth,orders,payments,locations,dispatch,tracking,support,eval}
    src/shared      config, db, redis, errors, logger
    web/            frontend
    migrations/     SQL files
    tests/          integration tests
    scripts/        simulator
    docs/           BRIEF.md

## Contract

Paths, headers and field names come from the brief exactly. Never rename or reshape them, especially:
`POST /api/eval/actors`, `GET /api/riders/:id/offers`, `POST /api/payments/webhook`.
Order JSON always includes `id`, `status` and `total`.

Every error uses one format: `{"error": {"code", "message", "details"}}`.
Status codes: 400 validation, 401 no or bad token, 403 wrong role or not the owner, 404 missing, 409 illegal transition or conflict, 429 rate limited.

## Rules that must never break

Postgres is the source of truth for orders, offers, payments and rider load. Redis is for speed only.

**Orders**
- PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Cancellation only before PICKED_UP.
- Customer places and may cancel while PLACED. The restaurant that owns the order sets ACCEPTED and READY, and may cancel before PICKED_UP. The assigned rider sets PICKED_UP and DELIVERED. Admin may cancel before PICKED_UP.
- Transitions lock the order row or use a conditional UPDATE. Never read, then write without protection.
- `Idempotency-Key` is unique per customer in the database. Same key and body returns the original order. Same key with a different body returns 409.

**Payments**
- Verify the HMAC over the raw body, using a constant-time comparison, before parsing or trusting anything.
- Reject timestamps more than 5 minutes old or in the future.
- Event `id` is unique in the database. A repeated event changes nothing.
- `amount` must match the order total.
- Payment marks the order paid. ACCEPTED is refused with 409 until it is paid.

**Locations**
- Pings write to Redis only, never one Postgres row per ping.
- A rider with no ping for 60 seconds is offline and gets no offers.

**Dispatch**
- READY enqueues a job. Dispatch never runs inside the HTTP request.
- At most one PENDING offer per order, enforced by a partial unique index.
- Pending offers count towards capacity when choosing a rider.
- Accept is one Postgres transaction: the offer is this rider's, PENDING and not past `expires_at` by the database clock; the order is READY with no rider; the rider is below capacity. If any check fails, return 409.
- Always lock in the same order: order, then offer, then rider.
- `expires_at` decides whether an offer is valid. The 30-second delayed job only moves the order to the next rider.
- If no rider is free, the order stays READY and is retried. It is never dropped.
- Jobs may run twice, so every handler must be safe to repeat. A periodic sweep picks up READY orders with no pending offer.
- Delivery or cancellation after assignment frees the rider's slot exactly once.

**Tracking**
- Only the order's customer, restaurant, assigned rider or an admin may subscribe.
- Send the current state on connect, then updates and a regular heartbeat. Clean up on disconnect.

**AI**
- An LLM is used only in `POST /api/support/ask`. Nowhere else.
- It answers only from tool results, and only for orders the caller may see.
- If the LLM fails or times out, answer from a database-backed template.
- Delay reasons are classified by plain rules, not the LLM.

**Frontend**
- It feels like a modern food delivery app, with the brand name "Tomato" and our own tomato logo. Use common food-app patterns only: never copy Zomato's logo, wordmark, icons, images, text or exact layouts.
- Colours: tomato red `#D3361F` for the logo, main buttons, active steps and the rider's route. Page `#EFEAE2`, cards `#FAF7F2`, borders `#DDD5C9`, text `#2B2523`. Purple `#6B4E8E` on less than 10% of the screen: support chat, batched orders and selected states. Green for delivered. Amber plus the word "Late" for late orders.
- No purple gradients, emoji, stock photos or default component-library look. Food pictures are our own drawings. All values come from the design tokens.
- Text meets WCAG AA contrast, and nothing is shown by colour alone. Pages work on phones and by keyboard, with loading, empty, error and reconnecting states.
- One heading font (Baloo 2) and one body font (Anek Latin), both served from our app.
- Animations explain something, last 150 to 400 ms, move only transform and opacity, and respect "reduce motion". They never delay or fake real data.
- Show me the visual direction before coding it.
- The backend comes first. Never delay or weaken a mandatory item for UI work.

## Config

All config comes from env vars, validated at startup, and listed in `.env.example`.
`EVAL_HOOKS_ENABLED` turns on `/api/eval/actors`. `PAYMENT_WEBHOOK_SECRET` holds the webhook secret.
The repo becomes public on submission day, with its whole history: never commit `.env`, API keys or database URLs.
Redis must use `maxmemory-policy noeviction`, which BullMQ needs.

## Hosting limits

Railway free or trial plan. I will not pay for anything: never suggest a paid service or plan.

- Design for 1 vCPU and 0.5 GB RAM per service.
- One app instance, a small Postgres pool and little idle work. Keep the worker polling, so the app does not sleep.
- In Step 8, run the load test with the app container limited to 1 CPU and 512 MB, and show peak memory.

## Steps

- [x] 1 Setup: skeleton, schema, Docker, `/docs`, base frontend layout, first deploy
- [x] 2 Auth: JWT roles, error format, eval actors
- [x] 3 Orders and payments
- [x] 4 Rider locations
- [x] 5 Dispatch and race tests
- [x] 6 Live tracking and ETA
- [x] 7 AI support and delay reasons
- [ ] 8 Simulator, load test, rate limiting, README

Tick a step only after I confirm it.
