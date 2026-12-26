# tracking

Live order updates over Server-Sent Events, and the ETA.

- `eta.ts`: the estimate. Plain arithmetic, no database.
- `order-facts.ts`: reads everything about an order, for the ETA, the stream and support.
- `tracking.ts`: one stream per viewer.
- `channels.ts`: one Redis subscription shared by all of them.
