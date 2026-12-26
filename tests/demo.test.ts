import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Demos } from '../src/modules/demo/demo.js';
import type { TrackedOrder } from '../src/modules/orders/orders.schema.js';
import { startServer } from '../src/server.js';
import { expectError, type Injected, testConfig } from './support/helpers.js';
import { Viewer } from './support/stream.js';
import { audit, World } from './support/world.js';

let world: World;
let stopped = false;
beforeEach(async () => {
  stopped = false;
  world = await World.start();
});
afterEach(() => (stopped ? world.db.end() : world.stop()));

const demos = (stepMs: number) =>
  new Demos({
    app: world.server.app,
    db: world.db,
    webhookSecret: testConfig().paymentWebhookSecret,
    stepMs,
  });
const startDemo = (): Promise<Injected> =>
  world.server.app.inject({ method: 'POST', url: '/api/demo/orders' });
const statuses = async () => {
  const { rows } = await world.db.query<{ status: string }>('SELECT status FROM orders');
  return rows.map(({ status }) => status);
};

describe('a demo order', () => {
  it('goes through every status by itself, and its stream shows the rider arriving', async () => {
    const fast = demos(20);
    const { order_id, token } = await fast.start();
    const viewer = await Viewer.open(
      `${world.server.app.listeningOrigin}/api/orders/${order_id}/track?token=${token}`,
    );
    await viewer.finished(12_000);
    await fast.idle();

    const seen = viewer.updates.map(({ status }) => status);
    expect([...new Set(seen)]).toEqual(['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED']);
    const riding = viewer.updates.filter(
      ({ type, status }) => type === 'location' && status === 'PICKED_UP',
    );
    const etas = riding.map(({ eta_seconds }) => eta_seconds ?? 0);
    expect(etas.length).toBeGreaterThan(10);
    expect(etas).toEqual([...etas].sort((a, b) => b - a));
    expect(await audit(world.db)).toEqual([]);
  });

  it('never takes an order from a real rider, or gives one its own', async () => {
    await world.ping(world.rider);
    const fast = demos(5);
    await fast.start();
    const real = await world.readyOrder();
    await fast.idle();
    const offers = await world.offers(world.rider);
    expect(offers.map(({ order_id }) => order_id)).toEqual([real.id]);
  });

  it('starts without an account, and the token reads that order only', async () => {
    const reply = await startDemo();
    expect(reply.statusCode).toBe(201);
    const { order_id, token } = reply.json<{ order_id: string; token: string }>();
    const customer = { id: '', token };
    const order = (await world.read(order_id, customer)).json<TrackedOrder>();
    expect(order).toMatchObject({ status: 'PLACED', total: 180 });
    expect(order.restaurant_location).toMatchObject({ lng: order.delivery.lng });
    const other = await world.newOrder();
    expectError(await world.read(other.id, customer), 403, 'FORBIDDEN');
  });

  it('refuses a sixth demo at the same time', async () => {
    const slow = demos(60_000);
    await Promise.all(Array.from({ length: 5 }, () => slow.start()));
    await expect(slow.start()).rejects.toMatchObject({ statusCode: 429, retryAfterSeconds: 20 });
    await slow.stop();
    expect(await statuses()).toEqual(Array(5).fill('CANCELLED'));
  });

  it('is limited per address', async () => {
    const codes: number[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) codes.push((await startDemo()).statusCode);
    expect(codes).toEqual([201, 201, 201, 201, 201, 429, 429]);
    const again = await startDemo();
    expectError(again, 429, 'RATE_LIMITED');
    expect(Number(again.headers['retry-after'])).toBeGreaterThan(20); // the address, not the crowd
  });

  it('leaves no order open when the server stops', async () => {
    await startDemo();
    stopped = true;
    await world.server.close();
    expect(await statuses()).toEqual(['CANCELLED']);
  });

  it('delivers an order that can no longer be cancelled', async () => {
    const paused = demos(20);
    const { order_id, token } = await paused.start();
    const viewer = await Viewer.open(
      `${world.server.app.listeningOrigin}/api/orders/${order_id}/track?token=${token}`,
    );
    await viewer.next(({ status }) => status === 'PICKED_UP');
    await paused.stop();
    expect(await statuses()).toEqual(['DELIVERED']);
    expect(await audit(world.db)).toEqual([]);
  });

  it('does not exist unless the test hooks are on', async () => {
    const server = await startServer(testConfig({ evalHooksEnabled: false }));
    try {
      const reply = await server.app.inject({ method: 'POST', url: '/api/demo/orders' });
      expectError(reply, 404, 'NOT_FOUND');
    } finally {
      await server.close();
    }
  });
});
