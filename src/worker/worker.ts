import { type Job, Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import { DISPATCH_QUEUE } from '../modules/dispatch/dispatch-queue.js';
import type { Dispatcher } from '../modules/dispatch/dispatcher.js';
import type { LocationStore } from '../modules/locations/location-store.js';
import type { Database } from '../shared/db.js';
import type { Logger } from '../shared/logger.js';
import { connectRedis } from '../shared/redis.js';
import { HEARTBEAT_EVERY_MS, recordHeartbeat } from './heartbeat.js';

const SYSTEM_QUEUE = 'system';

/** The longest an order can wait after a job was lost. */
const SWEEP_EVERY_MS = 3_000;

/** Below the size of the Postgres pool, so dispatch always leaves connections for requests. */
const DISPATCH_CONCURRENCY = 3;

export interface RunningWorker {
  /** Lets the current jobs finish, then disconnects. */
  close: () => Promise<void>;
}

export interface WorkerDependencies {
  redisUrl: string;
  db: Database;
  redis: Redis;
  locations: LocationStore;
  dispatcher: Dispatcher;
  log: Logger;
}

export async function startWorker({
  redisUrl,
  db,
  redis,
  locations,
  dispatcher,
  log,
}: WorkerDependencies): Promise<RunningWorker> {
  // BullMQ uses blocking commands, so it gets its own connection.
  const connection = await connectRedis(redisUrl, log, { offlineQueue: true });
  const reportError = (error: Error): void => {
    log.error({ err: error }, 'queue error');
  };
  const systemQueue = new Queue(SYSTEM_QUEUE, { connection });
  const dispatchQueue = new Queue(DISPATCH_QUEUE, { connection });
  // Without a listener, BullMQ prints errors as plain text instead of using our logger.
  systemQueue.on('error', reportError);
  dispatchQueue.on('error', reportError);

  const scheduleJobs = async (): Promise<void> => {
    const opts = { removeOnComplete: true, removeOnFail: 50 };
    await systemQueue.upsertJobScheduler(
      'heartbeat',
      { every: HEARTBEAT_EVERY_MS },
      { name: 'heartbeat', opts },
    );
    await dispatchQueue.upsertJobScheduler(
      'sweep',
      { every: SWEEP_EVERY_MS },
      { name: 'sweep', opts },
    );
  };
  await scheduleJobs();

  // The schedules live in Redis. If Redis restarts empty, this puts them back.
  connection.on('ready', () => {
    scheduleJobs().catch((error: unknown) => {
      log.error({ err: error }, 'could not restore the job schedules');
    });
  });

  const systemWorker = new Worker(
    SYSTEM_QUEUE,
    async (job) => {
      if (job.name !== 'heartbeat') throw new Error(`Unknown job: ${job.name}`);
      await recordHeartbeat(db, redis);
      await locations.removeSilentRiders();
    },
    { connection },
  );
  const dispatchWorker = new Worker(
    DISPATCH_QUEUE,
    async (job: Job<{ orderId: string }>) => {
      if (job.name === 'dispatch') await dispatcher.dispatch(job.data.orderId);
      else if (job.name === 'sweep') await dispatcher.sweep();
      else throw new Error(`Unknown job: ${job.name}`);
    },
    { connection, concurrency: DISPATCH_CONCURRENCY },
  );

  const workers = [systemWorker, dispatchWorker];
  for (const worker of workers) {
    worker.on('failed', (job, error) => {
      log.error({ err: error, job: job?.name, jobId: job?.id }, 'job failed');
    });
    worker.on('error', reportError);
    await worker.waitUntilReady();
  }
  log.info({ queues: [SYSTEM_QUEUE, DISPATCH_QUEUE] }, 'worker started');

  return {
    close: async () => {
      await Promise.all(workers.map((worker) => worker.close()));
      await systemQueue.close();
      await dispatchQueue.close();
      await connection.quit();
      log.info('worker stopped');
    },
  };
}
