import pg from 'pg';
import type { Logger } from './logger.js';

export type Database = pg.Pool;

export function createDatabase(url: string, log: Logger): Database {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5_000,
    application_name: 'tomato-live',
  });
  // Without this listener, Postgres dropping an idle connection would crash the process.
  pool.on('error', (error) => {
    log.error({ err: error }, 'idle postgres connection failed');
  });
  return pool;
}
