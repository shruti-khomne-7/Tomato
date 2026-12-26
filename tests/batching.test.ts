import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Candidate, chooseRider, goTogether } from '../src/modules/dispatch/batching.js';
import { acceptOffer, openOffers } from '../src/modules/dispatch/offers.service.js';
import { createActors } from '../src/modules/eval/eval.service.js';
import { LocationStore } from '../src/modules/locations/location-store.js';
import { changeStatus } from '../src/modules/orders/orders.service.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import type { Location } from '../src/shared/location.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './support/env.js';
import { silentLog, testDispatcher } from './support/helpers.js';
import { audit, NEAR, resetState } from './support/world.js';

/** A point this many km north and east of the restaurant. */
const at = (north: number, east = 0): Location => ({
  lat: NEAR.lat + north / 111.195,
  lng: NEAR.lng + east / (111.195 * Math.cos((NEAR.lat * Math.PI) / 180)),
});

describe('two customers on one trip', () => {
  it.each([
    ['neighbours', at(3), at(3.2), true],
    ['the second on the way to the first', at(3), at(2), true],
    ['the same address', at(3), at(3), true],
    ['too far apart', at(1), at(2.8), false],
    ['close to each other, but on opposite sides', at(0.7), at(-0.7), false],
    ['opposite sides, too far', at(1), at(-1), false],
  ])('%s', (_case, first, second, expected) => {
    expect(goTogether(NEAR, first, second)).toBe(expected);
    expect(goTogether(NEAR, second, first)).toBe(expected);
  });

  it('needs a small detour, not only a short distance between them', () => {
    // Both pairs live 1.4 km apart. Serving both adds 0.6 km for the first, 1.4 km for the second.
    expect(goTogether(NEAR, at(0.9), at(0.9, 1.4))).toBe(true);
    expect(goTogether(NEAR, at(0.75, -0.7), at(0.75, 0.7))).toBe(false);
  });
});

describe('who is asked', () => {
  const busy: Candidate = { id: 'busy', timesAsked: 0, load: 1, collectingFor: null };
  const idle: Candidate = { id: 'idle', timesAsked: 0, load: 0, collectingFor: null };
  const here: Candidate = { id: 'here', timesAsked: 0, load: 1, collectingFor: [at(3)] };
  const choose = (...candidates: Candidate[]) => chooseRider(candidates, NEAR, at(3.1));

  it.each([
    ['the nearest idle rider, always', [idle, here], 'idle', false],
    ['the nearest as usual, when an idle rider is nearer than the batch', [busy, idle, here], 'busy', false],
    ['the rider collecting here, before a busy one', [busy, here], 'here', true],
    ['the rider collecting here, before a farther idle one', [busy, here, idle], 'here', true],
    ['a rider not asked yet, before the batch', [busy, { ...here, timesAsked: 1 }], 'busy', false],
    ['nobody special when an offer is pending too', [busy, { ...here, load: 2 }], 'busy', false],
  ])('%s', (_case, candidates, id, batched) => {
    expect(choose(...candidates)).toEqual({ id, batched });
  });

  it('is nobody when nobody has room', () => {
    expect(choose()).toBeNull();
  });
});

