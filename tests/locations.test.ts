import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, registerRoutes } from '../src/app.js';
import { type Role, signToken } from '../src/modules/auth/tokens.js';
import { createActors } from '../src/modules/eval/eval.service.js';
import {
  type LocationPing,
  LocationStore,
  riderChannel,
} from '../src/modules/locations/location-store.js';
import type { RiderStatus } from '../src/modules/locations/locations.schema.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import { migrate } from '../src/shared/migrate.js';
import { connectRedis } from '../src/shared/redis.js';
import { startWorker } from '../src/worker/worker.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './support/env.js';
import { expectError, silentLog, testAssistant, testConfig, testDispatcher, testTracking } from './support/helpers.js';

const RESTAURANT = { lat: 18.52, lng: 73.85 };
/** A point this far north of the restaurant. One degree of latitude is 111.19 km. */
const northBy = (km: number) => ({ lat: RESTAURANT.lat + km / 111.195, lng: RESTAURANT.lng });

const log = silentLog();
let redis: Redis;
let db: Database;

// The store reads the time from here, so a test can move an hour ahead without waiting.
let clock: number;
const seconds = (count: number) => {
  clock += count * 1000;
};
let store: LocationStore;

beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
  db = createDatabase(TEST_DATABASE_URL, log);
  await migrate(db);
  store = new LocationStore(redis, 5, () => clock);
});
beforeEach(async () => {
  await redis.flushdb();
  clock = Date.parse('2026-12-26T09:00:00Z');
});
afterAll(async () => {
  await redis.flushdb();
  await redis.quit();
  await db.end();
});

const nearestIds = async (limit = 10) =>
  (await store.findNearest(RESTAURANT, { limit })).map((rider) => rider.riderId);

describe('going offline', () => {
  it.each([
    [59, true],
    [59.999, true],
    [60, false],
    [61, false],
  ])('after %d seconds of silence, online is %s', async (silence, online) => {
    await store.record('imran', RESTAURANT);
    seconds(silence);
    expect((await store.presence('imran')).online).toBe(online);
    expect(await nearestIds()).toEqual(online ? ['imran'] : []);
  });

  it('is undone by a new ping, at the new position', async () => {
    await store.record('imran', northBy(1));
    seconds(61);
    expect(await nearestIds()).toEqual([]);

    await store.record('imran', northBy(2));
    expect((await store.presence('imran')).online).toBe(true);
    const [found] = await store.findNearest(RESTAURANT, { limit: 10 });
    expect(found?.riderId).toBe('imran');
    expect(found?.distanceKm).toBeCloseTo(2, 2);
  });

  it('keeps the last known position after the rider leaves the search', async () => {
    const { ping } = await store.record('imran', northBy(1));
    seconds(3600);
    await store.removeSilentRiders();
    expect(await store.presence('imran')).toEqual({ online: false, lastPing: ping });
  });

  it('knows nothing about a rider who never sent a ping', async () => {
    expect(await store.presence('nobody')).toEqual({ online: false, lastPing: null });
  });
});

describe('nearest search', () => {
  it('finds the one online rider behind 2,500 closer riders who went silent', async () => {
    await Promise.all(
      Array.from({ length: 2500 }, (_, index) => store.record(`silent-${index}`, northBy(0.1))),
    );
    seconds(61);
    await store.record('imran', northBy(4));
    expect(await nearestIds(1)).toEqual(['imran']);
    expect(await nearestIds(10)).toEqual(['imran']);
  });

  it('puts the closest first, with distances, and respects the limit', async () => {
    await store.record('far', northBy(3));
    await store.record('near', northBy(0.5));
    await store.record('middle', northBy(1.5));
    const found = await store.findNearest(RESTAURANT, { limit: 2 });
    expect(found.map((rider) => rider.riderId)).toEqual(['near', 'middle']);
    expect(found[0]?.distanceKm).toBeCloseTo(0.5, 2);
    expect(found[1]?.distanceKm).toBeCloseTo(1.5, 2);
  });

  it('includes a rider 10 m inside the 5 km radius and not one 10 m outside', async () => {
    await store.record('inside', northBy(4.99));
    await store.record('outside', northBy(5.01));
    expect(await nearestIds()).toEqual(['inside']);
  });

  it('uses only the latest position of a rider', async () => {
    await store.record('imran', northBy(1));
    await store.record('imran', northBy(20));
    expect(await nearestIds()).toEqual([]);
  });

  it('is empty after Redis restarts, and fills again with the next pings', async () => {
    await store.record('imran', northBy(1));
    await redis.flushdb();
    expect(await nearestIds()).toEqual([]);
    await store.record('imran', northBy(1));
    expect(await nearestIds()).toEqual(['imran']);
  });
});

