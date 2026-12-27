import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { acceptOffer, openOffers } from '../src/modules/dispatch/offers.service.js';
import { createActors } from '../src/modules/eval/eval.service.js';
import { Surges } from '../src/modules/dispatch/surge.js';
import { LocationStore } from '../src/modules/locations/location-store.js';
import { changeStatus } from '../src/modules/orders/orders.service.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import { AppError } from '../src/shared/errors.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './support/env.js';
import { silentLog, testDispatcher as anyDispatcher } from './support/helpers.js';
import { audit, NEAR, resetState } from './support/world.js';

// These tests call the transactions directly, with no worker running, so each one decides
// exactly what happens at the same moment. Two pools stand in for two separate processes.
const log = silentLog();
/** dispatch-races-surge.test.ts runs this same file again with surges on. */
const surgeOn = process.env.RACES_WITH_SURGE === 'true';
const testDispatcher: typeof anyDispatcher = (pool, store, options) =>
  anyDispatcher(pool, store, { surges: surgeOn ? new Surges(redis, 5) : null, ...options });
let db: Database;
let otherDb: Database;
let redis: Redis;
let locations: LocationStore;
let customer: string;
let restaurant: string;

beforeAll(() => {
  db = createDatabase(TEST_DATABASE_URL, log);
  otherDb = createDatabase(TEST_DATABASE_URL, log);
});
beforeEach(async () => {
  await resetState();
  redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
  locations = new LocationStore(redis, 5);
  const actors = await createActors(db, {
    riders: 0,
    restaurants: 1,
    customers: 1,
    near: NEAR,
    rider_capacity: 1,
  });
  [customer = ''] = actors.customers;
  [restaurant = ''] = actors.restaurants;
  return async () => {
    // Whatever a test did, the stored result must be free of contradictions.
    expect(await audit(db)).toEqual([]);
    await redis.quit();
  };
});
afterAll(async () => {
  await db.end();
  await otherDb.end();
});

/** Online riders, each 90 m further from the restaurant than the one before. */
async function addRiders(count: number, capacity: number): Promise<string[]> {
  const { riders } = await createActors(db, {
    riders: count,
    restaurants: 0,
    customers: 0,
    near: NEAR,
    rider_capacity: capacity,
  });
  for (const [index, id] of riders.entries()) {
    await locations.record(id, { lat: NEAR.lat + (index + 1) * 0.0008, lng: NEAR.lng });
  }
  return riders;
}

