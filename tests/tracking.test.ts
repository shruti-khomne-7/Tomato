import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { PassThrough, Writable } from 'node:stream';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { LocationStore } from '../src/modules/locations/location-store.js';
import type { TrackedOrder } from '../src/modules/orders/orders.schema.js';
import { Tracking } from '../src/modules/tracking/tracking.js';
import { connectRedis } from '../src/shared/redis.js';
import { TEST_REDIS_URL } from './support/env.js';
import { silentLog } from './support/helpers.js';
import { Viewer } from './support/stream.js';
import { type Actor, NEAR, World } from './support/world.js';

let world: World;
let redis: Redis;
beforeAll(async () => {
  world = await World.start();
  redis = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: false });
});
afterAll(async () => {
  await redis.quit();
  await world.stop();
});

const urlOf = (id: string) => `${world.server.app.listeningOrigin}/api/orders/${id}/track`;
const watch = (id: string, as: Actor, headers: Record<string, string> = {}) =>
  Viewer.open(urlOf(id), { authorization: `Bearer ${as.token}`, ...headers });
const readTracked = async (id: string) =>
  (await world.read(id, world.customer)).json<TrackedOrder>();

/** An order that world.rider has accepted, with that rider online. */
async function assignedOrder(): Promise<string> {
  await world.ping(world.rider, 0.5);
  const { id } = await world.readyOrder();
  const offer = await vi.waitFor(async () => {
    const found = (await world.offers(world.rider)).find((open) => open.order_id === id);
    if (!found) throw new Error('No offer yet');
    return found;
  });
  expect((await world.accept(world.rider, offer.offer_id)).statusCode).toBe(200);
  return id;
}

describe('following an order', () => {
  it('shows every step from placed to delivered, then closes', async () => {
    await world.ping(world.rider, 0.5);
    const { id } = await world.newOrder();
    const viewer = await watch(id, world.customer);
    expect(viewer.status).toBe(200);
    expect(viewer.headers).toMatchObject({
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });

    const snapshot = await viewer.next((update) => update.type === 'snapshot');
    expect(snapshot).toMatchObject({
      order_id: id,
      status: 'PLACED',
      rider_id: null,
      rider_location: null, // a rider is nearby, but not on this order
    });
    expect(snapshot.eta_seconds).toBeGreaterThan(0);

    await world.pay(id);
    await world.setStatus(id, 'ACCEPTED', world.restaurant);
    await viewer.next((update) => update.type === 'status' && update.status === 'ACCEPTED');
    await world.setStatus(id, 'READY', world.restaurant);
    await viewer.next((update) => update.type === 'status' && update.status === 'READY');

    const offer = await vi.waitFor(async () => {
      const [first] = await world.offers(world.rider);
      if (!first) throw new Error('No offer yet');
      return first;
    });
    await world.accept(world.rider, offer.offer_id);
    const assigned = await viewer.next((update) => update.type === 'rider_assigned');
    expect(assigned).toMatchObject({ rider_id: world.rider.id, rider_location: { online: true } });

    await world.setStatus(id, 'PICKED_UP', world.rider);
    await viewer.next((update) => update.status === 'PICKED_UP');
    await world.ping(world.rider, 0.2);
    const moved = await viewer.next((update) => update.type === 'location');
    expect(moved.rider_location?.lat).toBeCloseTo(NEAR.lat + 0.2 / 111.195, 6);

    await world.setStatus(id, 'DELIVERED', world.rider);
    await viewer.finished();
    expect(viewer.updates.at(-1)).toMatchObject({
      status: 'DELIVERED',
      rider_id: null,
      rider_location: null,
      eta_seconds: null,
      eta_at: null,
    });
    // Later pings of the same rider belong to someone else's order.
    expect(viewer.raw).toMatch(/^retry: 3000\n\n(id: \d+\ndata: \{.*\}\n\n)+$/);
  });

  it('shows an ETA that falls with each ping, in the stream and in GET', async () => {
    const id = await assignedOrder();
    await world.setStatus(id, 'PICKED_UP', world.rider);
    const viewer = await watch(id, world.customer);
    await viewer.next((update) => update.type === 'snapshot');
    for (const km of [3, 2, 1, 0]) await world.ping(world.rider, km);
    await vi.waitFor(() => {
      expect(viewer.updates.filter((update) => update.type === 'location')).toHaveLength(4);
    });
    const etas = viewer.updates
      .filter((update) => update.type === 'location')
      .map((update) => update.eta_seconds ?? NaN);
    expect(etas).toEqual([...etas].sort((a, b) => b - a));
    expect(new Set(etas).size).toBe(4);
    expect(etas.at(-1)).toBe(0);
    expect(await readTracked(id)).toMatchObject({ eta_seconds: 0, eta_minutes: 0 });
    viewer.leave();
    await world.setStatus(id, 'DELIVERED', world.rider);
    expect(await readTracked(id)).toMatchObject({ rider_location: null, eta_at: null });
  });

  it('sends the state again after a finished order, then tells the browser to stop', async () => {
    const { id } = await world.newOrder();
    await world.setStatus(id, 'CANCELLED', world.customer);
    const first = await watch(id, world.customer);
    await first.finished();
    expect(first.updates).toHaveLength(1);
    expect(first.updates[0]).toMatchObject({ type: 'snapshot', status: 'CANCELLED' });

    // This header is what EventSource adds when it reconnects.
    const second = await watch(id, world.customer, { 'last-event-id': '1' });
    expect(second.status).toBe(204);
  });
});

