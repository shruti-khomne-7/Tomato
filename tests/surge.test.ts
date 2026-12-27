import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import type { SurgeReport } from '../src/modules/dispatch/dispatch.schema.js';
import { acceptOffer, openOffers } from '../src/modules/dispatch/offers.service.js';
import { isSurge, surgeRadiusKm, Surges } from '../src/modules/dispatch/surge.js';
import { createActors } from '../src/modules/eval/eval.service.js';
import { LocationStore } from '../src/modules/locations/location-store.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import { AppError } from '../src/shared/errors.js';
import type { Location } from '../src/shared/location.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './support/env.js';
import { expectError, silentLog, testDispatcher } from './support/helpers.js';
import { type Actor, audit, NEAR, resetState, World } from './support/world.js';

describe('the rules', () => {
  it.each([
    [4, 0, false],
    [5, 0, true],
    [5, 4, true],
    [5, 5, false],
    [20, 30, false],
    [31, 30, true],
  ])('%i waiting orders and %i free places: %s', (waiting, places, expected) => {
    expect(isSurge(waiting, places)).toBe(expected);
  });

  it.each([
    [0, 6],
    [9_999, 6],
    [10_000, 7],
    [20_000, 8],
    [3_600_000, 8],
    [-5_000, 6], // the clocks of two servers may differ a little
  ])('after %i ms the radius is %i km', (elapsed, km) => {
    expect(surgeRadiusKm(5, 1_000_000, 1_000_000 + elapsed)).toBe(km);
  });

  it('never makes a radius smaller that was already wider', () => {
    expect(surgeRadiusKm(12, 0, 60_000)).toBe(12);
  });
});

