# Tomato Live

Order dispatch and live rider tracking for a food delivery service. The brief is in [docs/BRIEF.md](docs/BRIEF.md) and the design choices are in [docs/decisions.md](docs/decisions.md).

Built so far: the server, database schema, job queue, API docs, frontend layout, accounts and roles. Orders, dispatch and tracking come next.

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
```

Every error has the same shape, and every response has an `X-Request-Id` header that matches the logs:

```json
{ "error": { "code": "NOT_FOUND", "message": "No route for GET /nope", "details": [] } }
```
