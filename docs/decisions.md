# Design decisions

Choices the brief leaves open, and the reason for each.

## Every status change has a user

`order_events.actor_id` is required. The brief has no automatic status change: the restaurant accepts and marks ready, the rider picks up and delivers, and a person cancels. Payment sets `paid_at`, and dispatch creates offers and sets `rider_id`. Neither changes `status`, so neither writes an event.

## Riders cannot decline

The brief defines accepting an offer, or letting it move on after 30 seconds. There is no decline endpoint, so there is no `DECLINED` status.

## Rider position and availability

| Fact | Where it lives |
|---|---|
| Position and time of last ping | Redis only |
| Online | Worked out: last ping under 60 seconds ago |
| Capacity, accepted orders, pending offers | Postgres |

A rider is available when online and `active_orders` plus pending offers is below `capacity`.

If Redis restarts:

- Positions return with the next pings, about 5 seconds later. Until then no new offers go out, and orders stay `READY` in Postgres.
- Old positions reloaded from disk are ignored once their last ping is over 60 seconds old.
- Orders, offers, payments and rider load are untouched, because they are in Postgres.
- Queued jobs reload from Redis's append-only file. If that is lost too, the worker puts its schedule back when it reconnects, and the dispatch sweep finds waiting orders and expired offers in Postgres.

## Payment and cancellation

| Case | Result |
|---|---|
| A paid order is cancelled | Status becomes `CANCELLED`. The payment row and `paid_at` stay |
| Payment arrives after cancellation | The event and payment are recorded and `paid_at` is set. Status stays `CANCELLED`. The webhook answers 200, so the provider stops retrying |

In both cases a cancelled order with a payment row means a refund is owed. The brief has no refund flow, so nothing is refunded automatically.

## Accounts and tokens

- **Tokens hold the user ID and role, and are not looked up on each request.** Rider pings arrive every few seconds, so this saves a query each time. The cost is that a token cannot be cancelled before its 24 hours are up.
- **A missing or bad token is 401. A valid token with the wrong role, or for someone else's data, is 403.** Both are decided before the body is read.
- **Registered riders carry 2 orders.** Only the eval hook sets another capacity.
- **Login gives the same answer, in about the same time, for an unknown email and a wrong password.** Registration does reveal that an email is taken, because the person needs to know.

## Eval actors

- They use the same tokens as everyone else, so tests go through the real guards. They have no email or password, so password login cannot reach them.
- Restaurants are placed exactly at `near`. Riders have no position until their first ping.
- Counts are 0 to 500 and default to 0. `rider_capacity` is 1 to 20 and defaults to 2. `near` is required.
- The brief gives the hook no login, so while it is on, anyone who can reach the server can create test users.

## Free hosting: 1 vCPU and 0.5 GB per service

- **One app instance.** The locks and constraints would still be correct with more. The plan just does not have room.
- **At most 5 Postgres connections.** Transactions are short, and every connection costs Postgres memory.
- **Redis may start empty.** The Free plan has one storage volume, and Postgres needs it. Nothing in Redis is the only copy of an order, offer or payment.
- **Redis memory stays small.** Five contest runs in a row took it from 1.7 MB to 2.9 MB, and it had almost stopped growing by the third. Finished jobs are deleted, silent riders leave the index after 60 seconds, and last known positions and rate limits expire. BullMQ keeps its latest 10,000 or so events.
- **The disk use of Redis is not its memory.** With `appendonly yes`, Redis logs every write: about 4 MB per contest run and 5 MB per idle hour. At 64 MB it rewrites that log to the size of the real data, measured at 0.3 MB, and starts again. So 50 MB on disk is normal.
- **The worker checks Postgres and Redis every 10 seconds.** Free services sleep after a few minutes without outbound traffic, and databases sleep too. This keeps all three awake, and is also the only idle work.

## Orders

- **Customers send item prices.** The brief has no menu, and the eval hook returns restaurants without one. The server still works out the total, and the payment must match it. A real product would look prices up from a menu.
- **Money is rupees in the API and whole paise in the database.** Sums in paise are exact. Sums of decimals are not.
- **A repeated request is compared by its whole content, whatever the order of its JSON keys.** Unknown fields never affect the order, but they count here, because any changed body must be a 409.
- **403 before 409.** Setting a status your role can never set is 403. Setting one at the wrong moment is 409.
- **Every order has a promised time,** explained under ETA. Delay reasons are measured against it.

## Payment webhook

- **A refused event is not recorded.** The answer to a wrong amount stays 409 however often it is sent, and the provider can still send the right amount under the same ID.
- **A second payment event for a paid order is recorded as ignored,** with 200, so the provider stops sending it.
- **The event is inserted before the order is locked.** Of two identical events, the second waits on the event's primary key, then finds nothing to do.

## Rider locations

