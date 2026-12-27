import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { createApp, registerRoutes } from './app.js';
import { ensureAdmin } from './modules/auth/auth.service.js';
import { DispatchQueue } from './modules/dispatch/dispatch-queue.js';
import { Dispatcher } from './modules/dispatch/dispatcher.js';
import { Surges } from './modules/dispatch/surge.js';
import { LocationStore } from './modules/locations/location-store.js';
import { Assistant } from './modules/support/assistant.js';
import { Gemini, type Llm } from './modules/support/llm.js';
import { Tracking } from './modules/tracking/tracking.js';
import type { Config } from './shared/config.js';
import { createDatabase } from './shared/db.js';
import { migrate } from './shared/migrate.js';
import { checkEvictionPolicy, connectRedis } from './shared/redis.js';
import { startWorker } from './worker/worker.js';

const WEB_ROOT = fileURLToPath(new URL('../dist/web/', import.meta.url));

export interface RunningServer {
  app: FastifyInstance;
  close: () => Promise<void>;
}

/** Starts everything in dependency order. If any part fails, the parts already started are closed. */
export async function startServer(
  config: Config,
  llm: Llm | null = config.gemini && new Gemini(config.gemini.apiKey, config.gemini.model),
): Promise<RunningServer> {
  const app = createApp(config.logLevel);
  const closers: (() => Promise<unknown>)[] = [];

  // Last started, first stopped: HTTP, then the worker, then Redis, then Postgres.
  // Every part gets its turn even if an earlier one fails to close.
  const close = async (): Promise<void> => {
    const failures: unknown[] = [];
    for (const closer of closers.splice(0).reverse()) {
      await closer().catch((error: unknown) => failures.push(error));
    }
    if (failures.length > 0) throw new AggregateError(failures, 'Shutdown was not clean');
  };

  try {
    const db = createDatabase(config.databaseUrl, app.log);
    closers.push(() => db.end());
    const applied = await migrate(db);
    app.log.info({ applied }, 'database is up to date');
    if (config.admin) await ensureAdmin(db, config.admin);

    const redis = await connectRedis(config.redisUrl, app.log, { offlineQueue: false });
    closers.push(() => redis.quit());
    await checkEvictionPolicy(redis, app.log);

    const locations = new LocationStore(redis, config.dispatchRadiusKm);
    const surges = config.surgeEnabled ? new Surges(redis, config.dispatchRadiusKm) : null;

    // A connection that is subscribed can do nothing else, so tracking gets its own.
    const subscriber = await connectRedis(config.redisUrl, app.log, { offlineQueue: true });
    closers.push(() => {
      subscriber.disconnect();
      return Promise.resolve();
    });
    const tracking = new Tracking({ db, redis, subscriber, locations, log: app.log });

    const dispatchQueue = new DispatchQueue(redis, app.log);
    closers.push(() => dispatchQueue.close());
    const dispatcher = new Dispatcher(
      db,
      locations,
      { offerSeconds: config.offerSeconds, batching: config.batchingEnabled, surges },
      (orderId, expiresInMs) => {
        dispatchQueue.offerExpiresIn(orderId, expiresInMs);
      },
      app.log,
    );

    const worker = await startWorker({
      redisUrl: config.redisUrl,
      db,
      redis,
      locations,
      dispatcher,
      log: app.log,
    });
    closers.push(worker.close);

    const hasWebBuild = existsSync(WEB_ROOT);
    if (!hasWebBuild) app.log.warn('no web build found, serving the API only');
    await registerRoutes(app, {
      config,
      db,
      redis,
      locations,
      dispatch: dispatchQueue,
      surges,
      tracking,
      assistant: new Assistant(llm, app.log),
      ...(hasWebBuild && { webRoot: WEB_ROOT }),
    });

    closers.push(() => app.close());
    await app.listen({ host: config.host, port: config.port });
    return { app, close };
  } catch (error) {
    await close().catch((closeError: unknown) => {
      app.log.error({ err: closeError }, 'clean-up after a failed start was not clean');
    });
    throw error;
  }
}
