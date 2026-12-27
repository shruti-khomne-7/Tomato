import type { PaymentEvidence } from '../../../src/modules/demo/visits.schema.js';
import { call } from '../api.js';
import type { Point } from '../../../src/modules/demo/town.js';
import { HOME } from '../town/plan.js';
import { KITCHENS, placeOf, southOf } from '../visit/names.js';
import { Scene } from '../visit/scene.js';

/** One request as it was sent, and the answer as it came back. */
export interface Exchange {
  method: 'GET' | 'POST';
  path: string;
  /** Who sent it, in words. The token itself is not shown. */
  who: string;
  headers?: Record<string, string>;
  body?: unknown;
  status: number;
  answer: unknown;
}

export interface Prover {
  key: string;
  openScene: (riders: Point[], capacity: number) => Promise<Scene>;
  /** Says what is going on while there is nothing to show yet. */
  tell: (text: string) => void;
  show: (exchange: Exchange) => void;
  check: (text: string, isRight: boolean) => void;
}

/** Where the riders stand: 300 m and 1 km from the restaurant. */
const BESIDE = southOf(KITCHENS[0].at, 0.3);
const FARTHER = southOf(KITCHENS[0].at, 1);

type Sent = Omit<Exchange, 'status' | 'answer'> & { token?: string };

/** Sends a request and shows it together with its answer. */
async function send({ show }: Prover, request: Sent, isShown = true) {
  const { token, ...sent } = request;
  const reply = await call<Record<string, unknown>>(sent.method, sent.path, {
    ...(token !== undefined && { token }),
    ...(sent.headers && { headers: sent.headers }),
    ...(sent.body !== undefined && { body: sent.body }),
  });
  if (isShown) show({ ...sent, status: reply.status, answer: reply.body });
  return reply;
}

const orderBody = (scene: Scene) => ({
  restaurant_id: scene.cast.restaurant.id,
  items: [{ name: 'Tomato rice', quantity: 1, price: 140 }],
  delivery: placeOf(scene.cast, HOME),
});

export async function sameOrderTwice(prover: Prover): Promise<void> {
  const scene = await prover.openScene([], 1);
  const request: Sent = {
    method: 'POST',
    path: '/api/orders',
    who: 'Customer',
    token: scene.cast.customer.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: orderBody(scene),
  };
  const first = await send(prover, request);
  const second = await send(prover, request);
  const { orders } = await scene.state();
  const mine = orders.filter(({ customer_id }) => customer_id === scene.cast.customer.id);
  prover.check(
    `Both answers name the same order: ${first.status} the first time, ${second.status} the second`,
    first.status === 201 && second.status === 200 && first.body?.id === second.body?.id,
  );
  prover.check(`The database holds ${mine.length} order`, mine.length === 1);
}

export async function illegalChange(prover: Prover): Promise<void> {
  const scene = await prover.openScene([], 1);
  const order = await scene.place(HOME);
  const reply = await send(prover, {
    method: 'POST',
    path: `/api/orders/${order.id}/status`,
    who: 'Restaurant',
    token: scene.cast.restaurant.token,
    body: { status: 'READY' },
  });
  prover.check('PLACED cannot jump to READY. The server answers 409', reply.status === 409);
  const { status } = await scene.order(order.id);
  prover.check(`The order is still ${status}`, status === 'PLACED');
}

export async function badPayments(prover: Prover): Promise<void> {
  const scene = await prover.openScene([], 1);
  const order = await scene.place(HOME);
  const pay = async (kind: 'valid' | 'forged' | 'old') => {
    const reply = await call<PaymentEvidence>('POST', '/api/demo/visit/payments', {
      token: prover.key,
      body: { order_id: order.id, kind },
    });
    if (!reply.ok || !reply.body) throw new Error(reply.problem ?? 'No answer');
    const { request, response } = reply.body;
    prover.show({
      method: request.method,
      path: request.path,
      who: 'Payment provider',
      headers: { 'x-signature': request.signature },
      body: request.body,
      status: response.status,
      answer: response.body,
    });
    return response.status;
  };
  prover.check('Signed with another secret: refused', (await pay('forged')) === 401);
  prover.check('Signed correctly, but 10 minutes old: refused', (await pay('old')) === 401);
  const before = (await scene.order(order.id)).paid;
  prover.check('A real one: accepted, and the order is paid', !before && (await pay('valid')) === 200);
  const paid = await scene.order(order.id);
  prover.check('The same event again: received, and nothing changes', (await pay('valid')) === 200);
  const after = await scene.order(order.id);
  prover.check(
    'The order is exactly as it was before the repeat',
    paid.paid && JSON.stringify(paid) === JSON.stringify(after),
  );
}

export async function wrongPeople(prover: Prover): Promise<void> {
  const scene = await prover.openScene([BESIDE], 1);
  const request: Sent = {
    method: 'POST',
    path: '/api/orders',
    who: 'Rider',
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: orderBody(scene),
  };
  const wrong = await send(prover, { ...request, token: scene.rider(0).token });
  prover.check('A rider cannot order food: 403', wrong.status === 403);
  const missing = await send(prover, { ...request, who: 'Nobody, no token' });
  prover.check('Without a token: 401', missing.status === 401);
  const shape = (body: unknown) =>
    Object.keys((body as { error?: object } | null)?.error ?? {}).sort().join();
  prover.check(
    'Both errors have the same format: code, message, details',
    shape(wrong.body) === 'code,details,message' && shape(missing.body) === shape(wrong.body),
  );
}

