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

/**
 * BullMQ keeps jobs in Redis. Any policy other than noeviction may delete them when memory runs
 * out. The app still starts, because orders are safe in Postgres, but the log says what to fix.
 */
export async function checkEvictionPolicy(redis: Redis, log: Logger): Promise<void> {
  // INFO works on hosted Redis services that block CONFIG.
  const info = await redis.info('memory');
  const policy = /^maxmemory_policy:(\S+)/m.exec(info)?.[1] ?? 'unknown';
  if (policy === 'noeviction') {
    log.info({ policy }, 'redis eviction policy is correct');
  } else {
    log.error(
      { policy },
      'Redis maxmemory-policy must be noeviction, or queued jobs can be lost. ' +
        'Start Redis with --maxmemory-policy noeviction',
    );
  }
}