async function addReadyOrder(): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orders (customer_id, restaurant_id, status, items, total_paise, dropoff_lat,
                         dropoff_lng, idempotency_key, request_hash, paid_at, promised_at)
     VALUES ($1, $2, 'READY', '[{"name":"A","quantity":1,"price_paise":100}]', 100, 18.5, 73.8,
             $3, 'hash', now(), now() + interval '40 minutes') RETURNING id`,
    [customer, restaurant, randomUUID()],
  );
  return rows[0]?.id ?? '';
}
const addReadyOrders = (count: number) =>
  Promise.all(Array.from({ length: count }, () => addReadyOrder()));

const firstOffer = async (riderId: string) => {
  const [offer] = await openOffers(db, riderId);
  if (!offer) throw new Error('This rider has no open offer');
  return offer;
};
const expireOffers = () =>
  db.query(
    `UPDATE offers SET expires_at = created_at + interval '1 microsecond' WHERE status = 'PENDING'`,
  );
/** "accepted", or the error code of the refusal. Anything unexpected fails the test. */
async function tryAccept(pool: Database, riderId: string, offerId: string): Promise<string> {
  try {
    await acceptOffer(pool, riderId, offerId);
    return 'accepted';
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 409) return error.code;
    throw error;
  }
}
const count = (values: string[], wanted: string) =>
  values.filter((value) => value === wanted).length;
const riderRow = async (id: string) =>
  (await db.query<{ active_orders: number }>('SELECT active_orders FROM riders WHERE id = $1', [id]))
    .rows[0];
const orderRow = async (id: string) =>
  (
    await db.query<{ status: string; rider_id: string | null }>(
      'SELECT status, rider_id FROM orders WHERE id = $1',
      [id],
    )
  ).rows[0];

describe('one order, many accepts', () => {
  it('has exactly one winner when 50 riders accept at once', async () => {
    const riders = await addRiders(50, 2);
    const orderId = await addReadyOrder();
    const dispatcher = testDispatcher(db, locations);
    // Each rider is offered the order in turn. Only the last offer is still open.
    const offers: { riderId: string; offerId: string }[] = [];
    for (const riderId of riders) {
      await expireOffers();
      await dispatcher.dispatch(orderId);
      offers.push({ riderId, offerId: (await firstOffer(riderId)).offer_id });
    }

    const results = await Promise.all(
      offers.map(({ riderId, offerId }, index) =>
        tryAccept(index % 2 === 0 ? db : otherDb, riderId, offerId),
      ),
    );
    expect(count(results, 'accepted')).toBe(1);
    expect(count(results, 'OFFER_EXPIRED')).toBe(49);
    expect((await orderRow(orderId))?.rider_id).toBe(riders.at(-1));
  });

  it('has exactly one winner even if 50 offers were somehow open together', async () => {
    const riders = await addRiders(50, 2);
    const orderId = await addReadyOrder();
    // The unique index makes this impossible, so take it away to test the locks alone.
    await db.query('DROP INDEX offers_one_live_per_order');
    try {
      const { rows } = await db.query<{ id: string; rider_id: string }>(
        `INSERT INTO offers (order_id, rider_id, expires_at)
         SELECT $1, id, now() + interval '30 seconds' FROM unnest($2::uuid[]) AS id
         RETURNING id, rider_id`,
        [orderId, riders],
      );
      const results = await Promise.all(
        rows.map(({ id, rider_id }, index) =>
          tryAccept(index % 2 === 0 ? db : otherDb, rider_id, id),
        ),
      );
      expect(count(results, 'accepted')).toBe(1);
      expect(count(results, 'ORDER_NOT_AVAILABLE')).toBe(49);
    } finally {
      await db.query(`DELETE FROM offers WHERE status = 'PENDING'`);
      await db.query(`CREATE UNIQUE INDEX offers_one_live_per_order ON offers (order_id)
                      WHERE status IN ('PENDING', 'ACCEPTED')`);
      // This test broke the "one offer at a time" history on purpose, so tidy it for the audit.
      expect(await audit(db)).toEqual([]);
    }
  });

  it('counts once when the same rider sends the accept 50 times', async () => {
    const [rider = ''] = await addRiders(1, 2);
    await testDispatcher(db, locations).dispatch(await addReadyOrder());
    const { offer_id } = await firstOffer(rider);
    const results = await Promise.all(
      Array.from({ length: 50 }, () => tryAccept(db, rider, offer_id)),
    );
    expect(count(results, 'accepted')).toBe(50);
    expect(await riderRow(rider)).toEqual({ active_orders: 1 });
  });

  it("refuses another rider's offer", async () => {
    const [near = '', far = ''] = await addRiders(2, 2);
    await testDispatcher(db, locations).dispatch(await addReadyOrder());
    const { offer_id } = await firstOffer(near);
    expect(await tryAccept(db, far, offer_id)).toBe('OFFER_NOT_YOURS');
  });
});

describe('capacity', () => {
  it('offers a rider with capacity 2 only 2 of 30 orders dispatched at once', async () => {
    const [rider = ''] = await addRiders(1, 2);
    const orders = await addReadyOrders(30);
    const dispatchers = [testDispatcher(db, locations), testDispatcher(otherDb, locations)];
    await Promise.all(
      dispatchers.flatMap((dispatcher, half) =>
        orders.filter((_id, index) => index % 2 === half).map((id) => dispatcher.dispatch(id)),
      ),
    );
    expect(await openOffers(db, rider)).toHaveLength(2);
  });

  it('never goes over 2 when a rider accepts 20 orders at once', async () => {
    const [rider = ''] = await addRiders(1, 2);
    const orders = await addReadyOrders(20);
    // Dispatch would never make this many offers, so add them by hand to test accept alone.
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO offers (order_id, rider_id, expires_at)
       SELECT id, $1, now() + interval '30 seconds' FROM unnest($2::uuid[]) AS id RETURNING id`,
      [rider, orders],
    );
    const results = await Promise.all(
      rows.map(({ id }, index) => tryAccept(index % 2 === 0 ? db : otherDb, rider, id)),
    );
    expect(count(results, 'accepted')).toBe(2);
    expect(count(results, 'RIDER_FULL')).toBe(18);
    expect(await riderRow(rider)).toEqual({ active_orders: 2 });
    await db.query(`DELETE FROM offers WHERE status = 'PENDING'`);
  });

  it('counts pending offers, so a full rider is passed over for the next one', async () => {
    const [near = '', far = ''] = await addRiders(2, 1);
    const dispatcher = testDispatcher(db, locations);
    for (const id of await addReadyOrders(3)) await dispatcher.dispatch(id);
    expect(await openOffers(db, near)).toHaveLength(1);
    expect(await openOffers(db, far)).toHaveLength(1);
  });
});

