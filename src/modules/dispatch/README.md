# dispatch

Finds a rider for every READY order.

- `offers.service.ts`: the transactions. All the safety rules are here.
- `dispatcher.ts`: joins who is nearby (Redis) with who has room (Postgres).
- `dispatch-queue.ts`: the jobs that say when to look.
