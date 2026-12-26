import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { Config } from '../../shared/config.js';
import { type Database, inTransaction } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import type { Registration, User } from './auth.schema.js';
import { hashPassword, verifyPassword } from './password.js';

/** Riders cannot choose their own capacity. */
const DEFAULT_RIDER_CAPACITY = 2;

export async function registerUser(db: Database, input: Registration): Promise<User> {
  // Hashed before the transaction, so no connection is held during the slow part.
  const passwordHash = await hashPassword(input.password);

  try {
    return await inTransaction(db, async (tx) => {
      const { rows } = await tx.query<User>(
        `INSERT INTO users (role, name, email, password_hash) VALUES ($1, $2, $3, $4)
         RETURNING id, role, name`,
        [input.role, input.name, input.email, passwordHash],
      );
      const [user] = rows;
      if (!user) throw new Error('INSERT returned no user');

      if (input.role === 'rider') {
        await tx.query('INSERT INTO riders (id, capacity) VALUES ($1, $2)', [
          user.id,
          DEFAULT_RIDER_CAPACITY,
        ]);
      } else if (input.role === 'restaurant') {
        await tx.query('INSERT INTO restaurants (id, lat, lng) VALUES ($1, $2, $3)', [
          user.id,
          input.location.lat,
          input.location.lng,
        ]);
      }
      return user;
    });
  } catch (error) {
    // The unique index decides, so two sign-ups at the same moment cannot both win.
    if (error instanceof pg.DatabaseError && error.constraint === 'users_email_key') {
      throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw error;
  }
}

// Checked when the email is unknown, so that answer takes as long as a wrong password.
const unknownUserHash = hashPassword(randomUUID());

export async function logIn(db: Database, email: string, password: string): Promise<User> {
  const { rows } = await db.query<User & { password_hash: string }>(
    'SELECT id, role, name, password_hash FROM users WHERE lower(email) = lower($1)',
    [email],
  );
  const [found] = rows;
  const matches = await verifyPassword(password, found?.password_hash ?? (await unknownUserHash));
  if (!found || !matches) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is wrong');
  }
  return { id: found.id, role: found.role, name: found.name };
}

export async function findUser(db: Database, id: string): Promise<User | undefined> {
  const { rows } = await db.query<User>('SELECT id, role, name FROM users WHERE id = $1', [id]);
  return rows[0];
}

/** Creates the configured admin, or updates its password if that has changed. */
export async function ensureAdmin(
  db: Database,
  { email, password }: NonNullable<Config['admin']>,
): Promise<void> {
  const { rows } = await db.query<{ id: string; role: string; password_hash: string }>(
    'SELECT id, role, password_hash FROM users WHERE lower(email) = lower($1)',
    [email],
  );
  const [existing] = rows;

  if (!existing) {
    // Another instance starting at the same moment may insert it first. That is fine.
    await db.query(
      `INSERT INTO users (role, name, email, password_hash) VALUES ('admin', 'Admin', $1, $2)
       ON CONFLICT (lower(email)) DO NOTHING`,
      [email, await hashPassword(password)],
    );
    return;
  }
  if (existing.role !== 'admin') {
    throw new Error('ADMIN_EMAIL belongs to an account that is not an admin');
  }
  if (!(await verifyPassword(password, existing.password_hash))) {
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [
      await hashPassword(password),
      existing.id,
    ]);
  }
}