- **Four Redis writes per ping, in one MULTI:** the position for searching, the last-seen time, a last-known record, and a message for live tracking. Nobody can see a new position with an old time.
- **Silent riders are removed inside the search itself.** One script removes them and then searches, so the closest N results are N online riders. Asking for the closest 10 and filtering afterwards could return nobody when 10 silent riders are nearer.
- **The worker also removes silent riders every 10 seconds,** so the index stays small when nobody searches. Correctness does not depend on it.
- **The server's clock is used, not the rider's phone.** A phone with the wrong time could otherwise look online for ever.
- **Exactly 60 seconds of silence is offline.**
- **The last known position is kept for 24 hours** and is never used for dispatch.
- **How writes scale:** each ping replaces the last one, so Redis holds one entry per rider however many pings arrive. The app's CPU runs out first, at about 6,000 pings per second on one core, with Redis at about 13% of a core. Pings share no state inside the app, so more instances would raise the limit.

## Dispatch

- **Jobs are only nudges. Postgres decides.** A job says "look at this order", and the transaction works out what is true now. A lost, late or repeated job can do no harm.
- **Locks are always taken in the order: order, offer, rider,** and a transaction locks one order and at most one rider. Two transactions can therefore never wait for each other.
- **A pending offer holds one of the rider's places.** Accepted plus pending never exceeds capacity, so accepting an offer in time cannot fail for lack of room.
- **The expiry is checked after the last lock is held.** An accept may have to wait for the rider's row. If its time runs out meanwhile, that place may already belong to another order.
- **Who is asked next:** the rider with the fewest earlier offers for this order, then the nearest. This gives "ask everyone once, then start again" with nothing extra to store.
- **The sweep, every 3 seconds, is the safety net.** It finds waiting orders and expired offers in Postgres, oldest first, so it covers failed queueing, lost timers and restarts.
- **Accepting does not change the order's status.** It stays `READY`, now with a rider, until that rider sets `PICKED_UP`.
- **Accepting another rider's offer is 409.** Using another rider's ID in the URL is 403.

## Batching

On by default, `BATCHING_ENABLED=false` turns it off. A rider may be preferred for an order when all of
this is true:

- Everyone nearer is busy with something else. An idle rider who is nearer always wins.
- All their orders are from this restaurant and still have to be picked up, so they come here anyway.
- They have room, and have not been asked more often than the others.
- The drop-offs are at most 1.5 km apart, and serving both adds at most 1 km to the longer trip.

Batching only changes who is asked. The row locks, the second count of the rider's load and the unique
index that prevent double assignment are the same code for every offer.

## Surges

On by default, `SURGE_ENABLED=false` turns it off. A surge starts at a restaurant when at least 5
READY orders within 5 km wait without an offer, and they outnumber the free places of the riders
within 5 km. `GET /api/admin/surge` shows it, and the log says when it starts and ends.

- **Oldest first.** A job for one order runs a sweep instead, so a new order cannot overtake.
- **Riders from farther away.** The radius is 6 km at once, 7 km after 10 seconds and 8 km after 20. The nearest rider still comes first.
- **It ends when no order nearby is left without an offer,** not as soon as fewer than 5 wait. Otherwise it would switch on and off around 5, and the last orders of a long queue would lose the riders it found for them.
- **The state is one Redis hash,** so two servers see the same surge and only one of them logs it. If Redis loses it, the next sweep finds the same queue and starts it again.
- **It only changes who is asked, and in what order.** The 30 seconds, the capacity and the locks are the same code as always.
- **It looks far only when it can matter:** with fewer than 5 waiting orders and no surge, a sweep does the same work as before.

## Live tracking

- **Server-Sent Events, not WebSockets.** Updates only go one way, browsers reconnect by themselves, and it is ordinary HTTP.
- **Listen first, then read the state.** A change in between is already queued behind the first message, so nothing is missed.
- **Status changes and assignments are read again from Postgres. Pings are not.** A ping only moves the rider, so it costs no query however many people watch.
- **The heartbeat carries fresh state.** Redis pub/sub does not store messages, so one lost in a restart is made up for within 15 seconds.
- **All viewers share one Redis connection,** with one subscription per order and per rider.
- **A viewer more than 64 KB behind is dropped.** Otherwise one frozen browser could use up the server's memory.

## ETA

- 1.3 times the straight line, at 20 km/h, plus 2 minutes for each stop.
- Before pickup it adds what is left of the 15 minutes of cooking. A late kitchen counts as "ready any moment", never as a negative time.
- With no rider yet, it allows 5 minutes for one to arrive.
- A rider with two orders is assumed to go to the nearest next stop, and to collect food before delivering it.
- For a rider who has gone offline, it uses the last known position, and `online` is false.
- **The promise is 40 minutes, or the first estimate plus 10 when that is longer,** so a distant order is not late from the start.

