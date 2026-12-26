import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Order } from '../src/modules/orders/orders.schema.js';
import { type RunningServer, startServer } from '../src/server.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_REDIS_URL } from './support/env.js';
import { expectError, silentLog, testConfig } from './support/helpers.js';
import { type Actor, audit, World } from './support/world.js';

// The whole system: real API calls, real jobs, and the worker deciding by itself.
let world: World;
const extraServers: RunningServer[] = [];
async function start(offerSeconds = 30): Promise<void> {
  world = await World.start({ offerSeconds });
}
afterEach(async () => {
  vi.restoreAllMocks();
  expect(await audit(world.db)).toEqual([]);
  for (const server of extraServers.splice(0)) await server.close();
  await world.stop();
});

/** Waits for the rider to be offered something, and says how long that took. */
async function nextOffer(rider: Actor, withinMs = 5_000) {
  const startedAt = performance.now();
  const offer = await vi.waitFor(
    async () => {
      const [first] = await world.offers(rider);
      if (!first) throw new Error('No offer yet');
      return first;
    },
    { timeout: withinMs, interval: 20 },
  );
  return { ...offer, tookMs: performance.now() - startedAt };
}

describe('dispatch through the API', () => {
  it('takes an order from READY to DELIVERED and frees the slot', async () => {
    await start();
    await world.ping(world.rider);
    const { id } = await world.readyOrder();
    const { offer_id, order_id, tookMs } = await nextOffer(world.rider);
    expect(order_id).toBe(id);
    expect(tookMs).toBeLessThan(1_000);

    const accepted = await world.accept(world.rider, offer_id);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ id, status: 'READY', rider_id: world.rider.id });
    expect(await world.activeOrders()).toBe(1);
    expect(await world.offers(world.rider)).toEqual([]);

    expect((await world.setStatus(id, 'PICKED_UP', world.rider)).statusCode).toBe(200);
    // A repeated accept is still fine later on, and still changes nothing.
    expect((await world.accept(world.rider, offer_id)).json()).toMatchObject({
      status: 'PICKED_UP',
    });
    expect((await world.setStatus(id, 'DELIVERED', world.rider)).statusCode).toBe(200);
    expect(await world.activeOrders()).toBe(0);
  });

  it('lists offers in exactly the shape of the brief, to that rider only', async () => {
    await start();
    await world.ping(world.rider, 0.1);
    await world.ping(world.otherRider, 1);
    const { id } = await world.readyOrder();
    const { offer_id } = await nextOffer(world.rider);
    const list = (as: Actor) =>
      world.server.app.inject({
        url: `/api/riders/${world.rider.id}/offers`,
        headers: { authorization: `Bearer ${as.token}` },
      });
    expect((await list(world.rider)).json()).toEqual({ offers: [{ offer_id, order_id: id }] });
    expect(await world.offers(world.otherRider)).toEqual([]);
    expectError(await list(world.otherRider), 403, 'FORBIDDEN');
    expectError(await list(world.customer), 403, 'FORBIDDEN');
    expectError(await world.accept(world.otherRider, offer_id), 409, 'OFFER_NOT_YOURS');
    expectError(await world.accept(world.rider, randomUUID()), 404, 'OFFER_NOT_FOUND');
  });

  it('moves to the next rider when time runs out, and refuses the late accept', async () => {
    await start(1);
    await world.ping(world.rider, 0.1);
    await world.ping(world.otherRider, 1);
    const { id } = await world.readyOrder();
    const missed = await nextOffer(world.rider);
    const moved = await nextOffer(world.otherRider, 2_000);
    expect(moved.order_id).toBe(id);
    expect(moved.tookMs).toBeGreaterThan(800);

    expectError(await world.accept(world.rider, missed.offer_id), 409, 'OFFER_EXPIRED');
    expect((await world.accept(world.otherRider, moved.offer_id)).statusCode).toBe(200);
    expectError(await world.accept(world.rider, missed.offer_id), 409, 'OFFER_EXPIRED');
  });

  it('closes the offer when the restaurant cancels', async () => {
    await start();
    await world.ping(world.rider);
    const { id } = await world.readyOrder();
    const { offer_id } = await nextOffer(world.rider);
    await world.setStatus(id, 'CANCELLED', world.restaurant);
    expect(await world.offers(world.rider)).toEqual([]);
    expectError(await world.accept(world.rider, offer_id), 409, 'ORDER_NOT_AVAILABLE');
  });

  it('offers a waiting order as soon as a rider comes online', async () => {
    await start();
    const { id } = await world.readyOrder();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await world.ping(world.rider);
    expect((await nextOffer(world.rider)).order_id).toBe(id);
  });

  it('offers a waiting order as soon as a delivery frees a slot', async () => {
    await start();
    await world.db.query('UPDATE riders SET capacity = 1');
    await world.ping(world.rider);
    const first = await world.readyOrder();
    await world.accept(world.rider, (await nextOffer(world.rider)).offer_id);
    const second = await world.readyOrder();
    await world.setStatus(first.id, 'PICKED_UP', world.rider);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await world.offers(world.rider)).toEqual([]); // full, so the order waits

    await world.setStatus(first.id, 'DELIVERED', world.rider);
    expect((await nextOffer(world.rider)).order_id).toBe(second.id);
  });
});

