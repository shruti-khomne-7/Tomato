import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Database } from './db.js';

// The same relative path works from src/shared and from dist/shared.
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

// Any fixed number works, as long as every instance uses the same one.
const LOCK_ID = 7_270_001;

/**
 * Applies each SQL file once, in name order, each in its own transaction.
 * Returns the names it applied. Safe when several instances start together:
 * the advisory lock makes the others wait, and they then find nothing to do.
 */
export async function migrate(db: Database, directory = MIGRATIONS_DIR): Promise<string[]> {
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  const client = await db.connect();
  let failure: Error | undefined;

  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations',
    );
    const done = new Map(rows.map((row) => [row.name, row.checksum]));
    const applied: string[] = [];

    for (const name of names) {
      const sql = await readFile(`${directory}/${name}`, 'utf8');
      // Windows line endings must not look like an edit.
      const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
      const previous = done.get(name);

      if (previous === checksum) continue;
      if (previous !== undefined) {
        throw new Error(`Migration ${name} changed after it was applied. Add a new file instead.`);
      }

      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
        name,
        checksum,
      ]);
      await client.query('COMMIT');
      applied.push(name);
    }

    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]);
    return applied;
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
    throw failure;
  } finally {
    // After a failure the connection is closed, not reused. Closing it makes Postgres
    // roll back the open transaction and release the lock.
    client.release(failure);
  }
}
