import type { Redis } from 'ioredis';
import type { Database } from '../shared/db.js';

const HEARTBEAT_KEY = 'worker:heartbeat';

export const HEARTBEAT_EVERY_MS = 10_000;
/** Three missed beats. The key expires, so a dead worker needs no clean-up. */
const HEARTBEAT_TTL_SECONDS = 30;

/**
 * Proves the worker can reach both stores, then records the time.
 * This regular traffic also stops free hosting from putting the app and its databases to sleep.
 */
export async function recordHeartbeat(db: Database, redis: Redis): Promise<void> {
  await db.query('SELECT 1');
  await redis.set(HEARTBEAT_KEY, new Date().toISOString(), 'EX', HEARTBEAT_TTL_SECONDS);
}

/** The last beat, or null when the worker has been silent for 30 seconds. */
export function readHeartbeat(redis: Redis): Promise<string | null> {
  return redis.get(HEARTBEAT_KEY);
}