describe('signals', () => {
  it('are sent for READY, DELIVERED and CANCELLED, after the change is saved', async () => {
    await start();
    const add = vi.spyOn(Queue.prototype, 'add');
    const names = () => add.mock.calls.map(([name]) => String(name));

    const { id } = await world.newOrder();
    await world.pay(id);
    await world.setStatus(id, 'ACCEPTED', world.restaurant);
    expect(names()).toEqual([]);
    await world.setStatus(id, 'READY', world.restaurant);
    expect(names()).toEqual(['dispatch']);
    await world.setStatus(id, 'CANCELLED', world.restaurant);
    expect(names()).toEqual(['dispatch', 'sweep']);

    // An offer also sets a timer that looks at the order again when its 30 seconds are over.
    add.mockClear();
    await world.ping(world.rider);
    const offered = await world.readyOrder();
    await nextOffer(world.rider);
    await vi.waitFor(() => {
      expect(add).toHaveBeenCalledWith('dispatch', { orderId: offered.id }, { delay: 30_050 });
    });
    await world.setStatus(offered.id, 'CANCELLED', world.restaurant);

    const carried = await world.orderIn('READY');
    await world.db.query(
      `INSERT INTO offers (order_id, rider_id, status, expires_at, resolved_at)
       VALUES ($1, $2, 'ACCEPTED', now() + interval '1 second', now())`,
      [carried.id, world.rider.id],
    );
    add.mockClear();
    await world.setStatus(carried.id, 'PICKED_UP', world.rider);
    await world.setStatus(carried.id, 'DELIVERED', world.rider);
    expect(names()).toEqual(['sweep']);
  });
});

describe('when things go wrong', () => {
  it('still answers and still dispatches when queueing fails', async () => {
    await start();
    await world.ping(world.rider);
    vi.spyOn(Queue.prototype, 'add').mockRejectedValue(new Error('Redis said no'));
    const order = await world.readyOrder();
    expect(order.status).toBe('READY');
    expect((await nextOffer(world.rider)).order_id).toBe(order.id); // found by the sweep
  });

  it('makes one offer when the same job arrives 20 times', async () => {
    await start();
    await world.ping(world.rider);
    const { id } = await world.readyOrder();
    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: true });
    const queue = new Queue('dispatch', { connection: redis });
    await Promise.all(
      Array.from({ length: 20 }, () => queue.add('dispatch', { orderId: id })),
    );
    await vi.waitFor(async () => {
      expect(await queue.getJobCountByTypes('wait', 'active')).toBe(0);
    });
    await queue.close();
    await redis.quit();
    expect(await world.offers(world.rider)).toHaveLength(1);
  });

  it('carries on after Redis restarts empty in the middle of an offer', async () => {
    await start(1);
    await world.ping(world.rider, 0.1);
    const { id } = await world.readyOrder();
    await nextOffer(world.rider);

    // No keys left, and every connection dropped: timers, jobs and positions are all gone.
    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    await redis.flushdb();
    await redis.call('CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes');
    await redis.quit();

    await vi.waitFor(
      async () => {
        expect((await world.ping(world.otherRider, 1)).statusCode).toBe(200);
      },
      { timeout: 5_000 },
    );
    expect((await nextOffer(world.otherRider, 10_000)).order_id).toBe(id);
  });

  it('carries on after the app restarts while an offer is open', async () => {
    await start(2);
    await world.ping(world.rider, 0.1);
    await world.ping(world.otherRider, 1);
    const { id } = await world.readyOrder();
    const missed = await nextOffer(world.rider);
    await world.server.close();

    const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
    const timers = await redis.keys('bull:dispatch:*');
    await redis.del(timers); // the worst case: the timer job is lost as well
    await redis.quit();
    await new Promise((resolve) => setTimeout(resolve, 2_000)); // the offer expires meanwhile

    const again = await startServer(testConfig({ evalHooksEnabled: true, offerSeconds: 30 }));
    Object.assign(world, { server: again });
    const moved = await nextOffer(world.otherRider);
    expect(moved.order_id).toBe(id);
    expectError(await world.accept(world.rider, missed.offer_id), 409, 'OFFER_EXPIRED');
  });

  it('stays correct with two complete servers running', async () => {
    await start();
    extraServers.push(await startServer(testConfig()));
    await world.ping(world.rider, 0.1);
    await world.ping(world.otherRider, 0.2);
    await world.db.query('UPDATE riders SET capacity = 4');
    const orders = await Promise.all(Array.from({ length: 12 }, () => world.readyOrder()));

    const delivered = new Set<string>();
    const work = async (rider: Actor) => {
      for (const { offer_id, order_id } of await world.offers(rider)) {
        expect((await world.accept(rider, offer_id)).statusCode).toBe(200);
        for (const status of ['PICKED_UP', 'DELIVERED']) {
          expect((await world.setStatus(order_id, status, rider)).statusCode).toBe(200);
        }
        expect(delivered.has(order_id)).toBe(false);
        delivered.add(order_id);
      }
    };
    await vi.waitFor(
      async () => {
        await Promise.all([work(world.rider), work(world.otherRider)]);
        expect(delivered.size).toBe(12);
      },
      { timeout: 12_000, interval: 20 },
    );
    for (const { id } of orders) {
      expect((await world.read(id, world.admin)).json<Order>().status).toBe('DELIVERED');
    }
  });
});
