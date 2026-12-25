import type { Redis } from 'ioredis';
import type { Database } from '../../shared/db.js';
import type { Logger } from '../../shared/logger.js';
import { readHeartbeat } from '../../worker/heartbeat.js';
import type { HealthReport } from './health.schema.js';

/** A check slower than this counts as down, so /health itself can never hang. */
const CHECK_TIMEOUT_MS = 1_000;

async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`No answer within ${CHECK_TIMEOUT_MS} ms`));
    }, CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

interface CheckResult<T> {
  report: HealthReport['checks']['postgres'];
  value: T | null;
}

async function check<T>(name: string, work: Promise<T>, log: Logger): Promise<CheckResult<T>> {
  const startedAt = performance.now();
  try {
    const value = await withTimeout(work);
    const latency = Math.round((performance.now() - startedAt) * 10) / 10;
    return { report: { status: 'up', latency_ms: latency }, value };
  } catch (error) {
    log.warn({ err: error, dependency: name }, 'health check failed');
    return { report: { status: 'down', latency_ms: null }, value: null };
  }
}

export async function getHealth(db: Database, redis: Redis, log: Logger): Promise<HealthReport> {
  const [postgres, heartbeat] = await Promise.all([
    check('postgres', db.query('SELECT 1'), log),
    // Reading the heartbeat is a real Redis round trip, so it doubles as the Redis check.
    check('redis', readHeartbeat(redis), log),
  ]);
  const allUp = postgres.report.status === 'up' && heartbeat.report.status === 'up';

  return {
    status: allUp ? 'ok' : 'unavailable',
    checks: { postgres: postgres.report, redis: heartbeat.report },
    worker: {
      status: heartbeat.value === null ? 'down' : 'up',
      last_heartbeat_at: heartbeat.value,
    },
  };
}
