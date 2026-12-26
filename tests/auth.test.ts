import { createHmac, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ensureAdmin, registerUser } from '../src/modules/auth/auth.service.js';
import {
  registerTokens,
  requireOwnId,
  requireRole,
  type Role,
  signToken,
} from '../src/modules/auth/tokens.js';
import { type RunningServer, startServer } from '../src/server.js';
import { createDatabase, type Database } from '../src/shared/db.js';
import { TEST_DATABASE_URL } from './support/env.js';
import { expectError, silentLog, testConfig } from './support/helpers.js';

interface Session {
  token: string;
  user: { id: string; role: Role; name: string };
}

const config = testConfig();
const PASSWORD = 'correct horse battery';
const newEmail = () => `${randomUUID()}@example.com`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

let server: RunningServer;
let db: Database;
beforeAll(async () => {
  server = await startServer(config);
  db = createDatabase(TEST_DATABASE_URL, silentLog());
});
afterAll(async () => {
  await db.end();
  await server.close();
});

const post = (url: string, payload: object) =>
  server.app.inject({ method: 'POST', url: `/api/auth/${url}`, payload });
const me = (headers: Record<string, string> = {}) =>
  server.app.inject({ url: '/api/auth/me', headers });

describe('register', () => {
  it('creates a customer whose token works, and never returns the password', async () => {
    const response = await post('register', {
      role: 'customer',
      name: '  Asha  ',
      email: newEmail(),
      password: PASSWORD,
    });
    expect(response.statusCode).toBe(201);
    const session = response.json<Session>();
    expect(Object.keys(session).sort()).toEqual(['token', 'user']);
    expect(session.user).toEqual({
      id: expect.any(String) as string,
      role: 'customer',
      name: 'Asha',
    });
    expect((await me(bearer(session.token))).json()).toEqual(session.user);
  });

  it('stores a restaurant with its location and a rider with capacity 2', async () => {
    const account = { name: 'A', password: PASSWORD };
    const restaurant = await post('register', {
      ...account,
      role: 'restaurant',
      email: newEmail(),
      location: { lat: 12.97, lng: 77.59 },
    });
    const rider = await post('register', { ...account, role: 'rider', email: newEmail() });

    const places = await db.query('SELECT lat, lng FROM restaurants WHERE id = $1', [
      restaurant.json<Session>().user.id,
    ]);
    expect(places.rows).toEqual([{ lat: 12.97, lng: 77.59 }]);
    const riders = await db.query('SELECT capacity, active_orders FROM riders WHERE id = $1', [
      rider.json<Session>().user.id,
    ]);
    expect(riders.rows).toEqual([{ capacity: 2, active_orders: 0 }]);
  });

  it('stores a salted hash, not the password', async () => {
    const emails = [newEmail(), newEmail()];
    for (const email of emails) {
      await post('register', { role: 'customer', name: 'A', email, password: PASSWORD });
    }
    const { rows } = await db.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE email = ANY($1)',
      [emails],
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]?.password_hash).not.toContain(PASSWORD);
    expect(rows[0]?.password_hash).not.toBe(rows[1]?.password_hash);
  });

  it('lets only one of two simultaneous sign-ups have an email', async () => {
    const email = newEmail();
    const attempts = [email, email.toUpperCase()].map((address) =>
      post('register', { role: 'customer', name: 'A', email: address, password: PASSWORD }),
    );
    const responses = await Promise.all(attempts);
    const refused = responses.find((response) => response.statusCode !== 201);
    expect(responses.filter((response) => response.statusCode === 201)).toHaveLength(1);
    if (!refused) throw new Error('Both sign-ups succeeded');
    expectError(refused, 409, 'EMAIL_TAKEN');
  });

  it('saves nothing when the second insert fails', async () => {
    const email = newEmail();
    const location = { lat: 999, lng: 0 }; // skips the API check, so the database refuses it
    await expect(
      registerUser(db, { role: 'restaurant', name: 'A', email, password: PASSWORD, location }),
    ).rejects.toThrow('restaurants_lat_check');
    const { rows } = await db.query('SELECT 1 FROM users WHERE email = $1', [email]);
    expect(rows).toEqual([]);
  });

  it.each([
    ['an admin', { role: 'admin' }],
    ['an unknown role', { role: 'boss' }],
    ['no role', { role: undefined }],
    ['a bad email', { email: 'asha' }],
    ['a short password', { password: '1234567' }],
    ['a blank name', { name: '   ' }],
    ['a restaurant without a location', { role: 'restaurant' }],
    ['a rider choosing a capacity', { role: 'rider', capacity: 20 }],
  ])('refuses %s', async (_case, change) => {
    const valid = { role: 'customer', name: 'A', email: newEmail(), password: PASSWORD };
    expectError(await post('register', { ...valid, ...change }), 400, 'VALIDATION_ERROR');
  });
});

describe('login', () => {
  const email = newEmail();
  beforeAll(async () => {
    await post('register', { role: 'rider', name: 'Imran', email, password: PASSWORD });
  });

  it('accepts the right password, whatever the case of the email', async () => {
    const response = await post('login', { email: email.toUpperCase(), password: PASSWORD });
    expect(response.statusCode).toBe(200);
    expect(response.json<Session>().user).toMatchObject({ role: 'rider', name: 'Imran' });
    expect((await me(bearer(response.json<Session>().token))).statusCode).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await post('login', { email, password: 'wrong password' });
    const unknown = await post('login', { email: newEmail(), password: PASSWORD });
    expectError(wrong, 401, 'INVALID_CREDENTIALS');
    expect(unknown.statusCode).toBe(401);
    expect(unknown.body).toBe(wrong.body);
  });
});

