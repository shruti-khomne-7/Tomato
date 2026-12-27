/*
 * Plays a busy evening through the real API. Riders ride between restaurants and customers, ping
 * every 5 seconds and poll for offers; customers order, pay and watch their order live.
 *
 *   npx tsx scripts/simulate.ts              200 orders in 2 minutes, 100 moving riders
 *   npx tsx scripts/simulate.ts --contest    300 orders in 2 minutes, 100 moving riders
 *
 * It judges the result from API answers alone, so it also works against a deployed server.
 * The server needs EVAL_HOOKS_ENABLED=true. The webhook secret comes from --secret or
 * PAYMENT_WEBHOOK_SECRET. See --help for every option.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    contest: { type: 'boolean', default: false },
    url: { type: 'string', default: 'http://localhost:3000' },
    secret: {
      type: 'string',
      default: process.env.PAYMENT_WEBHOOK_SECRET ?? 'local-dev-webhook-secret',
    },
    orders: { type: 'string' },
    seconds: { type: 'string', default: '120' },
    riders: { type: 'string', default: '100' },
    spread: { type: 'string', default: '2' },
    speed: { type: 'string', default: '15' },
    ignore: { type: 'string', default: '0' },
    questions: { type: 'string', default: '0' },
    'no-watching': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});
if (values.help) {
  console.info(`Options
  --contest       300 orders instead of 200
  --url           the server (http://localhost:3000)
  --secret        the webhook secret
  --orders        how many orders
  --seconds       the time in which they are placed (120)
  --riders        how many riders (100), each with room for 2 orders
  --spread        how far from the restaurants riders start, up to this many km each way (2)
  --speed         how many times faster than 20 km/h they ride (15)
  --ignore        share of offers that riders let run out, 0 to 1 (0)
  --questions     share of orders whose customer asks support where it is, 0 to 1 (0)
  --no-watching   customers do not open the live tracking stream`);
  process.exit();
}

const positive = (name: string, text: string): number => {
  const value = Number(text);
  if (!(value > 0)) throw new Error(`--${name} must be a number above 0`);
  return value;
};
const ORDERS = positive('orders', values.orders ?? (values.contest ? '300' : '200'));
const ORDERING_MS = positive('seconds', values.seconds) * 1000;
const RIDERS = positive('riders', values.riders);
const SPREAD_KM = positive('spread', values.spread);
const KM_PER_SECOND = (20 / 3600) * positive('speed', values.speed);
const IGNORE = Number(values.ignore);
const QUESTIONS = Number(values.questions);
const BASE_URL = values.url.replace(/\/+$/, '');

const CAPACITY = 2;
const NEAR = { lat: 18.52, lng: 73.85 };
const PING_MS = 5_000;
/** Long enough for ignored offers to run out several times. Later, open orders count as stuck. */
const FINISH_WITHIN_MS = ORDERING_MS + 180_000;

interface Actor {
  id: string;
  token: string;
}
interface Place {
  lat: number;
  lng: number;
}
interface Reply {
  status: number;
  body: unknown;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const between = (low: number, high: number) => low + Math.random() * (high - low);

// --- What happened ---------------------------------------------------------------------------

const answers = new Map<string, number>();
const responseMs: number[] = [];
const orders: { id: string; customer: Actor }[] = [];
const orderedAt = new Map<string, number>();
const readyAt = new Map<string, number>();
const timings: Record<string, number[]> = {
  'READY until a rider sees the offer': [],
  'READY until a rider has accepted': [],
  'ordered until delivered': [],
};
const acceptedBy = new Map<string, string[]>();
const handedOver = new Set<string>();
let capacityBreaches = 0;
const watching = { opened: 0, sawDelivered: 0, updates: 0, withRider: 0, reconnects: 0 };
let startedAt = Date.now();
/** Every request without an answer and every broken stream: when, and why. */
const problems: { atMs: number; kind: 'request' | 'stream'; reason: string }[] = [];
let finished = false;
const stopWatching = new AbortController();

function note(timing: string, since: number | undefined): void {
  if (since !== undefined) timings[timing]?.push(Date.now() - since);
}

/** The network's own code, such as ECONNRESET, which fetch hides inside its error. */
function reasonOf(error: unknown): string {
  const cause = error instanceof Error ? (error.cause ?? error) : error;
  if (!(cause instanceof Error)) return String(cause);
  return 'code' in cause ? String(cause.code) : cause.message;
}
function problem(kind: 'request' | 'stream', reason: string): void {
  problems.push({ atMs: Date.now() - startedAt, kind, reason });
}

// --- Talking to the API ----------------------------------------------------------------------

async function call(
  label: string,
  path: string,
  { token, body, headers }: { token?: string; body?: string; headers?: Record<string, string> },
): Promise<Reply> {
  const sentAt = performance.now();
  let reply: Reply;
  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: label.startsWith('GET') ? 'GET' : 'POST',
      headers: {
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body }),
    });
    // An error page from a proxy is an answer too, even though it is not JSON.
    const text = await response.text();
    const isJson = response.headers.get('content-type')?.includes('json') === true;
    reply = { status: response.status, body: isJson ? JSON.parse(text) : null };
    responseMs.push(performance.now() - sentAt);
  } catch (error) {
    reply = { status: 0, body: null }; // no answer at all, counted like any other result
    problem('request', reasonOf(error));
  }
  const key = `${label}: ${reply.status === 0 ? 'no answer' : reply.status}`;
  answers.set(key, (answers.get(key) ?? 0) + 1);
  return reply;
}

