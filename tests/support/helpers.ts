import { expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { createApp } from '../../src/app.js';
import type { DispatchSignals } from '../../src/modules/dispatch/dispatch-queue.js';
import { Dispatcher } from '../../src/modules/dispatch/dispatcher.js';
import type { Surges } from '../../src/modules/dispatch/surge.js';
import type { LocationStore } from '../../src/modules/locations/location-store.js';
import { Assistant } from '../../src/modules/support/assistant.js';
import { Tracking } from '../../src/modules/tracking/tracking.js';
import { type Config, loadConfig } from '../../src/shared/config.js';
import type { Database } from '../../src/shared/db.js';
import type { Logger } from '../../src/shared/logger.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './env.js';

export function testConfig(changes: Partial<Config> = {}): Config {
  return {
    ...loadConfig({
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: TEST_REDIS_URL,
      JWT_SECRET: 'test-only-secret-for-signing-tokens',
      PAYMENT_WEBHOOK_SECRET: 'test-webhook-secret',
      LOG_LEVEL: 'silent',
      HOST: '127.0.0.1',
    }),
    port: 0, // any free port
    ...changes,
  };
}

export function silentLog(): Logger {
  return createApp('silent').log;
}

/** For apps under test that have no worker to signal. */
export const noDispatch: DispatchSignals = {
  orderReady: () => undefined,
  riderAvailable: () => undefined,
};

/** Support without an LLM. */
export const testAssistant = () => new Assistant(null, silentLog());

/** Tracking for apps under test that never open a stream. */
export const testTracking = (db: Database, redis: Redis, locations: LocationStore) =>
  new Tracking({ db, redis, subscriber: redis, locations, log: silentLog() });

/** A dispatcher that sets no timers, for tests that decide themselves when to look again. */
export function testDispatcher(
  db: Database,
  locations: LocationStore,
  {
    offerSeconds = 30,
    batching = true,
    surges = null,
    log = silentLog(),
  }: { offerSeconds?: number; batching?: boolean; surges?: Surges | null; log?: Logger } = {},
) {
  return new Dispatcher(
    db,
    locations,
    { offerSeconds, batching, surges },
    () => undefined,
    log,
  );
}

/** The part of an app response these tests look at. */
export type Injected = Awaited<ReturnType<FastifyInstance['inject']>>;

export function expectError(response: Injected, status: number, code: string): void {
  expect(response.statusCode).toBe(status);
  const body: unknown = response.json();
  expect(body).toEqual({
    error: { code, message: expect.any(String) as string, details: expect.any(Array) as unknown[] },
  });
}
