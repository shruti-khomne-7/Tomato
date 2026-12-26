import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, RateLimiter } from '../src/shared/rate-limit.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_REDIS_URL } from './support/env.js';
import { expectError, silentLog } from './support/helpers.js';
import { type Actor, NEAR, tally, World } from './support/world.js';

let world: World;
beforeAll(async () => {
  world = await World.start({ clientIpHeader: 'x-real-ip' });
});
afterAll(() => world.stop());
beforeEach(async () => {
  const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
  const counters = await redis.keys('limit:*');
  if (counters.length > 0) await redis.del(counters);
  await redis.quit();
});

const times = <T>(count: number, send: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, index) => send(index)));
const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
  world.server.app.inject({ method: 'POST', url, payload, headers });
async function register(): Promise<Actor & { email: string }> {
  const email = `${randomUUID()}@example.com`;
  const response = await post('/api/auth/register', {
    role: 'customer',
    name: 'Asha',
    email,
    password: 'correct horse battery',
  });
  const { token, user } = response.json<{ token: string; user: { id: string } }>();
  return { id: user.id, token, email };
}
const me = (as: Actor) =>
  world.server.app.inject({
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${as.token}` },
  });

describe('contest traffic', () => {
  it('is never limited: 100 riders, 300 orders, webhooks and actors from one address', async () => {
    const made = await post('/api/eval/actors', {
      riders: 100,
      restaurants: 1,
      customers: 1,
      near: NEAR,
      rider_capacity: 2,
    });
    const actors = made.json<Record<'riders' | 'restaurants' | 'customers', Actor[]>>();
    const [customer] = actors.customers;
    const [restaurant] = actors.restaurants;
    if (!customer || !restaurant) throw new Error('No actors');

    // Far more than two minutes of traffic, all at once, and all by the fewest possible users.
    const seen: Record<number, number> = {};
    const count = (statusCodes: Record<number, number>) => {
      for (const [status, amount] of Object.entries(statusCodes)) {
        seen[Number(status)] = (seen[Number(status)] ?? 0) + amount;
      }
    };
    const ids: string[] = [];
    for (let batch = 0; batch < 6; batch += 1) {
      const placed = await times(50, () =>
        world.place({ restaurant_id: restaurant.id }, { as: customer }),
      );
      count(tally(placed));
      ids.push(...placed.map((response) => response.json<{ id: string }>().id));
    }
    for (let batch = 0; batch < 6; batch += 1) {
      const orders = ids.slice(batch * 50, batch * 50 + 50);
      count(tally(await Promise.all(orders.map((id) => world.pay(id)))));
      for (const status of ['ACCEPTED', 'READY']) {
        count(
          tally(await Promise.all(orders.map((id) => world.setStatus(id, status, restaurant)))),
        );
      }
    }
    for (let round = 0; round < 24; round += 1) {
      count(tally(await Promise.all(actors.riders.map((rider) => world.ping(rider)))));
    }
    const [busiest] = actors.riders;
    if (!busiest) throw new Error('No riders');
    for (let round = 0; round < 15; round += 1) {
      const poll = () =>
        world.server.app.inject({
          url: `/api/riders/${busiest.id}/offers`,
          headers: { authorization: `Bearer ${busiest.token}` },
        });
      count(tally(await times(100, poll))); // 1,500 polls by one rider
    }
    count(tally(await times(20, () => post('/api/eval/actors', { riders: 1, near: NEAR }))));

    expect(ids).toHaveLength(300);
    expect(seen).toEqual({ 201: 320, 200: 300 + 600 + 2400 + 1500 });
  }, 60_000);
});

describe('limits', () => {
  it('stop a signed-in user after 600 requests, and say when to come back', async () => {
    const user = await register();
    const responses = await times(605, () => me(user));
    expect(tally(responses)).toEqual({ 200: 600, 429: 5 });
    const refused = responses.find((response) => response.statusCode === 429);
    if (!refused) throw new Error('Nobody was refused');
    expectError(refused, 429, 'RATE_LIMITED');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(60);

    expect((await me(await register())).statusCode).toBe(200); // someone else is unaffected
  });

  it('stop guesses at one password, from any address and in any spelling', async () => {
    const { email } = await register();
    const guess = (index: number) =>
      post(
        '/api/auth/login',
        { email: index % 2 === 0 ? email : email.toUpperCase(), password: 'wrong' },
        { 'x-real-ip': `10.0.0.${index}` },
      );
    expect(tally(await times(13, guess))).toEqual({ 401: 10, 429: 3 });
    const right = { email, password: 'correct horse battery' };
    expect((await post('/api/auth/login', right)).statusCode).toBe(429);
  });

  it('stop one address from hashing passwords all day, but not its neighbour', async () => {
    const login = (address: string) => (index: number) =>
      post(
        '/api/auth/login',
        { email: `${index}-${address}@example.com`, password: 'x' },
        { 'x-real-ip': address },
      );
    expect(tally(await times(63, login('10.1.1.1')))).toEqual({ 401: 60, 429: 3 });
    expect((await login('10.1.1.2')(0)).statusCode).toBe(401);
  }, 60_000);

  it('stop a flood of support questions', async () => {
    const ask = () =>
      post(
        '/api/support/ask',
        { question: 'Where is my order?' },
        { authorization: `Bearer ${world.otherCustomer.token}` },
      );
    expect(tally(await times(33, ask))).toEqual({ 200: 30, 429: 3 });
  });

  it('let everyone through while Redis is down', async () => {
    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    const limiter = new RateLimiter(redis, silentLog());
    redis.disconnect();
    await expect(
      times(20, () => limiter.check(LIMITS.loginPerEmail, 'someone')),
    ).resolves.toHaveLength(20);
  });

  it('start again when the time is over', async () => {
    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    const limiter = new RateLimiter(redis, silentLog());
    const limit = { name: 'test', requests: 1, seconds: 0.2 };
    await limiter.check(limit, 'someone');
    await expect(limiter.check(limit, 'someone')).rejects.toMatchObject({ statusCode: 429 });
    await vi.waitFor(() => limiter.check(limit, 'someone'), { timeout: 1_000, interval: 50 });
    await redis.quit();
  });
});
