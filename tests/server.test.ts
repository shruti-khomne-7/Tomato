import type { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, registerRoutes } from '../src/app.js';
import type { HealthReport } from '../src/modules/health/health.schema.js';
import { LocationStore } from '../src/modules/locations/location-store.js';
import { type RunningServer, startServer } from '../src/server.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import { checkEvictionPolicy, connectRedis } from '../src/shared/redis.js';
import { startWorker } from '../src/worker/worker.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './support/env.js';
import { noDispatch, silentLog, testAssistant, testConfig, testDispatcher, testTracking } from './support/helpers.js';

const config = testConfig();

describe('running server', () => {
  let server: RunningServer;
  beforeAll(async () => {
    server = await startServer(config);
  });
  afterAll(() => server.close());

  it('reports Postgres, Redis and the worker as up', async () => {
    await vi.waitFor(async () => {
      const response = await server.app.inject('/health');
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json<HealthReport>()).toMatchObject({
        status: 'ok',
        checks: { postgres: { status: 'up' }, redis: { status: 'up' } },
        worker: { status: 'up' }, // a job has really gone through the queue
      });
    }, 5_000);
  });

  it('serves the docs page and an OpenAPI document that covers /health', async () => {
    expect((await server.app.inject('/docs')).statusCode).toBe(200);

    const document = (await server.app.inject('/docs/json')).json<{
      openapi: string;
      paths: Record<string, { get?: { responses: Record<string, unknown> } }>;
    }>();
    expect(document.openapi).toBe('3.1.0');
    expect(Object.keys(document.paths['/health']?.get?.responses ?? {})).toEqual(['200', '503']);
  });

  it('documents the rate limit on every route that needs a token', async () => {
    const { paths } = (await server.app.inject('/docs/json')).json<{
      paths: Record<string, Record<string, { security?: unknown; responses: object }>>;
    }>();
    const guarded = Object.entries(paths).flatMap(([path, methods]) =>
      Object.values(methods)
        .filter(({ security }) => security)
        .map(({ responses }) => ({ path, limited: '429' in responses })),
    );
    expect(guarded.length).toBeGreaterThan(5);
    expect(guarded.filter(({ limited }) => !limited)).toEqual([]);
  });

  it('documents our names for an order as the main ones, and mentions the others', async () => {
    interface Schema {
      required?: string[];
      description?: string;
      properties: Record<string, Schema & { items: Schema }>;
    }
    const { paths } = (await server.app.inject('/docs/json')).json<{
      paths: Record<
        string,
        { post: { requestBody: { content: Record<string, { schema: Schema }> } } }
      >;
    }>();
    const order = paths['/api/orders']?.post.requestBody.content['application/json']?.schema;
    const item = order?.properties.items?.items;
    expect(order?.required).toEqual(['restaurant_id', 'items']);
    expect(item?.required).toEqual(['name', 'price']);
    expect(order?.properties.restaurant_id?.description).toContain('restaurantId');
    expect(order?.properties.delivery?.description).toContain('dropoff');
    expect(item?.properties.price?.description).toContain('unit_price');
    expect(item?.properties.quantity?.description).toContain('qty');
    expect(order?.properties.dropoff?.description).toBe('Another name for delivery');
  });

  it('shows examples for placing, moving and paying for an order', async () => {
    interface Media {
      content: { 'application/json': { example?: unknown; examples?: object } };
    }
    const { paths } = (await server.app.inject('/docs/json')).json<{
      paths: Record<string, { post: { requestBody: Media; responses: Record<string, Media> } }>;
    }>();
    const place = paths['/api/orders']?.post;
    const full = place?.requestBody.content['application/json'].examples;
    expect(Object.keys(full ?? {})).toHaveLength(2);
    expect(place?.responses['201']?.content['application/json'].example).toMatchObject({
      status: 'PLACED',
      total: 209,
    });
    expect(
      paths['/api/orders/{id}/status']?.post.requestBody.content['application/json'].example,
    ).toEqual({ status: 'ACCEPTED' });
    expect(
      paths['/api/payments/webhook']?.post.requestBody.content['application/json'].example,
    ).toMatchObject({ type: 'payment.succeeded', data: { amount: 209 } });
  });
});

