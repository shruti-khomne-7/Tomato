import { randomUUID } from 'node:crypto';
import { type Database, inTransaction } from '../../shared/db.js';
import type { ActorRequest } from './eval.schema.js';

export interface ActorIds {
  riders: string[];
  restaurants: string[];
  customers: string[];
}

const newIds = (count: number): string[] => Array.from({ length: count }, () => randomUUID());

/**
 * Creates test users in one transaction. Each table gets one INSERT however many rows there are.
 * They have no email or password, so nothing is hashed and only their tokens let them in.
 */
export async function createActors(db: Database, request: ActorRequest): Promise<ActorIds> {
  const ids: ActorIds = {
    riders: newIds(request.riders),
    restaurants: newIds(request.restaurants),
    customers: newIds(request.customers),
  };

  await inTransaction(db, async (tx) => {
    await tx.query(
      `INSERT INTO users (id, role, name)
       SELECT id, 'rider', 'Eval rider' FROM unnest($1::uuid[]) AS id
       UNION ALL SELECT id, 'restaurant', 'Eval restaurant' FROM unnest($2::uuid[]) AS id
       UNION ALL SELECT id, 'customer', 'Eval customer' FROM unnest($3::uuid[]) AS id`,
      [ids.riders, ids.restaurants, ids.customers],
    );
    await tx.query(
      'INSERT INTO riders (id, capacity) SELECT id, $2 FROM unnest($1::uuid[]) AS id',
      [ids.riders, request.rider_capacity],
    );
    await tx.query(
      'INSERT INTO restaurants (id, lat, lng) SELECT id, $2, $3 FROM unnest($1::uuid[]) AS id',
      [ids.restaurants, request.near.lat, request.near.lng],
    );
  });
  return ids;
}
