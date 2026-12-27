import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { registerTokens, requireRole } from '../src/modules/auth/tokens.js';
import { placeNumber, Visits } from '../src/modules/demo/visits.js';
import type { Cast, PaymentEvidence, RushState, VisitState } from '../src/modules/demo/visits.schema.js';
import type { Order, TrackedOrder } from '../src/modules/orders/orders.schema.js';
import type { LateOrders } from '../src/modules/support/late-orders.js';
import { distanceKm } from '../src/modules/tracking/eta.js';
import { LocationStore } from '../src/modules/locations/location-store.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_REDIS_URL } from './support/env.js';
import { expectError, type Injected, silentLog, testConfig } from './support/helpers.js';
import { audit, World } from './support/world.js';

interface Visit {
  key: string;
  cast: Cast;
}
let world: World;
beforeEach(async () => {
  world = await World.start();
});
afterEach(() => world.stop());

type Method = 'GET' | 'POST' | 'DELETE';
const call = (method: Method, url: string, token?: string, payload?: object): Promise<Injected> =>
  world.server.app.inject({
    method,
    url,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    ...(payload && { payload }),
  });
const newVisit = async () => (await call('POST', '/api/demo/visits')).json<Visit>();
const stateOf = async ({ key }: Visit) =>
  (await call('GET', '/api/demo/visit', key)).json<VisitState>();
const pay = (key: string, order_id: string, kind?: string) =>
  call('POST', '/api/demo/visit/payments', key, { order_id, ...(kind && { kind }) });
const place = async ({ cast }: Visit) =>
  (
    await world.place(
      {
        restaurant_id: cast.restaurant.id,
        delivery: { ...cast.restaurant_location, lat: cast.restaurant_location.lat + 0.02 },
      },
      { as: cast.customer },
    )
  ).json<Order>();