describe('who may follow', () => {
  it('is the customer, the restaurant, the assigned rider and an admin', async () => {
    const id = await assignedOrder();
    for (const as of [world.customer, world.restaurant, world.rider, world.admin]) {
      const viewer = await watch(id, as);
      expect((await viewer.next(() => true)).order_id).toBe(id);
      viewer.leave();
    }
    for (const as of [world.otherCustomer, world.otherRestaurant, world.otherRider]) {
      expect((await watch(id, as)).status).toBe(403);
    }
    expect((await Viewer.open(urlOf(id))).status).toBe(401);
    expect((await watch(randomUUID(), world.admin)).status).toBe(404);
    await world.setStatus(id, 'CANCELLED', world.restaurant);
  });

  it('accepts ?token= here, refuses a bad one, and takes it nowhere else', async () => {
    const { id } = await world.newOrder();
    const viewer = await Viewer.open(`${urlOf(id)}?token=${world.customer.token}`);
    expect((await viewer.next(() => true)).order_id).toBe(id);
    viewer.leave();
    expect((await Viewer.open(`${urlOf(id)}?token=wrong`)).status).toBe(401);
    expect((await Viewer.open(`${urlOf(id)}?token=${world.otherCustomer.token}`)).status).toBe(403);

    const elsewhere = `/api/orders/${id}?token=${world.customer.token}`;
    expect((await world.server.app.inject(elsewhere)).statusCode).toBe(401);
  });

  it('never writes the token to the log', async () => {
    let written = '';
    const logTo = new Writable({
      write(chunk: Buffer, _encoding, done) {
        written += chunk.toString();
        done();
      },
    });
    const app = createApp('trace', logTo);
    app.get('/anything', () => 'ok');
    const headers = { authorization: 'Bearer very-secret' };
    await app.inject({ url: '/anything?token=very-secret', headers });
    await app.inject({ url: '/nope?token=very-secret', headers });
    await app.close();
    expect(written).toContain('"path":"/anything"');
    expect(written).not.toContain('very-secret');
  });
});