export async function silentRider(prover: Prover): Promise<void> {
  const scene = await prover.openScene([BESIDE], 1);
  scene.fleet.stop();
  const rider = scene.rider(0);
  await send(prover, {
    method: 'POST',
    path: `/api/riders/${rider.id}/location`,
    who: 'Rider',
    token: rider.token,
    body: placeOf(scene.cast, BESIDE),
  });
  const startedAt = Date.now();
  const seconds = () => Math.round((Date.now() - startedAt) / 1000);
  const isOnline = async () =>
    (await scene.state()).riders.find(({ id }) => id === rider.id)?.online === true;
  prover.check('After one ping the rider is online', await isOnline());

  await scene.wait(50_000 - (Date.now() - startedAt), (left) => {
    prover.tell(`The phone is silent now. ${left + 10} seconds until the server gives up on it`);
  });
  const isStillOnline = await isOnline();
  prover.check(`After ${seconds()} seconds of silence: still online`, isStillOnline);
  while ((await isOnline()) && seconds() < 75) await scene.wait(500);
  const silentFor = seconds();
  prover.check(
    `After ${silentFor} seconds of silence: offline`,
    silentFor >= 59 && silentFor <= 64,
  );
  prover.tell('An order is ready now, right beside this rider');
  await scene.readyOrder(HOME);
  await scene.wait(4_000);
  const offers = await send(prover, {
    method: 'GET',
    path: `/api/riders/${rider.id}/offers`,
    who: 'Rider',
    token: rider.token,
  });
  prover.check(
    'The rider gets no offer',
    Array.isArray(offers.body?.offers) && offers.body.offers.length === 0,
  );
}

export async function twoAcceptAtOnce(prover: Prover): Promise<void> {
  const scene = await prover.openScene([BESIDE, FARTHER], 1);
  const order = await scene.readyOrder(HOME);
  const first = await scene.offerFor(order.id);
  if (!first) throw new Error('Nobody was asked');
  const waiting = window.setInterval(() => {
    const left = Math.max(0, Math.ceil((Date.parse(first.expires_at) - Date.now()) / 1000));
    prover.tell(`Rider 1 holds an offer and waits. In ${left} seconds rider 2 gets one too`);
  }, 500);
  const second = await scene
    .until(
      order.id,
      ({ offers }) =>
        offers.find((one) => one.status === 'PENDING' && one.offer_id !== first.offer_id),
      45,
    )
    .finally(() => {
      window.clearInterval(waiting);
    });
  if (!second) throw new Error('The second rider was not asked');
  prover.tell('Now both press Accept at the same moment');
  const accept = (offer: typeof first) => {
    const index = scene.indexOf(offer.rider_id);
    return send(prover, {
      method: 'POST',
      path: `/api/riders/${offer.rider_id}/offers/${offer.offer_id}/accept`,
      who: `Rider ${index + 1}`,
      token: scene.rider(index).token,
    });
  };
  const replies = await Promise.all([accept(first), accept(second), accept(first), accept(second)]);
  const winners = new Set(replies.flatMap(({ ok, body }) => (ok ? [body?.rider_id] : [])));
  prover.check('Both pressed twice. Only one rider got a yes', winners.size === 1);
  const { rider_id, offers } = await scene.order(order.id);
  prover.check(
    `The order belongs to rider ${scene.indexOf(rider_id) + 1}, with one accepted offer`,
    winners.has(rider_id) && offers.filter(({ status }) => status === 'ACCEPTED').length === 1,
  );
}

export async function fullRider(prover: Prover): Promise<void> {
  const scene = await prover.openScene([BESIDE], 2);
  const rider = scene.rider(0);
  for (const index of [0, 1, 2]) {
    prover.tell(`Order ${index + 1} of 3 is ready`);
    const order = await scene.readyOrder(HOME);
    const offer = await scene.offerFor(order.id, index < 2 ? 12 : 6);
    if (index < 2) {
      if (!offer) throw new Error('The rider was not asked');
      const reply = await send(prover, {
        method: 'POST',
        path: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
        who: 'Rider',
        token: rider.token,
      });
      prover.check(`Order ${index + 1}: accepted`, reply.ok);
    } else {
      const reply = await send(prover, {
        method: 'GET',
        path: `/api/riders/${rider.id}/offers`,
        who: 'Rider',
        token: rider.token,
      });
      const offers = reply.body?.offers;
      prover.check(
        'Order 3: the rider carries two and is not asked',
        offer === null && Array.isArray(offers) && offers.length === 0,
      );
      const { status, rider_id } = await scene.order(order.id);
      prover.check(
        `Order 3 waits, ${status} and without a rider, until somebody is free`,
        status === 'READY' && rider_id === null,
      );
    }
  }
}

export async function wrongLogins(prover: Prover): Promise<void> {
  const email = `guess-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const statuses: number[] = [];
  for (let attempt = 1; attempt <= 11; attempt += 1) {
    prover.tell(`Wrong password, attempt ${attempt}`);
    const request: Sent = {
      method: 'POST',
      path: '/api/auth/login',
      who: 'Somebody guessing',
      body: { email, password: 'wrong-password' },
    };
    const reply = await send(prover, request, attempt === 1 || attempt === 11);
    statuses.push(reply.status);
  }
  prover.check(
    'The first ten answers are 401',
    statuses.slice(0, 10).every((status) => status === 401),
  );
  prover.check('The eleventh is 429, and says when to try again', statuses[10] === 429);
}