describe('surges in the database', () => {
  const log = silentLog();
  let db: Database;
  let otherDb: Database;
  let redis: Redis;
  let locations: LocationStore;
  let customer = '';
  let clock = 0;
  /** What the dispatcher logged. */
  let logged: { msg: string; waiting?: number }[] = [];
  const surges = () => new Surges(redis, 5, () => clock);

  beforeAll(() => {
    db = createDatabase(TEST_DATABASE_URL, log);
    otherDb = createDatabase(TEST_DATABASE_URL, log);
  });
  afterAll(async () => {
    await db.end();
    await otherDb.end();
  });
  beforeEach(async () => {
    await resetState();
    clock = Date.now();
    logged = [];
    redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    locations = new LocationStore(redis, 5);
    [customer = ''] = (await actors({ customers: 1 })).customers;
    return async () => {
      expect(await audit(db)).toEqual([]);
      await redis.quit();
    };
  });

  const actors = (wanted: object, capacity = 1, near = NEAR) =>
    createActors(db, {
      riders: 0,
      restaurants: 0,
      customers: 0,
      near,
      rider_capacity: capacity,
      ...wanted,
    });
  /** A point this many km north of the restaurant. */
  const north = (km: number): Location => ({ lat: NEAR.lat + km / 111.195, lng: NEAR.lng });
  async function riderAt(km: number, capacity = 1): Promise<string> {
    const [id = ''] = (await actors({ riders: 1 }, capacity)).riders;
    await locations.record(id, north(km));
    return id;
  }
  const restaurantAt = async (km: number) =>
    (await actors({ restaurants: 1 }, 1, north(km))).restaurants[0] ?? '';

  /** READY orders, the first of which has waited longest. */
  async function waiting(count: number, restaurant?: string, dropoff = NEAR): Promise<string[]> {
    const from = restaurant ?? (await restaurantAt(0));
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO orders (customer_id, restaurant_id, status, items, total_paise, dropoff_lat,
                             dropoff_lng, idempotency_key, request_hash, paid_at, promised_at)
         VALUES ($1, $2, 'READY', '[{"name":"A","quantity":1,"price_paise":100}]', 100, $3, $4,
                 $5, 'hash', now(), now() + interval '40 minutes') RETURNING id`,
        [customer, from, dropoff.lat, dropoff.lng, randomUUID()],
      );
      ids.push(rows[0]?.id ?? '');
    }
    return ids;
  }
  const offeredTo = async (rider: string) =>
    (await openOffers(db, rider)).map((offer) => offer.order_id);

  function dispatcher(on = true, pool = db) {
    const lines = new PassThrough();
    lines.on('data', (line: Buffer) => logged.push(JSON.parse(line.toString()) as { msg: string }));
    return testDispatcher(pool, locations, {
      surges: on ? surges() : null,
      log: createApp('info', lines).log,
    });
  }
  const surgeLines = () => logged.map(({ msg }) => msg).filter((msg) => msg.startsWith('surge'));

  it('starts at 5 waiting orders, ends when the queue is empty, and then all is normal', async () => {
    await waiting(5);
    await dispatcher().sweep();
    expect(await surges().active()).toEqual([{ place: NEAR, startedAt: clock, radiusKm: 6 }]);
    expect(logged).toContainEqual(expect.objectContaining({ msg: 'surge started', waiting: 5 }));

    const far = await riderAt(6 - 0.1, 4);
    await dispatcher().sweep();
    expect(await offeredTo(far)).toHaveLength(4);
    expect(await surges().active()).toHaveLength(1); // one order still waits
    await riderAt(1);
    await dispatcher().sweep();
    expect(await surges().active()).toEqual([]);
    expect(surgeLines()).toEqual(['surge started', 'surge ended']);

    // Back to normal: the far rider is not asked for the next order.
    const free = await riderAt(5.9);
    const [next = ''] = await waiting(1);
    expect(await dispatcher().dispatch(next)).toEqual({ result: 'no-rider' });
    await dispatcher().sweep();
    expect(await offeredTo(free)).toEqual([]);
  });

  it('does not start with 4 orders, so nobody outside 5 km is asked', async () => {
    const far = await riderAt(5.5, 9);
    const near = await riderAt(4.5);
    const orders = await waiting(4);
    await dispatcher().sweep();
    expect(await surges().active()).toEqual([]);
    expect(await offeredTo(near)).toEqual([orders[0]]);
    expect(await offeredTo(far)).toEqual([]);
    expect(surgeLines()).toEqual([]);
  });

  it('does not start when the riders nearby can take every order', async () => {
    const far = await riderAt(5.5, 9);
    const near = await riderAt(1, 6);
    await waiting(6);
    await dispatcher().sweep();
    expect(await offeredTo(near)).toHaveLength(6);
    expect(await offeredTo(far)).toEqual([]);
    expect(surgeLines()).toEqual([]);
  });

  it('widens the radius only where the surge is', async () => {
    await waiting(4);
    const farAway = await restaurantAt(20);
    await waiting(6, farAway);
    const nearQuiet = await riderAt(-5.5, 9);
    const nearSurge = await riderAt(25.5, 2);
    await dispatcher().sweep();
    expect((await surges().active()).map(({ place }) => place)).toEqual([north(20)]);
    expect(await offeredTo(nearSurge)).toHaveLength(2);
    expect(await offeredTo(nearQuiet)).toEqual([]);
  });

  it('counts orders of restaurants nearby, not of those far away', async () => {
    await waiting(3);
    await waiting(3, await restaurantAt(20));
    await dispatcher().sweep();
    expect(await surges().active()).toEqual([]);
    await waiting(2, await restaurantAt(3));
    await dispatcher().sweep();
    const places = (await surges().active()).map(({ place }) => place);
    expect(places).toHaveLength(2);
    expect(places).toEqual(expect.arrayContaining([NEAR, north(3)]));
  });

  it('serves the longest-waiting orders first, even when a newer one asks', async () => {
    const orders = await waiting(7);
    await dispatcher().sweep();
    const rider = await riderAt(1, 2);
    expect(await dispatcher().dispatch(orders[6] ?? '')).toEqual({ result: 'took-its-turn' });
    expect((await offeredTo(rider)).sort()).toEqual([orders[0], orders[1]].sort());
  });

  it('asks riders up to 6, 7 and 8 km away in steps, and one at 9 km never', async () => {
    await waiting(9);
    const [at4, at6, at7, at8, at9] = [
      await riderAt(4),
      await riderAt(5.95),
      await riderAt(6.95),
      await riderAt(7.95),
      await riderAt(9),
    ];
    const asked = async () => {
      await dispatcher().sweep();
      const riders = [at4, at6, at7, at8, at9];
      return Promise.all(riders.map(async (rider) => (await offeredTo(rider)).length));
    };
    expect(await asked()).toEqual([1, 1, 0, 0, 0]);
    clock += 9_000;
    expect(await asked()).toEqual([1, 1, 0, 0, 0]);
    clock += 1_000;
    expect(await asked()).toEqual([1, 1, 1, 0, 0]);
    clock += 10_000;
    expect(await asked()).toEqual([1, 1, 1, 1, 0]);
    clock += 3_600_000;
    expect(await asked()).toEqual([1, 1, 1, 1, 0]);
  });

  it('still prefers the nearest rider', async () => {
    const far = await riderAt(5.5, 9);
    const near = await riderAt(0.5, 2);
    const orders = await waiting(6);
    await dispatcher().sweep();
    expect(await offeredTo(near)).toEqual([orders[0], orders[1]]);
    expect(await offeredTo(far)).toEqual(orders.slice(2));
  });

  it('keeps batching: a rider collecting here goes before a nearer one busy elsewhere', async () => {
    const here = await restaurantAt(0);
    const accept = async (rider: string, order: string) => {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO offers (order_id, rider_id, created_at, expires_at)
         VALUES ($1, $2, clock_timestamp(), clock_timestamp() + interval '30 seconds') RETURNING id`,
        [order, rider],
      );
      await acceptOffer(db, rider, rows[0]?.id ?? '');
    };
    const elsewhere = await riderAt(0.2, 2);
    const collecting = await riderAt(5.5, 2); // outside the normal radius
    await accept(elsewhere, (await waiting(1, await restaurantAt(1), north(-3)))[0] ?? '');
    await accept(collecting, (await waiting(1, here, north(3)))[0] ?? '');

    const orders = await waiting(6, here, north(3.1));
    await dispatcher().sweep();
    expect(surgeLines()).toEqual(['surge started']);
    expect(await offeredTo(collecting)).toEqual([orders[0]]);
    expect(await offeredTo(elsewhere)).toEqual([orders[1]]);
    expect(logged).toContainEqual(
      expect.objectContaining({ orderId: orders[0], riderId: collecting, batched: true }),
    );
  });

  it('changes neither the 30 seconds nor the capacity', async () => {
    const rider = await riderAt(5.5, 2);
    await waiting(8);
    await Promise.all([dispatcher().sweep(), dispatcher(true, otherDb).sweep()]);
    expect(await offeredTo(rider)).toHaveLength(2);
    const { rows } = await db.query<{ seconds: number }>(
      `SELECT DISTINCT round(extract(epoch FROM expires_at - created_at))::int AS seconds FROM offers`,
    );
    expect(rows).toEqual([{ seconds: 30 }]);
  });

  it('does nothing when it is switched off', async () => {
    const far = await riderAt(5.5, 9);
    await waiting(9);
    await dispatcher(false).sweep();
    expect(await offeredTo(far)).toEqual([]);
    expect(await surges().active()).toEqual([]);
  });

  it('is started and ended once by two servers, and comes back after Redis lost it', async () => {
    const orders = await waiting(6);
    await Promise.all([dispatcher().sweep(), dispatcher(true, otherDb).sweep()]);
    expect(surgeLines()).toEqual(['surge started']);
    await redis.flushdb();
    await dispatcher().sweep();
    expect(await surges().active()).toHaveLength(1);

    logged = [];
    await db.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = ANY($1::uuid[])`, [orders]);
    await Promise.all([dispatcher().sweep(), dispatcher(true, otherDb).sweep()]);
    expect(surgeLines()).toEqual(['surge ended']);
  });

  it('stays safe while many jobs, sweeps and accepts run at the same moment', async () => {
    const riders: string[] = [];
    for (let index = 0; index < 20; index += 1) riders.push(await riderAt(0.35 * (index + 1), 2));
    const orders = await waiting(60);
    await dispatcher().sweep();
    clock += 20_000;
    const taken: string[] = [];
    const acceptAll = async () => {
      for (const rider of riders) {
        for (const { offer_id, order_id } of await openOffers(otherDb, rider)) {
          try {
            await acceptOffer(otherDb, rider, offer_id);
            taken.push(order_id);
          } catch (error) {
            // Another copy of this loop may have accepted it first, which is no error.
            if (!(error instanceof AppError)) throw error;
          }
        }
      }
    };
    const one = dispatcher();
    const two = dispatcher(true, otherDb);
    for (let round = 0; round < 3; round += 1) {
      await Promise.all([
        one.sweep(),
        two.sweep(),
        acceptAll(),
        ...orders.slice(0, 15).flatMap((id) => [one.dispatch(id), two.dispatch(id)]),
      ]);
    }
    await acceptAll();
    const { rows } = await db.query<{ active_orders: number }>('SELECT active_orders FROM riders');
    expect(rows).toEqual(Array.from({ length: 20 }, () => ({ active_orders: 2 })));
    // The 40 places went to the 40 orders that had waited longest, one rider each.
    expect(new Set(taken)).toEqual(new Set(orders.slice(0, 40)));
  });
});

describe('a surge through the API', () => {
  let world: World;
  afterEach(async () => {
    expect(await audit(world.db)).toEqual([]);
    await world.stop();
  });
  const read = (as: Actor) =>
    world.server.app.inject({
      url: '/api/admin/surge',
      headers: { authorization: `Bearer ${as.token}` },
    });
  const report = async () => (await read(world.admin)).json<SurgeReport>();

  it('is found by the worker, shown to admins only, and ends by itself', async () => {
    world = await World.start();
    expect(await report()).toEqual({ enabled: true, active: false, surges: [] });
    await world.ping(world.rider, 5.9);
    const [first] = [await world.readyOrder()];
    await new Promise((resolve) => setTimeout(resolve, 3_500)); // more than one sweep
    expect(await world.offers(world.rider)).toEqual([]);

    await world.db.query('UPDATE riders SET capacity = 5');
    for (let index = 1; index < 6; index += 1) await world.readyOrder();
    await vi.waitFor(async () => {
      const offers = await world.offers(world.rider);
      expect(offers).toHaveLength(5);
      expect(offers[0]?.order_id).toBe(first.id);
    }, 8_000);
    const { surges, ...state } = await report();
    expect(state).toEqual({ enabled: true, active: true });
    expect(surges).toMatchObject([
      { restaurant_location: NEAR, waiting_orders: 1, free_places_nearby: 0 },
    ]);
    expect([6, 7]).toContain(surges[0]?.radius_km);

    expectError(await read(world.customer), 403, 'FORBIDDEN');
    expectError(await read({ id: '', token: 'bad' }), 401, 'UNAUTHENTICATED');

    await world.ping(world.otherRider, 1);
    await vi.waitFor(async () => {
      expect(await report()).toEqual({ enabled: true, active: false, surges: [] });
    }, 8_000);
  });

  it('is shown as switched off', async () => {
    world = await World.start({ surgeEnabled: false });
    expect(await report()).toEqual({ enabled: false, active: false, surges: [] });
  });
});
