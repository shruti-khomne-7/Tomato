import pg from 'pg';
import type { Logger } from './logger.js';

export type Database = pg.Pool;

export function createDatabase(url: string, log: Logger): Database {
  const pool = new pg.Pool({
    connectionString: url,
    // Small on purpose. Transactions here are short, and each connection costs Postgres memory.
    max: 5,
    connectionTimeoutMillis: 5_000,
    application_name: 'tomato-live',
  });
  // Without this listener, Postgres dropping an idle connection would crash the process.
  pool.on('error', (error) => {
    log.error({ err: error }, 'idle postgres connection failed');
  });
  return pool;
}

/** Runs the work in one transaction: all of it is saved, or none of it. */
export async function inTransaction<T>(
  db: Database,
  work: (tx: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const tx = await db.connect();
  let failure: Error | undefined;
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch((rollbackError: unknown) => {
      // The connection is broken. Releasing it with an error closes it, which also rolls back.
      failure = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    });
    throw error;
  } finally {
    tx.release(failure);
  }
}
