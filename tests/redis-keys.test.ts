import type { Redis } from 'ioredis';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_REDIS_URL } from './support/env.js';
import { expectError, silentLog } from './support/helpers.js';
import { audit, World } from './support/world.js';

let world: World;
let redis: Redis;
beforeEach(async () => {
  world = await World.start({ offerSeconds: 1 });
  redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
});
afterEach(async () => {
  await redis.quit();
  await world.stop();
});

/** The only keys that may stay. There is one of each, however many orders and riders there are. */
const PERMANENT = [
  /^riders:(positions|last-seen)$/, // silent riders are removed from both
  /^bull:(dispatch|system):(id|meta|delayed|repeat)$/,
  /^bull:(dispatch|system):events$/, // BullMQ trims it to about 10,000 entries
  /^bull:(dispatch:repeat:sweep|system:repeat:heartbeat)(:\d+)?$/, // the two schedules
];

async function leftovers(): Promise<string[]> {
  const found: string[] = [];
  for (const key of await redis.keys('*')) {
    const neverExpires = (await redis.pttl(key)) === -1;
    if (neverExpires && !PERMANENT.some((allowed) => allowed.test(key))) found.push(key);
  }
  return found;
}

it('leaves nothing in Redis that stays forever', async () => {
  // One order that is delivered, and one whose offer runs out before the order is cancelled.
  await world.ping(world.rider);
  const delivered = await world.readyOrder();
  const [offer] = await vi.waitFor(async () => {
    const offers = await world.offers(world.rider);
    expect(offers).toHaveLength(1);
    return offers;
  });
  await world.accept(world.rider, offer?.offer_id ?? '');
  await world.setStatus(delivered.id, 'PICKED_UP', world.rider);
  await world.setStatus(delivered.id, 'DELIVERED', world.rider);
  const cancelled = await world.readyOrder();
  await vi.waitFor(async () => {
    const { rows } = await world.db.query(
      `SELECT 1 FROM offers WHERE order_id = $1 AND status = 'EXPIRED'`,
      [cancelled.id],
    );
    expect(rows).toHaveLength(1);
  }, 5_000);
  await world.setStatus(cancelled.id, 'CANCELLED', world.restaurant);

  // A wrong login is counted by the rate limits.
  const login = await world.server.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email: 'nobody@example.com', password: 'wrong-password' },
  });
  expectError(login, 401, 'INVALID_CREDENTIALS');
  expect(await redis.keys('limit:*')).not.toEqual([]);

  await vi.waitFor(async () => { expect(await leftovers()).toEqual([]); }, {
    timeout: 8_000,
    interval: 100,
  });
  expect(await audit(world.db)).toEqual([]);
});