/** Repeats a request until it gets through, as a real app does when the server restarts. */
async function insist(send: () => Promise<Reply>): Promise<Reply> {
  for (;;) {
    const reply = await send();
    if ((reply.status !== 0 && reply.status < 500) || finished) return reply;
    await wait(500);
  }
}

function setStatus(orderId: string, status: string, { token }: Actor): Promise<Reply> {
  return insist(() =>
    call(`POST status ${status}`, `/api/orders/${orderId}/status`, {
      token,
      body: JSON.stringify({ status }),
    }),
  );
}

// --- Riders ----------------------------------------------------------------------------------

const kmBetween = (from: Place, to: Place): number => {
  const north = (to.lat - from.lat) * 111.195;
  const east = (to.lng - from.lng) * 111.195 * Math.cos((from.lat * Math.PI) / 180);
  return Math.hypot(north, east);
};

/** A random spot in a square around the restaurants, up to this many km away each way. */
function spotWithin(km: number): Place {
  return {
    lat: NEAR.lat + between(-km, km) / 111.195,
    lng: NEAR.lng + between(-km, km) / (111.195 * Math.cos((NEAR.lat * Math.PI) / 180)),
  };
}

interface Job {
  orderId: string;
  dropoff: Place;
  collected: boolean;
}

class Rider {
  private position = spotWithin(SPREAD_KM);
  private jobs: Job[] = [];
  /** Accepted and not yet handed over. The server must never let this pass CAPACITY. */
  private carrying = 0;
  private readonly seen = new Set<string>();

  constructor(private readonly actor: Actor) {}

  async work(): Promise<void> {
    await Promise.all([this.ping(), this.takeOffers(), this.ride()]);
  }

  private async ping(): Promise<void> {
    await wait(between(0, PING_MS)); // real riders do not all ping in the same instant
    while (!finished) {
      await call('POST location', `/api/riders/${this.actor.id}/location`, {
        token: this.actor.token,
        body: JSON.stringify(this.position),
      });
      await wait(PING_MS);
    }
  }

  private async takeOffers(): Promise<void> {
    const { id, token } = this.actor;
    while (!finished) {
      const reply = await call('GET offers', `/api/riders/${id}/offers`, { token });
      const { offers = [] } = (reply.body ?? {}) as {
        offers?: { offer_id: string; order_id: string }[];
      };
      for (const offer of offers) {
        if (this.seen.has(offer.offer_id)) continue;
        this.seen.add(offer.offer_id);
        note('READY until a rider sees the offer', readyAt.get(offer.order_id));
        if (Math.random() >= IGNORE) await this.accept(offer.offer_id, offer.order_id);
      }
      await wait(1_000);
    }
  }

  private async accept(offerId: string, orderId: string): Promise<void> {
    const { id, token } = this.actor;
    const reply = await insist(() =>
      call('POST accept offer', `/api/riders/${id}/offers/${offerId}/accept`, { token }),
    );
    if (reply.status !== 200) return;
    note('READY until a rider has accepted', readyAt.get(orderId));
    acceptedBy.set(orderId, [...(acceptedBy.get(orderId) ?? []), id]);
    this.carrying += 1;
    if (this.carrying > CAPACITY) capacityBreaches += 1;

    const { delivery } = reply.body as { delivery?: Place };
    this.jobs.push({ orderId, dropoff: delivery ?? NEAR, collected: false });
  }

  /** Always goes to the nearest next stop, which is also what the server's ETA assumes. */
  private async ride(): Promise<void> {
    while (!finished) {
      const [next] = this.jobs
        .map((job) => ({ job, place: job.collected ? job.dropoff : NEAR }))
        .sort((a, b) => kmBetween(this.position, a.place) - kmBetween(this.position, b.place));
      if (!next) {
        await wait(200);
        continue;
      }
      await this.moveTo(next.place);
      if (next.job.collected) await this.handOver(next.job);
      else await this.collect(next.job);
    }
  }

