import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { LocationStore } from '../modules/locations/location-store.js';
import type { Database } from '../shared/db.js';
import type { Logger } from '../shared/logger.js';
import { connectRedis } from '../shared/redis.js';
import { HEARTBEAT_EVERY_MS, recordHeartbeat } from './heartbeat.js';

const QUEUE_NAME = 'system';

export interface RunningWorker {
  /** Lets the current job finish, then disconnects. */
  close: () => Promise<void>;
}

export interface WorkerDependencies {
  redisUrl: string;
  db: Database;
  redis: Redis;
  locations: LocationStore;
  log: Logger;
}

export async function startWorker({
  redisUrl,
  db,
  redis,
  locations,
  log,
}: WorkerDependencies): Promise<RunningWorker> {
  // BullMQ uses blocking commands, so it gets its own connection.
  const connection = await connectRedis(redisUrl, log, { offlineQueue: true });
  const queue = new Queue(QUEUE_NAME, { connection });
  // Without a listener, BullMQ prints errors as plain text instead of using our logger.
  queue.on('error', (error) => {
    log.error({ err: error }, 'queue error');
  });

  const scheduleHeartbeat = async (): Promise<void> => {
    await queue.upsertJobScheduler(
      'heartbeat',
      { every: HEARTBEAT_EVERY_MS },
      { name: 'heartbeat', opts: { removeOnComplete: true, removeOnFail: 50 } },
    );
  };
  await scheduleHeartbeat();

  // The schedule lives in Redis. If Redis restarts empty, this puts it back.
  connection.on('ready', () => {
    scheduleHeartbeat().catch((error: unknown) => {
      log.error({ err: error }, 'could not restore the heartbeat schedule');
    });
  });

  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      if (job.name !== 'heartbeat') throw new Error(`Unknown job: ${job.name}`);
      await recordHeartbeat(db, redis);
      await locations.removeSilentRiders();
    },
    { connection },
  );
  worker.on('failed', (job, error) => {
    log.error({ err: error, job: job?.name, jobId: job?.id }, 'job failed');
  });
  worker.on('error', (error) => {
    log.error({ err: error }, 'worker error');
  });
  await worker.waitUntilReady();
  log.info({ queue: QUEUE_NAME }, 'worker started');

  return {
    close: async () => {
      await worker.close();
      await queue.close();
      await connection.quit();
      log.info('worker stopped');
    },
  };
}
