# dispatch

Finds a rider for every READY order.

- `offers.service.ts`: the transactions. All the safety rules are here.
- `batching.ts`: when a rider may take a second order from the same restaurant.
- `surge.ts`: when a long queue counts as a surge, and how far to look for riders then.
- `dispatcher.ts`: joins who is nearby (Redis) with who has room (Postgres).
- `dispatch-queue.ts`: the jobs that say when to look.