describe('a visit', () => {
  it('has sample users that work with the real API, and lists only its own orders', async () => {
    const mine = await newVisit();
    const other = await newVisit();
    const order = await place(mine);
    await world.newOrder();

    expect((await pay(mine.key, order.id)).json<PaymentEvidence>().response.status).toBe(200);
    for (const status of ['ACCEPTED', 'READY']) {
      const reply = await world.setStatus(order.id, status, mine.cast.restaurant);
      expect(reply.statusCode).toBe(200);
    }
    const state = await stateOf(mine);
    expect(state.orders).toHaveLength(1);
    expect(state.orders[0]).toMatchObject({ id: order.id, status: 'READY', paid: true, total: 209 });
    expect(state.orders[0]?.history.map(({ status }) => status)).toEqual([
      'PLACED',
      'ACCEPTED',
      'READY',
    ]);
    expect(state.riders).toHaveLength(3);
    expect((await stateOf(other)).orders).toEqual([]);
  });

  it('has three restaurants of its own, each with a token that works for its orders only', async () => {
    const { cast } = await newVisit();
    expect(cast.restaurants).toHaveLength(3);
    expect(cast.restaurants[0]).toMatchObject({ ...cast.restaurant, location: cast.restaurant_location });
    expect(new Set(cast.restaurants.map(({ id }) => id)).size).toBe(3);
    const [first, second, third] = cast.restaurants;
    if (!first || !second || !third) throw new Error('A restaurant is missing');
    for (const { location } of [second, third]) {
      const km = distanceKm(first.location, location);
      expect(km).toBeGreaterThan(1);
      expect(km).toBeLessThan(5);
    }
    const reply = await world.place({ restaurant_id: second.id }, { as: cast.customer });
    const order = reply.json<Order>();
    expect(order).toMatchObject({ restaurant_id: second.id });
    const located = await world.server.app.inject({
      url: `/api/orders/${order.id}`,
      headers: { authorization: `Bearer ${cast.customer.token}` },
    });
    expect(distanceKm(located.json<TrackedOrder>().restaurant_location, second.location)).toBeLessThan(0.001);
    expectError(await world.setStatus(order.id, 'CANCELLED', third), 403, 'FORBIDDEN');
    expect((await world.setStatus(order.id, 'CANCELLED', second)).statusCode).toBe(200);
  });

  it('never hands out an admin token, and its key opens nothing else', async () => {
    const { key, cast } = await newVisit();
    for (const { token } of [cast.customer, cast.restaurant, ...cast.riders]) {
      expectError(await call('GET', '/api/admin/late-orders', token), 403, 'FORBIDDEN');
    }
    expectError(await call('GET', '/api/admin/late-orders', key), 401, 'UNAUTHENTICATED');
    expectError(await call('GET', '/api/demo/visit'), 401, 'UNAUTHENTICATED');
    expectError(await call('GET', '/api/demo/visit', 'guess'), 404, 'VISIT_ENDED');
    expectError(await call('GET', '/api/demo/visit', cast.customer.token), 404, 'VISIT_ENDED');
  });

  it('reports only its own late orders, with the same reasons as the real report', async () => {
    const mine = await newVisit();
    const order = await place(mine);
    const contest = await world.newOrder();
    await world.db.query(
      `UPDATE orders SET created_at = now() - interval '1 hour',
                         promised_at = now() - interval '20 minutes'`,
    );
    const report = (await call('GET', '/api/demo/visit/late-orders', mine.key)).json<LateOrders>();
    expect(report.orders.map(({ order_id }) => order_id)).toEqual([order.id]);
    expect(report).toMatchObject({ total: 1, counts: { PAYMENT_PENDING: 1, KITCHEN_SLOW: 0 } });
    const all = (await call('GET', '/api/admin/late-orders', world.admin.token)).json<LateOrders>();
    expect(all.orders.map(({ order_id }) => order_id).sort()).toEqual([order.id, contest.id].sort());
    expect(all.orders.find(({ order_id }) => order_id === order.id)?.reason).toBe('PAYMENT_PENDING');
    const wrongKey = await call('GET', '/api/demo/visit/late-orders', mine.cast.customer.token);
    expectError(wrongKey, 404, 'VISIT_ENDED');
  });

  it('signs payments for its own orders only, and never shows the secret', async () => {
    const mine = await newVisit();
    const theirs = await place(await newVisit());
    const contest = await world.newOrder();
    expectError(await pay(mine.key, theirs.id), 404, 'ORDER_NOT_FOUND');
    expectError(await pay(mine.key, contest.id), 404, 'ORDER_NOT_FOUND');

    const order = await place(mine);
    const paid = async (kind?: string) => {
      const reply = await pay(mine.key, order.id, kind);
      expect(reply.body).not.toContain(testConfig().paymentWebhookSecret);
      return reply.json<PaymentEvidence>().response.status;
    };
    expect(await paid('forged')).toBe(401);
    expect(await paid('old')).toBe(401);
    expect((await stateOf(mine)).orders[0]?.paid).toBe(false);
    expect(await paid()).toBe(200);
    expect(await paid()).toBe(200);
    const { rows } = await world.db.query('SELECT 1 FROM payments WHERE order_id = $1', [order.id]);
    expect(rows).toHaveLength(1);
  });

  it('shows surges of its own restaurants only, and never the token it reads them with', async () => {
    const mine = await newVisit();
    const theirs = await newVisit();
    const { app } = world.server;
    const url = '/api/admin/surge';
    const reply = await call('GET', '/api/demo/visit/surge', mine.key);
    expect(reply.json()).toEqual({ available: app.hasRoute({ method: 'GET', url }), surges: [] });
    expectError(await call('GET', '/api/demo/visit/surge', mine.cast.customer.token), 404, 'VISIT_ENDED');

    // The real report comes with the surge feature. This one has the same shape.
    const second = mine.cast.restaurants[1];
    if (!second) throw new Error('A restaurant is missing');
    const details = { started_at: '2026-12-27T14:30:00.000Z', radius_km: 7, waiting_orders: 9 };
    const surges = [second.location, theirs.cast.restaurant_location].map((restaurant_location) => ({
      restaurant_location,
      ...details,
      free_places_nearby: 0,
    }));
    const other = createApp('silent');
    await registerTokens(other, testConfig().jwtSecret);
    other.get(url, { onRequest: requireRole('admin') }, () => ({ enabled: true, active: true, surges }));
    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    const locations = new LocationStore(redis, 5);
    const visits = new Visits({ app: other, db: world.db, locations, webhookSecret: 'unused' });
    expect(await visits.surge(await visits.open(mine.key))).toEqual({
      available: true,
      surges: [{ restaurant_id: second.id, ...details }],
    });
    await other.close();
    await redis.quit();
  });

  it('is out of reach of every other visit and of contest riders', () => {
    const places = Array.from({ length: 300 }, (_, index) => placeNumber(index));
    for (const [index, here] of places.entries()) {
      for (const there of places.slice(index + 1)) {
        expect(distanceKm(here, there)).toBeGreaterThan(40);
      }
    }
    const seen = new Set(Array.from({ length: 3000 }, (_, index) => JSON.stringify(placeNumber(index))));
    expect(seen.size).toBe(3000);
  });

  it('leaves nothing behind when it ends, not even for a delivered order', async () => {
    const before = await countRows();
    const visit = await newVisit();
    const [rider] = visit.cast.riders;
    if (!rider) throw new Error('No rider');
    const { lat, lng } = visit.cast.restaurant_location;
    await call('POST', `/api/riders/${rider.id}/location`, rider.token, { lat, lng });
    const orders = [await place(visit), await place(visit)];
    for (const { id } of orders) {
      await pay(visit.key, id);
      await world.setStatus(id, 'ACCEPTED', visit.cast.restaurant);
      await world.setStatus(id, 'READY', visit.cast.restaurant);
    }
    await expect
      .poll(async () => (await world.offers(rider)).length, { timeout: 5_000 })
      .toBe(2);
    const [offer] = await world.offers(rider);
    await world.accept(rider, offer?.offer_id ?? '');

    expect((await call('DELETE', '/api/demo/visit', visit.key)).statusCode).toBe(204);
    expect(await countRows()).toEqual(before);
    expectError(await call('GET', '/api/demo/visit', visit.key), 404, 'VISIT_ENDED');
    expect(await audit(world.db)).toEqual([]);
  });

  it('ends by itself when nobody looks at it, or after three hours', async () => {
    const [idle, long, fresh] = [await newVisit(), await newVisit(), await newVisit()];
    const age = (visit: Visit, column: string, minutes: number) =>
      world.db.query(
        `UPDATE demo_visits SET ${column} = now() - make_interval(mins => $2)
         WHERE id = (SELECT visit_id FROM demo_users WHERE user_id = $1)`,
        [visit.cast.customer.id, minutes],
      );
    await age(idle, 'last_seen_at', 31);
    await age(long, 'started_at', 181);
    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    const visits = new Visits({
      app: world.server.app,
      db: world.db,
      locations: new LocationStore(redis, 5),
      webhookSecret: 'unused',
    });
    expect(await visits.sweep()).toBe(2);
    expect((await stateOf(fresh)).orders).toEqual([]);
    await redis.quit();
  });

  it('stays open while somebody looks at it', async () => {
    const visit = await newVisit();
    await world.db.query(`UPDATE demo_visits SET last_seen_at = now() - interval '29 minutes'`);
    await stateOf(visit);
    const { rows } = await world.db.query(
      `SELECT 1 FROM demo_visits WHERE last_seen_at > now() - interval '1 minute'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('is refused when 60 are open, and limited per address', async () => {
    await world.db.query(
      `INSERT INTO demo_visits (key_hash) SELECT 'x' || n FROM generate_series(1, 60) AS n`,
    );
    expectError(await call('POST', '/api/demo/visits'), 429, 'RATE_LIMITED');
    await world.db.query('DELETE FROM demo_visits');
    const codes = new Set<number>();
    for (let index = 0; index < 20; index += 1) {
      codes.add((await call('POST', '/api/demo/visits')).statusCode);
    }
    expect([...codes].sort()).toEqual([201, 429]);
  });

  it('plays a rush of 30 orders without a double assignment', { timeout: 100_000 }, async () => {
    const visit = await newVisit();
    const rush = async () =>
      (await call('GET', '/api/demo/visit/rush', visit.key)).json<RushState>();
    expectError(await call('GET', '/api/demo/visit/rush', visit.key), 404, 'NO_RUSH');
    expect((await call('POST', '/api/demo/visit/rush', visit.key)).statusCode).toBe(202);
    expectError(await call('POST', '/api/demo/visit/rush', visit.key), 409, 'RUSH_RUNNING');

    await expect.poll(async () => (await rush()).phase, { timeout: 90_000 }).not.toBe('running');
    expect(await rush()).toMatchObject({
      phase: 'done',
      placed: 30,
      delivered: 30,
      double_assignments: 0,
      riders_over_capacity: 0,
    });
    expect((await stateOf(visit)).orders).toEqual([]);
    expect(await audit(world.db)).toEqual([]);
  });

  it('runs two rushes at most, and ends them with their visit', async () => {
    const visits = [await newVisit(), await newVisit(), await newVisit()];
    const codes: number[] = [];
    for (const { key } of visits) {
      codes.push((await call('POST', '/api/demo/visit/rush', key)).statusCode);
    }
    expect(codes).toEqual([202, 202, 429]);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    for (const { key } of visits) await call('DELETE', '/api/demo/visit', key);
    expect(await countRows()).toMatchObject({ orders: 0, demo_users: 0, demo_visits: 0 });
  });

  it('brings fresh users for a demo, up to a limit', async () => {
    const visit = await newVisit();
    const cast = (payload: object) => call('POST', '/api/demo/visit/casts', visit.key, payload);
    const extra = (await cast({ riders: 1, capacity: 1 })).json<Cast>();
    expect(extra.riders).toHaveLength(1);
    expect(distanceKm(extra.restaurant_location, visit.cast.restaurant_location)).toBeGreaterThan(40);
    expectError(await cast({ riders: 50 }), 400, 'VALIDATION_ERROR');
    await world.db.query('UPDATE demo_visits SET casts = 60');
    expectError(await cast({}), 409, 'VISIT_FULL');
  });
});

/** Every table a visit writes to. */
async function countRows(): Promise<unknown> {
  const tables = ['users', 'riders', 'restaurants', 'orders', 'order_events', 'offers', 'payments'];
  const counts = ['webhook_events', 'demo_visits', 'demo_users', ...tables].map(
    (table) => `(SELECT count(*)::int FROM ${table}) AS ${table}`,
  );
  const { rows } = await world.db.query(`SELECT ${counts.join(', ')}`);
  return rows[0];
}
