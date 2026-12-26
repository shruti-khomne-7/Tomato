import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActors } from '../src/modules/eval/eval.service.js';
import { type RunningServer, startServer } from '../src/server.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import { TEST_DATABASE_URL } from './support/env.js';
import { expectError, silentLog, testConfig } from './support/helpers.js';

interface Actor {
  id: string;
  token: string;
}
interface Actors {
  riders: (Actor & { capacity: number })[];
  restaurants: Actor[];
  customers: Actor[];
}

const near = { lat: 12.9716, lng: 77.5946 };
let server: RunningServer;
let db: Database;
beforeAll(async () => {
  server = await startServer(testConfig({ evalHooksEnabled: true }));
  db = createDatabase(TEST_DATABASE_URL, silentLog());
});
afterAll(async () => {
  await db.end();
  await server.close();
});

const create = (payload: object) =>
  server.app.inject({ method: 'POST', url: '/api/eval/actors', payload });
const countUsers = async () =>
  (await db.query<{ count: number }>('SELECT count(*)::int AS count FROM users')).rows[0]?.count;

describe('POST /api/eval/actors', () => {
  it('returns exactly the shape in the brief', async () => {
    const response = await create({
      riders: 3,
      restaurants: 2,
      customers: 1,
      near,
      rider_capacity: 4,
    });
    expect(response.statusCode).toBe(201);
    const id = expect.any(String) as string;
    const token = expect.any(String) as string;
    const rider = { id, token, capacity: 4 };
    expect(response.json()).toEqual({
      riders: [rider, rider, rider],
      restaurants: [
        { id, token },
        { id, token },
      ],
      customers: [{ id, token }],
    });
  });

  it('gives each actor a normal token for its own ID and role', async () => {
    const actors = (await create({ riders: 1, restaurants: 1, customers: 1, near })).json<Actors>();
    const expected = [
      ['rider', actors.riders[0]],
      ['restaurant', actors.restaurants[0]],
      ['customer', actors.customers[0]],
    ] as const;
    for (const [role, actor] of expected) {
      const response = await server.app.inject({
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${actor?.token ?? ''}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: actor?.id, role });
    }
  });

  it('places every restaurant exactly at "near" and stores the capacity', async () => {
    const actors = (
      await create({ riders: 2, restaurants: 3, near, rider_capacity: 5 })
    ).json<Actors>();
    const places = await db.query('SELECT lat, lng FROM restaurants WHERE id = ANY($1)', [
      actors.restaurants.map((restaurant) => restaurant.id),
    ]);
    expect(places.rows).toEqual([near, near, near]);
    const riders = await db.query('SELECT capacity FROM riders WHERE id = ANY($1)', [
      actors.riders.map((rider) => rider.id),
    ]);
    expect(riders.rows).toEqual([{ capacity: 5 }, { capacity: 5 }]);
  });

  it('gives actors no email or password', async () => {
    const [customer] = (await create({ customers: 1, near })).json<Actors>().customers;
    const { rows } = await db.query('SELECT email, password_hash FROM users WHERE id = $1', [
      customer?.id,
    ]);
    expect(rows).toEqual([{ email: null, password_hash: null }]);
  });

  it('defaults to no actors and a capacity of 2', async () => {
    expect((await create({ near })).json()).toEqual({ riders: [], restaurants: [], customers: [] });
    expect((await create({ riders: 1, near })).json<Actors>().riders[0]?.capacity).toBe(2);
  });

  it.each([
    ['no "near"', { near: undefined }],
    ['a latitude off the map', { near: { lat: 91, lng: 0 } }],
    ['a negative count', { riders: -1 }],
    ['a count over 500', { customers: 501 }],
    ['half a restaurant', { restaurants: 1.5 }],
    ['a count sent as text', { riders: '3' }],
    ['a capacity of 0', { rider_capacity: 0 }],
    ['a capacity over 20', { rider_capacity: 21 }],
  ])('refuses %s and creates nothing', async (_case, change) => {
    const before = await countUsers();
    const response = await create({ riders: 1, restaurants: 1, customers: 1, near, ...change });
    expectError(response, 400, 'VALIDATION_ERROR');
    expect(await countUsers()).toBe(before);
  });

  it('saves nothing when creation fails halfway', async () => {
    const before = await countUsers();
    // Capacity 0 skips the API check, so the riders insert fails after the users insert worked.
    await expect(
      createActors(db, { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 0 }),
    ).rejects.toThrow('riders_capacity_check');
    expect(await countUsers()).toBe(before);
  });

  it('does not exist when the flag is off', async () => {
    const off = await startServer(testConfig({ evalHooksEnabled: false }));
    try {
      const response = await off.app.inject({
        method: 'POST',
        url: '/api/eval/actors',
        payload: { near },
      });
      expectError(response, 404, 'NOT_FOUND');
      expect((await off.app.inject('/docs/json')).body).not.toContain('/api/eval/actors');
    } finally {
      await off.close();
    }
  });
});