describe('two workers on the same orders', () => {
  it('make one offer per order and never overfill a rider', async () => {
    const riders = await addRiders(20, 2);
    const orders = await addReadyOrders(60);
    const one = testDispatcher(db, locations);
    const two = testDispatcher(otherDb, locations);
    await Promise.all([
      one.sweep(),
      two.sweep(),
      ...orders.flatMap((id) => [one.dispatch(id), two.dispatch(id), one.dispatch(id)]),
    ]);

    const { rows } = await db.query('SELECT count(*)::int AS offers FROM offers');
    expect(rows).toEqual([{ offers: 40 }]); // 20 riders with 2 places each
    const accepts = await Promise.all(
      riders.map(async (rider) => {
        const offers = await openOffers(db, rider);
        expect(offers).toHaveLength(2);
        return Promise.all(offers.map((offer) => tryAccept(otherDb, rider, offer.offer_id)));
      }),
    );
    expect(count(accepts.flat(), 'accepted')).toBe(40);
  });
});

describe('locks', () => {
  it('are taken by an accept in the order: order, offer, rider', async () => {
    const [rider = ''] = await addRiders(1, 1);
    const orderId = await addReadyOrder();
    await testDispatcher(db, locations).dispatch(orderId);
    const { offer_id } = await firstOffer(rider);
    const rows = [
      ['orders', orderId],
      ['offers', offer_id],
      ['riders', rider],
    ] as const;

    const isLocked = async ([table, id]: (typeof rows)[number]) => {
      const { rowCount } = await otherDb.query(
        `SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE SKIP LOCKED`,
        [id],
      );
      return rowCount === 0;
    };

    // Hold each row in turn. The accept must be stuck there, holding only the rows before it.
    // Repeating the accept takes the same locks again, so one offer serves all three rounds.
    for (const [position, held] of rows.entries()) {
      const holder = await otherDb.connect();
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM ${held[0]} WHERE id = $1 FOR UPDATE`, [held[1]]);
      let finished = false;
      const accepting = tryAccept(db, rider, offer_id).finally(() => {
        finished = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(finished, `waits for ${held[0]}`).toBe(false);
      const others = rows.filter((row) => row !== held);
      const locked = await Promise.all(others.map(isLocked));
      expect(locked, `while waiting for ${held[0]}`).toEqual(
        others.map((row) => rows.indexOf(row) < position),
      );
      await holder.query('ROLLBACK');
      holder.release();
      expect(await accepting).toBe('accepted');
    }
  });

  it('are taken by a new offer in the order: order, rider', async () => {
    const [rider = ''] = await addRiders(1, 1);
    const orderId = await addReadyOrder();
    const holder = await otherDb.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM riders WHERE id = $1 FOR UPDATE', [rider]);
    const offering = testDispatcher(db, locations).dispatch(orderId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { rowCount } = await otherDb.query(
      'SELECT 1 FROM orders WHERE id = $1 FOR UPDATE SKIP LOCKED',
      [orderId],
    );
    expect(rowCount).toBe(0); // it already holds the order while it waits for the rider
    expect(await openOffers(db, rider)).toEqual([]);
    await holder.query('ROLLBACK');
    holder.release();
    expect(await offering).toMatchObject({ result: 'offered' });
  });
});

describe('accept and expiry', () => {
  it('ends in one valid way when both happen at the same moment', async () => {
    const riders = await addRiders(2, 20);
    const [near = '', far = ''] = riders;
    const outcomes = { accepted: 0, moved: 0 };
    for (let round = 0; round < 30; round += 1) {
      const orderId = await addReadyOrder();
      await testDispatcher(db, locations).dispatch(orderId);
      const rider = (await openOffers(db, near)).some((offer) => offer.order_id === orderId)
        ? near
        : far;
      const { rows } = await db.query<{ id: string }>(
        `UPDATE offers SET expires_at = clock_timestamp() + interval '12 milliseconds'
         WHERE order_id = $1 RETURNING id`,
        [orderId],
      );
      await new Promise((resolve) => setTimeout(resolve, 5 + (round % 12)));
      const [accepted] = await Promise.all([
        tryAccept(db, rider, rows[0]?.id ?? ''),
        testDispatcher(otherDb, locations).dispatch(orderId),
      ]);
      const order = await orderRow(orderId);
      if (accepted === 'accepted') {
        outcomes.accepted += 1;
        expect(order?.rider_id).toBe(rider);
      } else {
        outcomes.moved += 1;
        expect(accepted).toBe('OFFER_EXPIRED');
        expect(order?.rider_id).toBeNull();
      }
      // Leave nothing behind for the next round.
      await changeStatus(db, { id: restaurant, role: 'restaurant' }, orderId, 'CANCELLED');
    }
    // Both sides of the boundary must really have been hit.
    expect(outcomes.accepted).toBeGreaterThan(0);
    expect(outcomes.moved).toBeGreaterThan(0);
  });

  it('refuses an accept whose time runs out while it waits for the rider lock', async () => {
    const [rider = ''] = await addRiders(1, 1);
    const [first = '', second = ''] = await addReadyOrders(2);
    await testDispatcher(db, locations).dispatch(first);
    const { offer_id } = await firstOffer(rider);
    await db.query(`UPDATE offers SET expires_at = clock_timestamp() + interval '150 ms'`);

    // Another transaction holds the rider until after the offer has expired, and gives the
    // place to another order, exactly as dispatch would.
    const holder = await otherDb.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM riders WHERE id = $1 FOR UPDATE', [rider]);
    const accepting = tryAccept(db, rider, offer_id);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await holder.query(
      `INSERT INTO offers (order_id, rider_id, created_at, expires_at)
       VALUES ($1, $2, clock_timestamp(), clock_timestamp() + interval '30 seconds')`,
      [second, rider],
    );
    await holder.query('COMMIT');
    holder.release();

    expect(await accepting).toBe('OFFER_EXPIRED');
    expect(await riderRow(rider)).toEqual({ active_orders: 0 });
  });
});

describe('accept and cancel', () => {
  it('always end cancelled, with the slot free and no open offer', async () => {
    const [rider = ''] = await addRiders(1, 20);
    const results: string[] = [];
    for (let round = 0; round < 30; round += 1) {
      const orderId = await addReadyOrder();
      await testDispatcher(db, locations).dispatch(orderId);
      const { offer_id } = await firstOffer(rider);
      const cancel = () =>
        changeStatus(otherDb, { id: restaurant, role: 'restaurant' }, orderId, 'CANCELLED');
      const accept = async () => {
        results.push(await tryAccept(db, rider, offer_id));
      };
      await Promise.all(round % 2 === 0 ? [accept(), cancel()] : [cancel(), accept()]);

      expect((await orderRow(orderId))?.status).toBe('CANCELLED');
      expect(await riderRow(rider)).toEqual({ active_orders: 0 });
      expect(await openOffers(db, rider)).toEqual([]);
    }
    expect(count(results, 'accepted') + count(results, 'ORDER_NOT_AVAILABLE')).toBe(30);
  });
});

describe('choosing a rider', () => {
  it('goes to the nearest, then the next, then starts again', async () => {
    const riders = await addRiders(3, 1);
    const orderId = await addReadyOrder();
    const dispatcher = testDispatcher(db, locations);
    const asked: string[] = [];
    for (let turn = 0; turn < 7; turn += 1) {
      const outcome = await dispatcher.dispatch(orderId);
      if (outcome.result === 'offered') asked.push(outcome.riderId);
      await expireOffers();
    }
    expect(asked).toEqual([...riders, ...riders, riders[0]]);
  });

  it('gives a rider who has just arrived a turn before asking anyone again', async () => {
    const [first = ''] = await addRiders(1, 1);
    const orderId = await addReadyOrder();
    const dispatcher = testDispatcher(db, locations);
    await dispatcher.dispatch(orderId);
    await expireOffers();
    const { riders } = await createActors(db, {
      riders: 1,
      restaurants: 0,
      customers: 0,
      near: NEAR,
      rider_capacity: 1,
    });
    await locations.record(riders[0] ?? '', { lat: NEAR.lat + 0.03, lng: NEAR.lng });
    expect(await dispatcher.dispatch(orderId)).toMatchObject({ riderId: riders[0] });
    expect(first).not.toBe(riders[0]);
  });

  it('skips riders who are offline or outside the radius', async () => {
    const [near = '', away = '', online = ''] = await addRiders(3, 1);
    await locations.record(away, { lat: NEAR.lat + 0.5, lng: NEAR.lng });
    const later = new LocationStore(redis, 5, () => Date.now() + 61_000);
    await later.record(online, { lat: NEAR.lat + 0.01, lng: NEAR.lng });
    const outcome = await testDispatcher(db, later).dispatch(await addReadyOrder());
    expect(outcome).toMatchObject({ result: 'offered', riderId: online });
    expect(near).not.toBe(online);
  });
});

describe('the sweep', () => {
  it('offers to the oldest orders first when there is little room', async () => {
    await addRiders(1, 2);
    const orders = await addReadyOrders(5);
    for (const [index, id] of orders.entries()) {
      await db.query(
        `UPDATE orders SET status_changed_at = now() - make_interval(mins => $2) WHERE id = $1`,
        [id, index],
      );
    }
    await testDispatcher(db, locations).sweep();
    const { rows } = await db.query<{ order_id: string }>('SELECT order_id FROM offers');
    expect(rows.map((row) => row.order_id).sort()).toEqual([orders[3], orders[4]].sort());
  });

  it('closes an expired offer even when nobody is left to ask', async () => {
    const [rider = ''] = await addRiders(1, 1);
    await testDispatcher(db, locations).dispatch(await addReadyOrder());
    await expireOffers();
    expect(await openOffers(db, rider)).toEqual([]); // hidden at once, before anything closes it
    await redis.flushdb();
    await testDispatcher(db, locations).sweep();
    const { rows } = await db.query('SELECT status FROM offers');
    expect(rows).toEqual([{ status: 'EXPIRED' }]);
    expect(await openOffers(db, rider)).toEqual([]);
  });
});