describe('batching in the database', () => {
  let db: Database;
  let redis: Redis;
  let locations: LocationStore;
  let customer = '';
  let restaurants: string[] = [];
  beforeAll(() => {
    db = createDatabase(TEST_DATABASE_URL, silentLog());
  });
  afterAll(() => db.end());
  beforeEach(async () => {
    await resetState();
    redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    locations = new LocationStore(redis, 5);
    const actors = await createActors(db, {
      riders: 0,
      restaurants: 2,
      customers: 1,
      near: NEAR,
      rider_capacity: 1,
    });
    [customer = ''] = actors.customers;
    ({ restaurants } = actors);
    return async () => {
      expect(await audit(db)).toEqual([]);
      await redis.quit();
    };
  });

  async function riderAt(place: Location, capacity = 2): Promise<string> {
    const { riders } = await createActors(db, {
      riders: 1,
      restaurants: 0,
      customers: 0,
      near: NEAR,
      rider_capacity: capacity,
    });
    await locations.record(riders[0] ?? '', place);
    return riders[0] ?? '';
  }
  async function readyOrder(dropoff: Location, restaurant = 0): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO orders (customer_id, restaurant_id, status, items, total_paise, dropoff_lat,
                           dropoff_lng, idempotency_key, request_hash, paid_at, promised_at)
       VALUES ($1, $2, 'READY', '[{"name":"A","quantity":1,"price_paise":100}]', 100, $3, $4, $5,
               'hash', now(), now() + interval '40 minutes') RETURNING id`,
      [customer, restaurants[restaurant], dropoff.lat, dropoff.lng, randomUUID()],
    );
    return rows[0]?.id ?? '';
  }
  /** Gives the rider an order the normal way: offered while they are the only one, and accepted. */
  async function give(rider: string, dropoff: Location, restaurant = 0): Promise<string> {
    const orderId = await readyOrder(dropoff, restaurant);
    await db.query(
      `INSERT INTO offers (order_id, rider_id, created_at, expires_at)
       VALUES ($1, $2, clock_timestamp(), clock_timestamp() + interval '30 seconds')`,
      [orderId, rider],
    );
    const [offer] = await openOffers(db, rider);
    await acceptOffer(db, rider, offer?.offer_id ?? '');
    return orderId;
  }
  const dispatch = async (orderId: string, batching = true) =>
    testDispatcher(db, locations, { batching }).dispatch(orderId);

  it('prefers the rider already collecting here over a nearer one busy elsewhere', async () => {
    const elsewhere = await riderAt(at(0.1));
    const collecting = await riderAt(at(0.5));
    await give(elsewhere, at(-3), 1);
    await give(collecting, at(3));
    const order = await readyOrder(at(3.2));
    expect(await dispatch(order)).toMatchObject({ riderId: collecting, batched: true });
  });

  it('is only the nearest rule again when the flag is off', async () => {
    const elsewhere = await riderAt(at(0.1));
    const collecting = await riderAt(at(0.5));
    await give(elsewhere, at(-3), 1);
    await give(collecting, at(3));
    const order = await readyOrder(at(3.2));
    expect(await dispatch(order, false)).toMatchObject({ riderId: elsewhere, batched: false });
  });

  it('never passes over a nearer idle rider', async () => {
    const idle = await riderAt(at(0.4));
    const collecting = await riderAt(at(0.5));
    await give(collecting, at(3));
    const order = await readyOrder(at(3.2));
    expect(await dispatch(order)).toMatchObject({ riderId: idle, batched: false });
  });

  it('needs close drop-offs, the same restaurant, and food not collected yet', async () => {
    const elsewhere = await riderAt(at(0.1), 9);
    await give(elsewhere, at(-3), 1);
    const collecting = await riderAt(at(0.5), 9);
    const first = await give(collecting, at(3));

    expect(await dispatch(await readyOrder(at(-3)))).toMatchObject({ riderId: elsewhere });
    expect(await dispatch(await readyOrder(at(3), 1))).toMatchObject({ batched: false });
    await changeStatus(db, { id: collecting, role: 'rider' }, first, 'PICKED_UP');
    expect(await dispatch(await readyOrder(at(3)))).toMatchObject({ riderId: elsewhere });
  });

  it('does not batch for a rider who still has another offer to answer', async () => {
    const collecting = await riderAt(at(0.5), 3);
    await give(collecting, at(3));
    await dispatch(await readyOrder(at(-3), 1));
    expect(await openOffers(db, collecting)).toHaveLength(1);
    expect(await dispatch(await readyOrder(at(3)))).toMatchObject({ batched: false });
  });

  it('never goes over capacity', async () => {
    const elsewhere = await riderAt(at(0.1), 3);
    await give(elsewhere, at(-3), 1);
    const collecting = await riderAt(at(0.5), 2);
    await give(collecting, at(3));
    const orders = await Promise.all(Array.from({ length: 8 }, () => readyOrder(at(3.1))));
    await Promise.all(orders.map((order) => dispatch(order)));
    expect(await openOffers(db, collecting)).toHaveLength(1);
    expect(await openOffers(db, elsewhere)).toHaveLength(2);
  });
});