describe('writing a ping', () => {
  it('sends position, last-seen time and message to Redis as one transaction', async () => {
    const monitor = await redis.monitor();
    const commands: string[] = [];
    monitor.on('monitor', (_time: string, args: string[]) => {
      commands.push((args[0] ?? '').toLowerCase());
    });
    await store.record('imran', RESTAURANT);
    await vi.waitFor(() => {
      expect(commands).toContain('exec');
    });
    monitor.disconnect();
    expect(commands).toEqual(['multi', 'geoadd', 'zadd', 'set', 'publish', 'exec']);
  });

  it('publishes each ping for live tracking', async () => {
    const subscriber = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    const received: unknown[] = [];
    subscriber.on('message', (channel: string, message: string) => {
      received.push([channel, JSON.parse(message)]);
    });
    await subscriber.subscribe(riderChannel('imran'));

    const { ping: first } = await store.record('imran', northBy(1));
    seconds(5);
    const { ping: second } = await store.record('imran', northBy(2));
    await store.record('someone-else', northBy(3));
    await vi.waitFor(() => {
      expect(received).toHaveLength(2);
    });
    await subscriber.quit();

    expect(received).toEqual([
      ['rider:imran:location', first],
      ['rider:imran:location', second],
    ]);
    expect(second).toEqual({ rider_id: 'imran', ...northBy(2), at: clock } satisfies LocationPing);
  });

  it('is an error, not a silent loss, when Redis refuses a write', async () => {
    await redis.set('riders:last-seen', 'not a sorted set');
    await expect(store.record('imran', RESTAURANT)).rejects.toThrow('WRONGTYPE');
  });
});

describe('clean-up', () => {
  it('removes only silent riders from the search index', async () => {
    await store.record('silent', northBy(1));
    seconds(61);
    await store.record('imran', northBy(1));
    expect(await store.removeSilentRiders()).toBe(1);
    expect(await redis.zrange('riders:positions', 0, -1)).toEqual(['imran']);
    expect(await redis.zrange('riders:last-seen', 0, -1)).toEqual(['imran']);
  });

  it('is done by the worker', async () => {
    await store.record('silent', northBy(1));
    seconds(61);
    const worker = await startWorker({
      redisUrl: TEST_REDIS_URL,
      db,
      redis,
      locations: store,
      dispatcher: testDispatcher(db, store),
      log,
    });
    await vi.waitFor(async () => {
      expect(await redis.exists('riders:positions')).toBe(0);
    }, 5_000);
    await worker.close();
  });
});