describe('tokens', () => {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const seconds = () => Math.floor(Date.now() / 1000);

  // A real account, so a forged token can only be refused for being forged.
  let userId: string;
  beforeAll(async () => {
    const account = { role: 'customer', name: 'A', email: newEmail(), password: PASSWORD };
    userId = (await post('register', account)).json<Session>().user.id;
  });

  /** Builds a token by hand, to make ones our own code never would. */
  function forge({ alg = 'HS256', hash = 'sha256', secret = config.jwtSecret, age = 0 }) {
    const content = `${encode({ alg, typ: 'JWT' })}.${encode({
      sub: userId,
      role: 'customer',
      iat: seconds() - age,
      exp: seconds() - age + 24 * 3600,
    })}`;
    if (alg === 'none') return `${content}.`;
    return `${content}.${createHmac(hash, secret).update(content).digest('base64url')}`;
  }

  it('last 24 hours', () => {
    const token = signToken(server.app, { id: randomUUID(), role: 'rider' });
    const claims = server.app.jwt.decode<{ iat: number; exp: number }>(token);
    expect((claims?.exp ?? 0) - (claims?.iat ?? 0)).toBe(24 * 3600);
  });

  it('are accepted when built by hand with the right secret and algorithm', async () => {
    expect((await me(bearer(forge({})))).statusCode).toBe(200);
  });

  it('are refused when missing or malformed', async () => {
    expectError(await me(), 401, 'UNAUTHENTICATED');
    expectError(await me({ authorization: 'Basic YTpi' }), 401, 'UNAUTHENTICATED');
    expectError(await me(bearer('not.a.token')), 401, 'UNAUTHENTICATED');
  });

  it.each([
    ['is expired', { age: 25 * 3600 }],
    ['is signed with another secret', { secret: 'x'.repeat(40) }],
    ['is unsigned', { alg: 'none' }],
    ['uses another algorithm', { alg: 'HS512', hash: 'sha512' }],
  ])('are refused when the token %s', async (_case, options) => {
    expectError(await me(bearer(forge(options))), 401, 'UNAUTHENTICATED');
  });

  it('are refused when the role inside is changed', async () => {
    const [header, , signature] = signToken(server.app, {
      id: userId,
      role: 'customer',
    }).split('.');
    const changed = encode({ sub: userId, role: 'admin', exp: seconds() + 60 });
    const token = [header, changed, signature].join('.');
    expectError(await me(bearer(token)), 401, 'UNAUTHENTICATED');
  });

  it('are refused once the account is gone', async () => {
    const token = signToken(server.app, { id: randomUUID(), role: 'customer' });
    expectError(await me(bearer(token)), 401, 'UNAUTHENTICATED');
  });
});

describe('guards', () => {
  const ROLES: Role[] = ['customer', 'restaurant', 'rider', 'admin'];
  const id = randomUUID();
  let app: FastifyInstance;

  // These routes exist only here. Later steps put the same guards on real ones.
  beforeAll(async () => {
    app = createApp('silent');
    await registerTokens(app, config.jwtSecret);
    for (const role of ROLES) {
      app.get(`/only/${role}`, { onRequest: requireRole(role) }, () => 'ok');
    }
    app.get('/either', { onRequest: requireRole('restaurant', 'admin') }, () => 'ok');
    app.post<{ Params: { id: string } }>(
      '/riders/:id',
      { onRequest: [requireRole('rider'), requireOwnId] },
      () => 'ok',
    );
    await app.ready();
  });
  afterAll(() => app.close());

  const call = (url: string, role: Role) =>
    app.inject({ url, headers: bearer(signToken(app, { id, role })) });

  it.each(ROLES)('let a %s into its own routes only', async (role) => {
    for (const target of ROLES) {
      const response = await call(`/only/${target}`, role);
      if (target === role) expect(response.statusCode).toBe(200);
      else expectError(response, 403, 'FORBIDDEN');
    }
  });

  it('accept any of several roles', async () => {
    expect((await call('/either', 'admin')).statusCode).toBe(200);
    expect((await call('/either', 'restaurant')).statusCode).toBe(200);
    expectError(await call('/either', 'rider'), 403, 'FORBIDDEN');
  });

  it('let a rider act only as themselves', async () => {
    const headers = bearer(signToken(app, { id, role: 'rider' }));
    const act = (rider: string) =>
      app.inject({ method: 'POST', url: `/riders/${rider}`, headers });
    expect((await act(id)).statusCode).toBe(200);
    expect((await act(id.toUpperCase())).statusCode).toBe(200);
    expectError(await act(randomUUID()), 403, 'FORBIDDEN');
  });

  it('answer 401 before looking at the body', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/riders/${id}`,
      headers: { 'content-type': 'application/json' },
      payload: '{"broken":',
    });
    expectError(response, 401, 'UNAUTHENTICATED');
  });
});

describe('admin account', () => {
  it('is created once, can log in, and follows a password change', async () => {
    const email = newEmail();
    await Promise.all([1, 2].map(() => ensureAdmin(db, { email, password: PASSWORD })));
    const { rows } = await db.query('SELECT role FROM users WHERE email = $1', [email]);
    expect(rows).toEqual([{ role: 'admin' }]);
    expect((await post('login', { email, password: PASSWORD })).json<Session>().user.role).toBe(
      'admin',
    );

    await ensureAdmin(db, { email, password: 'a new long password' });
    expect((await post('login', { email, password: PASSWORD })).statusCode).toBe(401);
    expect((await post('login', { email, password: 'a new long password' })).statusCode).toBe(200);
  });

  it('never takes over an ordinary account', async () => {
    const email = newEmail();
    await post('register', { role: 'customer', name: 'A', email, password: PASSWORD });
    await expect(ensureAdmin(db, { email, password: PASSWORD })).rejects.toThrow('not an admin');
  });
});
