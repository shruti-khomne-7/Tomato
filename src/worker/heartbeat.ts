import type { Redis } from 'ioredis';

const HEARTBEAT_KEY = 'worker:heartbeat';

export const HEARTBEAT_EVERY_MS = 10_000;
/** Three missed beats. The key expires, so a dead worker needs no clean-up. */
const HEARTBEAT_TTL_SECONDS = 30;

export async function recordHeartbeat(redis: Redis, now = new Date()): Promise<void> {
  await redis.set(HEARTBEAT_KEY, now.toISOString(), 'EX', HEARTBEAT_TTL_SECONDS);
}

/** The last beat, or null when the worker has been silent for 30 seconds. */
export function readHeartbeat(redis: Redis): Promise<string | null> {
  return redis.get(HEARTBEAT_KEY);
}