  private async moveTo(place: Place): Promise<void> {
    for (;;) {
      const left = kmBetween(this.position, place);
      const step = KM_PER_SECOND * 0.2;
      if (left <= step || finished) break;
      this.position = {
        lat: this.position.lat + ((place.lat - this.position.lat) * step) / left,
        lng: this.position.lng + ((place.lng - this.position.lng) * step) / left,
      };
      await wait(200);
    }
    if (!finished) this.position = place;
  }

  private async collect(job: Job): Promise<void> {
    await setStatus(job.orderId, 'PICKED_UP', this.actor);
    job.collected = true;
  }

  private async handOver(job: Job): Promise<void> {
    this.jobs = this.jobs.filter((other) => other !== job);
    this.carrying -= 1; // before asking: the server may free the place before we hear back
    const reply = await setStatus(job.orderId, 'DELIVERED', this.actor);
    if (reply.status !== 200) return;
    note('ordered until delivered', orderedAt.get(job.orderId));
    handedOver.add(job.orderId);
  }
}

// --- Customers and restaurants ---------------------------------------------------------------

/** Follows the order the way a browser does, opening the stream again whenever it breaks. */
async function watch(orderId: string, { token }: Actor): Promise<void> {
  watching.opened += 1;
  while (!finished) {
    try {
      const response = await fetch(`${BASE_URL}/api/orders/${orderId}/track`, {
        headers: { authorization: `Bearer ${token}` },
        signal: stopWatching.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      let pending = '';
      const decoder = new TextDecoder();
      for await (const bytes of response.body ?? []) {
        pending += decoder.decode(bytes as Uint8Array, { stream: true });
        const messages = pending.split('\n\n');
        pending = messages.pop() ?? '';
        for (const message of messages) {
          const data = message.split('\n').find((line) => line.startsWith('data: '));
          if (!data) continue;
          const update = JSON.parse(data.slice(6)) as { status: string; rider_location: unknown };
          watching.updates += 1;
          if (update.rider_location) watching.withRider += 1;
          if (update.status === 'DELIVERED') {
            watching.sawDelivered += 1;
            return;
          }
        }
      }
      problem('stream', 'ended by the server');
    } catch (error) {
      if (stopWatching.signal.aborted) return;
      problem('stream', reasonOf(error));
    }
    watching.reconnects += 1;
    await wait(1_000);
  }
}

async function placeOrder(index: number, customer: Actor, restaurant: Actor): Promise<void> {
  const placedAt = Date.now();
  const key = randomUUID();
  const placed = await insist(() =>
    call('POST order', '/api/orders', {
      token: customer.token,
      headers: { 'idempotency-key': key },
      body: JSON.stringify({
        restaurant_id: restaurant.id,
        items: [{ name: 'Thali', quantity: 1, price: 180 }],
        delivery: spotWithin(2),
      }),
    }),
  );
  if (placed.status !== 201 && placed.status !== 200) return;
  const order = placed.body as { id: string; total: number };
  orders.push({ id: order.id, customer });
  orderedAt.set(order.id, placedAt);
  if (!values['no-watching']) void watch(order.id, customer);

  const event = JSON.stringify({
    id: randomUUID(),
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  await insist(() => {
    const time = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', values.secret).update(`${time}.${event}`).digest('hex');
    return call('POST payment', '/api/payments/webhook', {
      body: event,
      headers: { 'x-signature': `t=${time},v1=${signature}` },
    });
  });
  await setStatus(order.id, 'ACCEPTED', restaurant);
  readyAt.set(order.id, Date.now());
  await setStatus(order.id, 'READY', restaurant);

  if (index / ORDERS < QUESTIONS) {
    await call('POST support question', '/api/support/ask', {
      token: customer.token,
      body: JSON.stringify({ question: 'Where is my order?', order_id: order.id }),
    });
  }
}

// --- The evening -----------------------------------------------------------------------------

const made = await call('POST actors', '/api/eval/actors', {
  body: JSON.stringify({
    riders: RIDERS,
    restaurants: 10,
    customers: 50,
    near: NEAR,
    rider_capacity: CAPACITY,
  }),
});
if (made.status !== 201) {
  console.error(`Could not create test users at ${BASE_URL} (${made.status || 'no answer'}).`);
  console.error('Is the server running with EVAL_HOOKS_ENABLED=true?');
  process.exit(1);
}
const actors = made.body as Record<'riders' | 'restaurants' | 'customers', Actor[]>;
const pick = (list: Actor[], index: number): Actor => {
  const actor = list[index % list.length];
  if (!actor) throw new Error('The server returned no users');
  return actor;
};

console.info(
  `${RIDERS} riders, ${ORDERS} orders in ${ORDERING_MS / 1000} s, against ${BASE_URL}`,
);
startedAt = Date.now();
const elapsed = () => Math.round((Date.now() - startedAt) / 1000);
const riders = actors.riders.map((actor) => new Rider(actor).work());
await wait(PING_MS); // everyone has sent a first ping

const progress = setInterval(() => {
  console.info(`  ${elapsed()} s: ${orders.length} ordered, ${handedOver.size} delivered`);
}, 15_000);
await Promise.all(
  Array.from({ length: ORDERS }, async (_, index) => {
    await wait((index * ORDERING_MS) / ORDERS);
    await placeOrder(index, pick(actors.customers, index), pick(actors.restaurants, index));
  }),
);
while (handedOver.size < ORDERS && Date.now() - startedAt < FINISH_WITHIN_MS) await wait(200);
clearInterval(progress);
await wait(1_000); // the last updates reach the viewers
finished = true;
stopWatching.abort();
await Promise.all(riders);

// --- The verdict -----------------------------------------------------------------------------

// The server's own final word on every order, compared with what the riders were told.
let delivered = 0;
let doubles = 0;
const stuck: string[] = [];
for (const { id, customer } of orders) {
  const reply = await call('GET order', `/api/orders/${id}`, { token: customer.token });
  const order = reply.body as { status?: string; rider_id?: string | null } | null;
  if (order?.status === 'DELIVERED') delivered += 1;
  else stuck.push(`${id} (${order?.status ?? 'unknown'})`);
  const riders = acceptedBy.get(id) ?? [];
  if (riders.length > 1 || (riders.length === 1 && order?.rider_id !== riders[0])) doubles += 1;
}

const at = (sorted: number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
const row = (name: string, value: string | number) => {
  console.info(`  ${name.padEnd(36)} ${value}`);
};
const times = (name: string, list: number[]) => {
  const sorted = [...list].sort((a, b) => a - b);
  const text = (ms: number) => (ms < 1_000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
  row(
    name,
    sorted.length === 0
      ? 'none'
      : `median ${text(at(sorted, 0.5))}, 99% ${text(at(sorted, 0.99))}, longest ${text(at(sorted, 1))}`,
  );
};

console.info(`\nResult after ${elapsed()} s`);
row('orders placed', `${orders.length} of ${ORDERS}`);
row('delivered', delivered);
row('double assignments', doubles);
row('capacity breaches', capacityBreaches);
row('stuck orders', stuck.length);
for (const order of stuck.slice(0, 5)) row('', order);

console.info('\nTimings, network included. Riders look for offers once a second.');
for (const [name, list] of Object.entries(timings)) times(name, list);
times('one API answer', responseMs);

if (!values['no-watching']) {
  console.info('\nLive tracking');
  row('customers watching', watching.opened);
  row('saw their order delivered', watching.sawDelivered);
  row('updates received', `${watching.updates}, ${watching.withRider} with the rider's position`);
  row('streams opened again', watching.reconnects);
}

if (problems.length > 0) {
  console.info('\nConnection problems');
  for (const kind of ['request', 'stream'] as const) {
    const counts = new Map<string, number>();
    for (const { reason } of problems.filter((one) => one.kind === kind)) {
      counts.set(reason, (counts.get(reason) ?? 0) + 1);
    }
    const reasons = [...counts].map(([reason, count]) => `${count} x ${reason}`).join(', ');
    row(kind === 'request' ? 'requests without an answer' : 'broken streams', reasons || 'none');
  }
  // All at one moment points at the network or a restart, spread out at a busy server.
  const during = (from: number) =>
    problems.filter(({ atMs }) => atMs >= from && atMs < from + 5_000).length;
  const worst = problems.reduce((a, b) => (during(b.atMs) > during(a.atMs) ? b : a));
  row(
    'worst 5 seconds',
    `${during(worst.atMs)} of ${problems.length}, starting ${Math.round(worst.atMs / 1000)} s after the first order`,
  );
}

console.info('\nAnswers');
for (const [answer, count] of [...answers].sort()) row(answer, count);

const good =
  delivered === ORDERS &&
  doubles === 0 &&
  capacityBreaches === 0 &&
  (values['no-watching'] || watching.sawDelivered === ORDERS);
console.info(`\n${good ? 'PASSED' : 'FAILED'}`);
process.exitCode = good ? 0 : 1;
