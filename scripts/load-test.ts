/*
 * Plays a busy evening through the real API: riders ping, poll for offers, accept, pick up and
 * deliver, while customers order and restaurants cook.
 *
 *   npx tsx scripts/load-test.ts [--url http://localhost:3000] [--orders 300] [--seconds 120]
 *                                [--riders 100] [--ignore 0.1]
 *
 * --ignore is the share of offers that riders let run out. The server needs
 * EVAL_HOOKS_ENABLED=true, and PAYMENT_WEBHOOK_SECRET must match it.
 * Afterwards, run scripts/audit-dispatch.sql to check the result in the database.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    orders: { type: 'string', default: '300' },
    seconds: { type: 'string', default: '120' },
    riders: { type: 'string', default: '100' },
    ignore: { type: 'string', default: '0' },
  },
});
const ORDERS = Number(values.orders);
const ORDERING_MS = Number(values.seconds) * 1000;
const RIDERS = Number(values.riders);
const IGNORE = Number(values.ignore);
const SECRET = process.env.PAYMENT_WEBHOOK_SECRET ?? 'local-dev-webhook-secret';
const NEAR = { lat: 18.52, lng: 73.85 };
/** Long enough for every offer to run out several times. After this, orders count as stuck. */
const FINISH_WITHIN_MS = ORDERING_MS + 180_000;

interface Actor {
  id: string;
  token: string;
}
interface Reply {
  status: number;
  body: unknown;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const between = (low: number, high: number) => low + Math.random() * (high - low);
const answers = new Map<string, number>();

async function call(
  label: string,
  path: string,
  { token, body, headers }: { token?: string; body?: string; headers?: Record<string, string> },
): Promise<Reply> {
  let reply: Reply;
  try {
    const response = await fetch(`${values.url}${path}`, {
      method: label.startsWith('GET') ? 'GET' : 'POST',
      headers: {
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body }),
    });
    reply = { status: response.status, body: await response.json() };
  } catch {
    reply = { status: 0, body: null }; // no answer at all, counted like any other result
  }
  const key = `${label} ${reply.status === 0 ? 'no answer' : reply.status}`;
  answers.set(key, (answers.get(key) ?? 0) + 1);
  return reply;
}

/** Repeats a request until it gets through, as a real app does when the server restarts. */
async function insist(send: () => Promise<Reply>): Promise<Reply> {
  for (;;) {
    const reply = await send();
    if (reply.status !== 0 && reply.status < 500) return reply;
    await wait(500);
  }
}

const made = await call('POST actors', '/api/eval/actors', {
  body: JSON.stringify({
    riders: RIDERS,
    restaurants: 10,
    customers: 50,
    near: NEAR,
    rider_capacity: 2,
  }),
});
if (made.status !== 201) throw new Error(`Could not create actors: ${made.status}`);
const actors = made.body as Record<'riders' | 'restaurants' | 'customers', Actor[]>;

const delivered = new Map<string, string[]>();
let finished = false;

function setStatus(label: string, orderId: string, status: string, { token }: Actor) {
  return insist(() =>
    call(label, `/api/orders/${orderId}/status`, { token, body: JSON.stringify({ status }) }),
  );
}

async function placeOrder(index: number): Promise<void> {
  const customer = actors.customers[index % actors.customers.length];
  const restaurant = actors.restaurants[index % actors.restaurants.length];
  if (!customer || !restaurant) throw new Error('No actors');

  const key = randomUUID();
  const placed = await insist(() =>
    call('POST order', '/api/orders', {
      token: customer.token,
      headers: { 'idempotency-key': key },
      body: JSON.stringify({
        restaurant_id: restaurant.id,
        items: [{ name: 'Thali', quantity: 1, price: 180 }],
      }),
    }),
  );
  const order = placed.body as { id: string; total: number };

  const event = JSON.stringify({
    id: randomUUID(),
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  });
  await insist(() => {
    const time = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', SECRET).update(`${time}.${event}`).digest('hex');
    return call('POST payment', '/api/payments/webhook', {
      body: event,
      headers: { 'x-signature': `t=${time},v1=${signature}` },
    });
  });
  await setStatus('POST accepted', order.id, 'ACCEPTED', restaurant);
  await setStatus('POST ready', order.id, 'READY', restaurant);
}

async function carry(rider: Actor, orderId: string): Promise<void> {
  await wait(between(3_000, 10_000));
  await setStatus('POST picked up', orderId, 'PICKED_UP', rider);
  await wait(between(5_000, 20_000));
  const reply = await setStatus('POST delivered', orderId, 'DELIVERED', rider);
  if (reply.status === 200) delivered.set(orderId, [...(delivered.get(orderId) ?? []), rider.id]);
}

async function pingRegularly({ id, token }: Actor): Promise<void> {
  await wait(between(0, 5_000));
  while (!finished) {
    const position = {
      lat: NEAR.lat + between(-0.02, 0.02),
      lng: NEAR.lng + between(-0.02, 0.02),
    };
    await call('POST ping', `/api/riders/${id}/location`, {
      token,
      body: JSON.stringify(position),
    });
    await wait(5_000);
  }
}

async function takeOffers(rider: Actor): Promise<void> {
  const { id, token } = rider;
  const seen = new Set<string>();
  while (!finished) {
    const reply = await call('GET offers', `/api/riders/${id}/offers`, { token });
    const { offers = [] } = (reply.body ?? {}) as {
      offers?: { offer_id: string; order_id: string }[];
    };
    for (const { offer_id, order_id } of offers) {
      if (seen.has(offer_id)) continue;
      seen.add(offer_id);
      if (Math.random() < IGNORE) continue;
      const accepted = await insist(() =>
        call('POST accept offer', `/api/riders/${id}/offers/${offer_id}/accept`, { token }),
      );
      if (accepted.status === 200) void carry(rider, order_id);
    }
    await wait(1_000);
  }
}

console.info(`${RIDERS} riders, ${ORDERS} orders over ${ORDERING_MS / 1000} s, against ${values.url}`);
const startedAt = Date.now();
const riders = actors.riders.flatMap((rider) => [pingRegularly(rider), takeOffers(rider)]);
await wait(5_000); // everyone has sent a first ping
await Promise.all(
  Array.from({ length: ORDERS }, async (_, index) => {
    await wait((index * ORDERING_MS) / ORDERS);
    await placeOrder(index);
  }),
);
while (delivered.size < ORDERS && Date.now() - startedAt < FINISH_WITHIN_MS) await wait(500);
finished = true;
await Promise.all(riders);

const twice = [...delivered.values()].filter((by) => by.length > 1).length;
console.info(`Finished after ${Math.round((Date.now() - startedAt) / 1000)} s`);
console.info(`Delivered ${delivered.size} of ${ORDERS}, delivered twice: ${twice}`);
for (const [answer, times] of [...answers].sort()) console.info(`  ${answer}: ${times}`);
process.exitCode = delivered.size === ORDERS && twice === 0 ? 0 : 1;