## Support

- **The LLM writes sentences. It is never the source of a fact.** The status, ETA and delay reason in the response are read from the database, whatever the answer says.
- **Tools check ownership on every call,** using the caller from the verified token. The LLM can ask for any order ID, and gets "no such order" for one that is not the caller's.
- **Every answer is checked before it is sent.** It must state the real status, and may not claim another one, name a number that is not in the facts, blame another cause, or promise anything. The check is strict on purpose: refusing a good answer costs nothing, because the template is correct too.
- **It checks English only,** so an answer in another script is replaced by the template.
- **The model is `gemini-3.5-flash-lite`,** which has a free tier, and `GEMINI_MODEL` changes it. After a "too many requests" answer, Gemini is left alone for a minute.
- **8 seconds at most** for the whole exchange, then the template answers.

## Delay reasons

- An order is late when it arrived, or is expected to arrive, after its promised time.
- Each stage has a normal length: payment 3 minutes, accepting 3, cooking 15, finding a rider 4. Delivery gets the rest of the promise: 15 minutes, and more for a distant customer, so a long but normal trip does not blame the rider.
- **The delivery stage runs until the expected arrival,** the other stages until now. A rider who collects in time and then rides away is the reason at once, not only after the lost time has passed.
- **The reason is the stage that went furthest over,** not simply the current one. An order that a slow kitchen handed over late is still the kitchen's delay while the rider carries it.

## Rate limiting

| What | Limit per minute |
|---|---|
| All requests of one signed-in user | 600 |
| Support questions of one user | 30 |
| Login attempts for one email | 10 |
| Logins and registrations from one address | 60 |
| Demo orders from one address | 6 |
| Showcase visits from one address, in 10 minutes | 20 |

- **Limits follow the user, not the address,** because a whole office or a load test can share one address. Only password requests and demo orders are counted by address, as nobody is signed in yet.
- **Never limited:** the payment webhook, because a refused payment event could be lost, the eval hook, and the users it creates. Those users carry a mark in their signed token. Only support questions count for them too, because everyone shares one Gemini quota.
- **A 429 says when to come back** in `Retry-After`.
- **If Redis is down, nobody is limited.** Serving everyone beats serving no one.
- **`CLIENT_IP_HEADER` is off by default.** Anyone can send a header, so it is only trusted behind a proxy that sets it. On Railway that is `x-real-ip`.

## Demo orders

- **The server plays all the parts.** Signing a payment needs the webhook secret, which must never reach a browser.
- **Every step goes through the public routes,** so the demo passes the same checks as a real order and proves that they work together.
- **Demos take place in the Arabian Sea,** each at another spot. Riders are only offered orders within 5 km, so a demo can never take an order from a real rider or a load test, nor lose its own to one.
- **At most 5 run at once,** because each sends a ping every second.
- **An interrupted demo is closed.** When the server stops, its order is cancelled, or delivered if the food was already picked up. Only a crash can leave one open.

## Showcase visits

- **Visitors get sample users, never an admin.** The browser holds the tokens of its own five users and a random visit key. The database keeps only a hash of the key.
- **The pages use the public API.** Only three things need the server's help: creating the users, listing a visit's orders, and signing payments, because the webhook secret must not reach a browser.
- **Every group of users gets its own place in the open Indian Ocean,** about 50 km from the next. Riders are offered orders within 5 km, so visits cannot meet each other or a contest order.
- **The riders' phones are the visitor's browser.** It pings every 5 seconds while the page is open. When it closes, the riders go offline like real ones, and the server has nothing to do.
- **Limits:** 60 visits at once, 20 new ones per address in 10 minutes, 60 groups of users per visit, and the normal limit of 600 requests a minute per user.
- **The rush runs on the server,** so that a slow phone can still show 30 orders. At most two run at once, and their counts come from the database, not from the players.
- **Operations is not an admin.** It uses the same delay rules as `/api/admin/late-orders`, on the orders of its own visit only.
- **Clean-up survives a restart,** because visits are rows in Postgres. Once a minute, visits that nobody has looked at for 30 minutes are deleted with everything in them.

## Requests

- **A request without a body may still name a content type.** Many clients label an empty body as JSON, for example when accepting an offer. Refusing that would cost a rider an order over nothing.
- **Order fields have other names too,** such as `qty`, `restaurantId`, `unitPrice` and `dropoff`. The brief does not name the fields, and ignoring `qty: 2` would quietly charge for one. Each other name has the same rules as the main one. If two are sent and differ, the order is refused, because either guess could be wrong. The service turns every spelling into the main names before anything else, so an Idempotency-Key treats them as one request. A delivery that is not coordinates, such as a written address, has no effect either and the restaurant's location is used, because the brief does not say in what form tests send it. Coordinates that are broken or off the map are refused. Unknown fields have no effect.