describe('reliability', () => {
  it('misses nothing that happens while a viewer connects', async () => {
    for (let round = 0; round < 15; round += 1) {
      const { id } = await world.newOrder();
      const [viewer] = await Promise.all([
        watch(id, world.customer),
        new Promise((resolve) => setTimeout(resolve, round % 5)).then(() =>
          world.setStatus(id, 'CANCELLED', world.customer),
        ),
      ]);
      await viewer.finished(3_000);
      expect(viewer.updates.at(-1)?.status).toBe('CANCELLED');
    }
  });

  function direct(heartbeatMs: number, subscriber: Redis) {
    const locations = new LocationStore(redis, 5);
    return new Tracking({
      db: world.db,
      redis,
      subscriber,
      locations,
      log: silentLog(),
      heartbeatMs,
    });
  }
  /** Stands in for a connection, so a test can decide how fast it is read. */
  const fakeResponse = (highWaterMark?: number) =>
    new PassThrough(highWaterMark === undefined ? {} : { highWaterMark }) as unknown as ServerResponse &
      PassThrough;

  it('repairs a lost message at the next heartbeat', async () => {
    const subscriber = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: true });
    const tracking = direct(50, subscriber);
    const { id } = await world.newOrder();
    const response = fakeResponse();
    let text = '';
    response.on('data', (chunk: Buffer) => {
      text += chunk.toString();
    });
    tracking.open(id, response);
    await vi.waitFor(() => {
      expect(text).toContain('"type":"heartbeat"');
    });
    // Changed behind the API's back, so nothing is published.
    await world.db.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = $1`, [id]);
    await vi.waitFor(() => {
      expect(text).toMatch(/"type":"heartbeat"[^\n]*"status":"CANCELLED"/);
      expect(tracking.viewers).toBe(0);
    });
    subscriber.disconnect();
  });

  it('keeps following after Redis drops the connection', async () => {
    const { id } = await world.newOrder();
    const viewer = await watch(id, world.customer);
    await viewer.next((update) => update.type === 'snapshot');
    await redis.call('CLIENT', 'KILL', 'TYPE', 'pubsub');
    await new Promise((resolve) => setTimeout(resolve, 500));
    await world.setStatus(id, 'CANCELLED', world.customer);
    await viewer.finished();
    expect(viewer.updates.at(-1)).toMatchObject({ type: 'status', status: 'CANCELLED' });
  });

  it('shares one subscription per channel and leaves nothing behind', async () => {
    const id = await assignedOrder();
    const subscriptions = async () => {
      const channels = (await redis.pubsub('CHANNELS', '*')) as string[];
      return channels.filter((name) => name.includes(id) || name.includes(world.rider.id)).sort();
    };
    const viewers = await Promise.all(Array.from({ length: 20 }, () => watch(id, world.customer)));
    await Promise.all(viewers.map((viewer) => viewer.next(() => true)));
    expect(await subscriptions()).toEqual(
      [`order:${id}:changed`, `rider:${world.rider.id}:location`].sort(),
    );
    const counts = await redis.pubsub('NUMSUB', `order:${id}:changed`);
    expect(counts).toEqual([`order:${id}:changed`, 1]);

    for (const viewer of viewers) viewer.leave();
    await vi.waitFor(async () => {
      expect(await subscriptions()).toEqual([]);
    });
    await world.setStatus(id, 'CANCELLED', world.restaurant);
  });

  it('drops a viewer that stops reading', async () => {
    const subscriber = await connectRedis(TEST_REDIS_URL, silentLog(), { offlineQueue: true });
    const tracking = direct(5, subscriber);
    const { id } = await world.newOrder();
    const response = fakeResponse(1); // nobody reads from it
    tracking.open(id, response);
    await vi.waitFor(
      () => {
        expect(response.destroyed).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(tracking.viewers).toBe(0);
    subscriber.disconnect();
  });

  it('does not hold up a shutdown', async () => {
    const other = await World.start();
    const { id } = await other.newOrder();
    const viewer = await Viewer.open(
      `${other.server.app.listeningOrigin}/api/orders/${id}/track?token=${other.customer.token}`,
    );
    await viewer.next(() => true);
    const startedAt = performance.now();
    await other.stop();
    expect(performance.now() - startedAt).toBeLessThan(2_000);
    await viewer.finished();
  });
});