describe('/health when something is down', () => {
  const log = silentLog();
  const cleanUps: (() => unknown)[] = [];
  afterEach(async () => {
    for (const cleanUp of cleanUps.splice(0)) await cleanUp();
  });

  async function healthWith(databaseUrl: string, breakRedis: (redis: Redis) => void) {
    const db = createDatabase(databaseUrl, log);
    const redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    breakRedis(redis);
    const app = createApp('silent');
    await registerRoutes(app, { config, db, redis, locations: new LocationStore(redis, 5),
      dispatch: noDispatch,
      surges: null,
      tracking: testTracking(db, redis, new LocationStore(redis, 5)),
      assistant: testAssistant(),
    });
    cleanUps.push(
      () => app.close(),
      () => db.end(),
      () => {
        redis.disconnect();
      },
    );
    return app.inject('/health');
  }

  it('answers 503 and names Postgres', async () => {
    const response = await healthWith('postgres://nobody@127.0.0.1:1/none', () => undefined);
    expect(response.statusCode).toBe(503);
    expect(response.json<HealthReport>()).toMatchObject({
      status: 'unavailable',
      checks: { postgres: { status: 'down', latency_ms: null }, redis: { status: 'up' } },
    });
  });

  it('answers 503 and names Redis', async () => {
    const response = await healthWith(TEST_DATABASE_URL, (redis) => {
      redis.disconnect();
    });
    expect(response.statusCode).toBe(503);
    expect(response.json<HealthReport>()).toMatchObject({
      status: 'unavailable',
      checks: { postgres: { status: 'up' }, redis: { status: 'down', latency_ms: null } },
      worker: { status: 'down' },
    });
  });

  it('answers within its time limit when a dependency hangs', async () => {
    const startedAt = performance.now();
    const response = await healthWith(TEST_DATABASE_URL, (redis) => {
      vi.spyOn(redis, 'get').mockReturnValue(new Promise(() => undefined));
    });
    expect(response.statusCode).toBe(503);
    expect(performance.now() - startedAt).toBeLessThan(2_500);
  });
});

describe('redis eviction policy', () => {
  it('is reported as an error unless it is noeviction', async () => {
    const log = silentLog();
    const error = vi.spyOn(log, 'error');
    const redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    try {
      await checkEvictionPolicy(redis, log);
      expect(error).not.toHaveBeenCalled();

      await redis.config('SET', 'maxmemory-policy', 'allkeys-lru');
      await checkEvictionPolicy(redis, log);
      expect(error).toHaveBeenCalledWith(
        { policy: 'allkeys-lru' },
        expect.stringContaining('must be noeviction'),
      );
    } finally {
      await redis.config('SET', 'maxmemory-policy', 'noeviction');
      await redis.quit();
    }
  });
});

describe('starting and stopping', () => {
  let db: Database;
  beforeEach(() => {
    db = createDatabase(TEST_DATABASE_URL, silentLog());
  });
  afterEach(() => db.end());

  it('refuses connections after it closes, and leaves nothing connected', async () => {
    const server = await startServer(config);
    const url = `${server.app.listeningOrigin}/health`;
    expect((await fetch(url)).status).toBe(200);

    await server.close();
    await expect(fetch(url)).rejects.toThrow();

    // Postgres lists a closed connection for a few milliseconds more, and lists its own
    // background workers too, so count only ours and allow a moment.
    await vi.waitFor(async () => {
      const { rows } = await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_stat_activity
         WHERE application_name = 'tomato-live' AND datname = current_database()
           AND pid <> pg_backend_pid()`,
      );
      expect(rows).toEqual([{ count: 0 }]);
    }, 2_000);
  });

  it('stops startup when Redis cannot be reached', async () => {
    await expect(startServer({ ...config, redisUrl: 'redis://127.0.0.1:1' })).rejects.toThrow(
      'Could not connect to Redis',
    );
  });

  it('lets the job in progress finish before the worker stops', async () => {
    const log = silentLog();
    const redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    await redis.flushdb();

    // Hold the heartbeat write open so the worker is asked to stop in the middle of a job.
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let finished = false;
    const spy = vi.spyOn(redis, 'set').mockImplementation(async () => {
      await held;
      finished = true;
      return 'OK';
    });

    const worker = await startWorker({
      redisUrl: TEST_REDIS_URL,
      db,
      redis,
      locations: new LocationStore(redis, 5),
      dispatcher: testDispatcher(db, new LocationStore(redis, 5)),
      log,
    });
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalled();
    }, 5_000);

    let closed = false;
    const closing = worker.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(closed).toBe(false);

    release();
    await closing;
    expect(finished).toBe(true);
    await redis.quit();
  });

  it('records no heartbeat when the worker cannot reach Postgres', async () => {
    const log = silentLog();
    const redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    await redis.flushdb();
    const query = vi.spyOn(db, 'query').mockRejectedValue(new Error('Postgres is down'));

    const worker = await startWorker({
      redisUrl: TEST_REDIS_URL,
      db,
      redis,
      locations: new LocationStore(redis, 5),
      dispatcher: testDispatcher(db, new LocationStore(redis, 5)),
      log,
    });
    await vi.waitFor(() => {
      expect(query).toHaveBeenCalled();
    }, 5_000);
    await worker.close();
    expect(await redis.exists('worker:heartbeat')).toBe(0);
    await redis.quit();
  });

  it('puts the job schedule back after Redis restarts empty', async () => {
    const log = silentLog();
    const redis = await connectRedis(TEST_REDIS_URL, log, { offlineQueue: false });
    const worker = await startWorker({
      redisUrl: TEST_REDIS_URL,
      db,
      redis,
      locations: new LocationStore(redis, 5),
      dispatcher: testDispatcher(db, new LocationStore(redis, 5)),
      log,
    });

    // What a restart without saved data looks like: no keys, and every other connection dropped.
    await redis.flushdb();
    expect(await redis.exists('bull:system:repeat')).toBe(0);
    await redis.call('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes');

    await vi.waitFor(async () => {
      expect(await redis.exists('bull:system:repeat')).toBe(1);
      expect(await redis.get('worker:heartbeat')).not.toBeNull();
    }, 10_000);
    await worker.close();
    await redis.quit();
  });
});
