import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LocationStore } from '../src/modules/locations/location-store.js';
import type { OrderStatus } from '../src/modules/orders/orders.schema.js';
import { classifyDelay, type DelayReason } from '../src/modules/support/delay.js';
import type { LateOrders } from '../src/modules/support/late-orders.js';
import { loadFacts } from '../src/modules/tracking/order-facts.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_REDIS_URL } from './support/env.js';
import { expectError, silentLog } from './support/helpers.js';
import { type Actor, World } from './support/world.js';

let world: World;
beforeAll(async () => {
  world = await World.start();
});
afterAll(() => world.stop());
beforeEach(async () => {
  await world.db.query('TRUNCATE orders CASCADE');
});

/** When each stage ended, in minutes ago. Leaving one out means it has not happened. */
interface History {
  placed: number;
  paid?: number;
  accepted?: number;
  ready?: number;
  assigned?: number;
  pickedUp?: number;
  delivered?: number;
}

/** Writes an order with exactly this past, promised 40 minutes after it was placed. */
async function orderWith(history: History): Promise<string> {
  const { id } = await world.newOrder();
  const steps: [OrderStatus, number | undefined, string][] = [
    ['ACCEPTED', history.accepted, world.restaurant.id],
    ['READY', history.ready, world.restaurant.id],
    ['PICKED_UP', history.pickedUp, world.rider.id],
    ['DELIVERED', history.delivered, world.rider.id],
  ];
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  let status: OrderStatus = 'PLACED';
  for (const [next, minutes, actor] of steps) {
    if (minutes === undefined) continue;
    await world.db.query(
      `INSERT INTO order_events (order_id, from_status, to_status, actor_id, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, status, next, actor, ago(minutes)],
    );
    status = next;
  }
  await world.db.query(
    `UPDATE orders SET created_at = $2, promised_at = $3, paid_at = $4, status = $5, rider_id = $6,
                       status_changed_at = $7 WHERE id = $1`,
    [
      id,
      ago(history.placed),
      ago(history.placed - 40),
      history.paid === undefined ? null : ago(history.paid),
      status,
      history.assigned === undefined ? null : world.rider.id,
      ago(history.delivered ?? 0),
    ],
  );
  if (history.assigned !== undefined) {
    await world.db.query(
      `INSERT INTO offers (order_id, rider_id, status, created_at, expires_at, resolved_at)
       VALUES ($1, $2, 'ACCEPTED', $3, $4, $5)`,
      [id, world.rider.id, ago(history.assigned + 0.2), ago(history.assigned), ago(history.assigned)],
    );
  }
  return id;
}

async function delayOf(id: string) {
  const redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
  const [facts] = await loadFacts(world.db, new LocationStore(redis, 5), [id]);
  await redis.quit();
  if (!facts) throw new Error('No such order');
  return classifyDelay(facts);
}

describe('delay reasons', () => {
  const cases: [DelayReason, string, History][] = [
    ['PAYMENT_PENDING', 'nobody has paid', { placed: 30 }],
    ['RESTAURANT_SLOW_TO_ACCEPT', 'the restaurant has not answered', { placed: 30, paid: 29 }],
    ['KITCHEN_SLOW', 'the food is still not ready', { placed: 45, paid: 44, accepted: 42 }],
    ['NO_RIDER_FOUND', 'no rider has taken it', { placed: 45, paid: 44, accepted: 42, ready: 30 }],
    [
      'KITCHEN_SLOW',
      'the kitchen lost the time, though a rider has it now',
      { placed: 60, paid: 59, accepted: 58, ready: 10, assigned: 9, pickedUp: 5 },
    ],
    [
      'RIDER_SLOW',
      'the ride took too long',
      { placed: 80, paid: 79, accepted: 78, ready: 65, assigned: 64, pickedUp: 60, delivered: 5 },
    ],
    ['NOT_LATE', 'it was just placed', { placed: 0 }],
    [
      'NOT_LATE',
      'it arrived in time',
      { placed: 30, paid: 29, accepted: 28, ready: 14, assigned: 13, pickedUp: 11, delivered: 2 },
    ],
  ];
  it.each(cases)('is %s when %s', async (reason, _when, history) => {
    const delay = await delayOf(await orderWith(history));
    expect(delay.reason).toBe(reason);
    if (reason === 'NOT_LATE') expect(delay.lateMinutes).toBe(0);
    else expect(delay.lateMinutes).toBeGreaterThan(0);
  });

  it('tells a silent rider from a slow one', async () => {
    const id = await orderWith({
      placed: 60,
      paid: 59,
      accepted: 58,
      ready: 45,
      assigned: 44,
      pickedUp: 40,
    });
    expect((await delayOf(id)).reason).toBe('RIDER_OFFLINE');
    await world.ping(world.rider, 1);
    expect((await delayOf(id)).reason).toBe('RIDER_SLOW');
  });

  it('is not late once cancelled', async () => {
    const id = await orderWith({ placed: 100 });
    await world.setStatus(id, 'CANCELLED', world.customer);
    expect((await delayOf(id)).reason).toBe('NOT_LATE');
  });
});

describe('GET /api/admin/late-orders', () => {
  const list = (as: Actor) =>
    world.server.app.inject({
      url: '/api/admin/late-orders',
      headers: { authorization: `Bearer ${as.token}` },
    });

  it('counts late orders by reason and lists them, latest first', async () => {
    const kitchen = await orderWith({ placed: 60, paid: 59, accepted: 58 });
    const worse = await orderWith({ placed: 90, paid: 89, accepted: 88 });
    const unpaid = await orderWith({ placed: 30 });
    await orderWith({ placed: 0 });

    const report = (await list(world.admin)).json<LateOrders>();
    expect(report.total).toBe(3);
    expect(report.counts).toEqual({
      PAYMENT_PENDING: 1,
      RESTAURANT_SLOW_TO_ACCEPT: 0,
      KITCHEN_SLOW: 2,
      NO_RIDER_FOUND: 0,
      RIDER_OFFLINE: 0,
      RIDER_SLOW: 0,
    });
    expect(report.orders.map((order) => order.order_id)).toEqual([worse, kitchen, unpaid]);
    expect(report.orders[0]).toMatchObject({ status: 'ACCEPTED', reason: 'KITCHEN_SLOW' });
  });

  it('is for admins only', async () => {
    for (const as of [world.customer, world.restaurant, world.rider]) {
      expectError(await list(as), 403, 'FORBIDDEN');
    }
  });
});
