import { Redis } from 'ioredis';
import type { Logger } from './logger.js';

/**
 * Connects before returning, so a wrong REDIS_URL stops startup.
 * `offlineQueue: false` makes commands fail at once while Redis is down, which suits requests.
 * BullMQ needs the opposite: its commands wait for Redis to come back.
 */
export async function connectRedis(
  url: string,
  log: Logger,
  { offlineQueue }: { offlineQueue: boolean },
): Promise<Redis> {
  const redis = new Redis(url, {
    lazyConnect: true,
    enableOfflineQueue: offlineQueue,
    maxRetriesPerRequest: null,
  });
  redis.on('error', (error: Error) => {
    log.error({ err: error }, 'redis connection failed');
  });

  try {
    await redis.connect();
  } catch (error) {
    redis.disconnect(); // stop the background retries
    throw new Error('Could not connect to Redis', { cause: error });
  }
  return redis;
}