describe('rider endpoints', () => {
  const signals = { orderReady: vi.fn(), riderAvailable: vi.fn() };
  let app: FastifyInstance;
  let rider: string;
  let otherRider: string;
  beforeAll(async () => {
    app = createApp('silent');
    await registerRoutes(app, { config: testConfig(), db, redis, locations: store, dispatch: signals, surges: null, tracking: testTracking(db, redis, store), assistant: testAssistant() });
    const ids = await createActors(db, {
      riders: 2,
      restaurants: 0,
      customers: 0,
      near: RESTAURANT,
      rider_capacity: 2,
    });
    [rider = '', otherRider = ''] = ids.riders;
  });
  afterAll(() => app.close());

  const headers = (id: string, role: Role = 'rider') => ({
    authorization: `Bearer ${signToken(app, { id, role })}`,
  });
  const ping = (id: string, payload: object, as = headers(id)) =>
    app.inject({ method: 'POST', url: `/api/riders/${id}/location`, headers: as, payload });
  const show = (id: string, as = headers(id)) =>
    app.inject({ url: `/api/riders/${id}`, headers: as });

  it('show a rider coming online, going offline and coming back', async () => {
    expect((await show(rider)).json()).toEqual({
      id: rider,
      online: false,
      last_seen_at: null,
      position: null,
    });

    const response = await ping(rider, { ...RESTAURANT, speed: 20 });
    expect(response.statusCode).toBe(200);
    const online = {
      id: rider,
      online: true,
      last_seen_at: '2026-12-26T09:00:00.000Z',
      position: RESTAURANT,
    };
    expect(response.json()).toEqual(online);
    expect((await show(rider)).json()).toEqual(online);

    seconds(61);
    expect((await show(rider)).json()).toEqual({ ...online, online: false });

    await ping(rider, northBy(1));
    expect((await show(rider)).json<RiderStatus>()).toMatchObject({
      online: true,
      last_seen_at: '2026-12-26T09:01:01.000Z',
    });
  });

  it('tell dispatch when a rider comes online, and not on every ping', async () => {
    signals.riderAvailable.mockClear();
    await ping(rider, RESTAURANT);
    expect(signals.riderAvailable).toHaveBeenCalledTimes(1);
    await ping(rider, RESTAURANT);
    expect(signals.riderAvailable).toHaveBeenCalledTimes(1);

    seconds(61);
    await store.removeSilentRiders();
    await ping(rider, RESTAURANT);
    expect(signals.riderAvailable).toHaveBeenCalledTimes(2);
  });

  it('accept the ID in capitals without creating a second rider', async () => {
    const response = await ping(rider.toUpperCase(), RESTAURANT, headers(rider));
    expect(response.json()).toMatchObject({ id: rider });
    expect(await nearestIds()).toEqual([rider]);
  });

  it('let only that rider send a ping', async () => {
    expectError(await ping(rider, RESTAURANT, headers(otherRider)), 403, 'FORBIDDEN');
    for (const role of ['customer', 'restaurant', 'admin'] as const) {
      expectError(await ping(rider, RESTAURANT, headers(rider, role)), 403, 'FORBIDDEN');
    }
    const noToken = { authorization: '' };
    expectError(await ping(rider, RESTAURANT, noToken), 401, 'UNAUTHENTICATED');
    expect(await nearestIds()).toEqual([]);
  });

  it('show a rider only to that rider or an admin', async () => {
    const admin = headers(randomUUID(), 'admin');
    expect((await show(rider, admin)).statusCode).toBe(200);
    expectError(await show(rider, headers(otherRider)), 403, 'FORBIDDEN');
    expectError(await show(rider, headers(rider, 'customer')), 403, 'FORBIDDEN');
    expectError(await show(randomUUID(), admin), 404, 'RIDER_NOT_FOUND');
  });

  it.each([
    ['no longitude', { lat: 18 }],
    ['text', { lat: '18.5', lng: '73.8' }],
    ['a latitude off the map', { lat: 91, lng: 0 }],
    ['a latitude Redis cannot index', { lat: 86, lng: 0 }],
    ['a longitude off the map', { lat: 0, lng: 181 }],
  ])('refuse a ping with %s', async (_case, payload) => {
    expectError(await ping(rider, payload), 400, 'VALIDATION_ERROR');
  });

  it('answer 503 to a ping while Redis is down, and recover', async () => {
    const broken = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    const appWithoutRedis = createApp('silent');
    const brokenStore = new LocationStore(broken, 5);
    await registerRoutes(appWithoutRedis, {
      config: testConfig(),
      db,
      redis: broken,
      locations: brokenStore,
      dispatch: signals,
      surges: null,
      tracking: testTracking(db, broken, brokenStore), assistant: testAssistant(),
    });
    const send = () =>
      appWithoutRedis.inject({
        method: 'POST',
        url: `/api/riders/${rider}/location`,
        headers: headers(rider),
        payload: RESTAURANT,
      });
    const ended = new Promise((resolve) => broken.once('end', resolve));
    broken.disconnect();
    await ended;
    expectError(await send(), 503, 'LOCATIONS_UNAVAILABLE');
    await broken.connect();
    expect((await send()).statusCode).toBe(200);
    await appWithoutRedis.close();
    await broken.quit();
  });

  it('take pings while Postgres is down, because a ping never uses it', async () => {
    const noDatabase = createDatabase('postgres://nobody@127.0.0.1:1/none', log);
    const appWithoutDatabase = createApp('silent');
    await registerRoutes(appWithoutDatabase, {
      config: testConfig(),
      db: noDatabase,
      redis,
      locations: store,
      dispatch: signals,
      surges: null,
      tracking: testTracking(noDatabase, redis, store), assistant: testAssistant(),
    });
    const response = await appWithoutDatabase.inject({
      method: 'POST',
      url: `/api/riders/${rider}/location`,
      headers: headers(rider),
      payload: RESTAURANT,
    });
    expect(response.statusCode).toBe(200);
    await appWithoutDatabase.close();
    await noDatabase.end();
  });
});
