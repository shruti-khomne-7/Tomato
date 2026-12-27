import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import type { Location } from '../../shared/location.js';
import { RateLimitError } from '../../shared/rate-limit.js';
import type { OpenOffer } from '../dispatch/offers.service.js';
import type { Order } from '../orders/orders.schema.js';
import { type Requester, requesterFor } from './requests.js';
import type { Visits } from './visits.js';
import type { Cast, RushState } from './visits.schema.js';

/** Together about 80 requests a second, next to which the contest must still fit. */
const MAX_RUNNING = 2;
const RETRY_AFTER_SECONDS = 60;
const RIDERS = 10;
const ORDERS = 30;
const CAPACITY = 2;
const STEP_MS = 500;
const ORDER_EVERY_MS = 350;
const FINISH_WITHIN_MS = 90_000;
const FORGET_AFTER_MS = 3 * 60 * 60_000;
const KM_PER_DEGREE = 111.195;

interface Rush {
  cast: Cast;
  startedAt: number;
  endedAt: number | null;
  /** The most riders ever seen over capacity at one moment. */
  overCapacity: number;
  stopping: AbortController;
  finished: Promise<void>;
}

/** A small rush: 10 riders and 30 orders, played on the server so a slow phone can watch it. */
export class Rushes {
  private readonly rushes = new Map<string, Rush>();
  private readonly request: Requester;

  constructor(
    private readonly app: FastifyInstance,
    private readonly db: Database,
    private readonly visits: Visits,
  ) {
    this.request = requesterFor(app);
  }

  async start(visitId: string): Promise<void> {
    // The counts of visits that are long over are of no use to anyone.
    for (const [id, { endedAt }] of this.rushes) {
      if (endedAt !== null && endedAt < Date.now() - FORGET_AFTER_MS) this.rushes.delete(id);
    }
    const running = [...this.rushes.values()].filter(({ endedAt }) => endedAt === null);
    if (this.rushes.get(visitId)?.endedAt === null) {
      throw new AppError(409, 'RUSH_RUNNING', 'Your rush is still running');
    }
    if (running.length >= MAX_RUNNING) throw new RateLimitError(RETRY_AFTER_SECONDS);

    const cast = await this.visits.addCast(visitId, {
      riders: RIDERS,
      capacity: CAPACITY,
      purpose: 'rush',
    });
    const rush: Rush = {
      cast,
      startedAt: Date.now(),
      endedAt: null,
      overCapacity: 0,
      stopping: new AbortController(),
      finished: Promise.resolve(),
    };
    this.rushes.set(visitId, rush);
    rush.finished = this.play(visitId, rush)
      .catch((error: unknown) => {
        this.app.log.info({ err: error }, 'demo rush ended early');
      })
      .finally(() => {
        rush.stopping.abort();
        rush.endedAt = Date.now();
      });
  }

  /** Counted in the database at this moment, not by the players. */
  async state(visitId: string): Promise<RushState> {
    const rush = this.rushes.get(visitId);
    if (!rush) throw new AppError(404, 'NO_RUSH', 'Start a rush first');
    const counts = await this.count(rush);
    const { endedAt, startedAt } = rush;
    return {
      phase: endedAt === null ? 'running' : counts.delivered === ORDERS ? 'done' : 'failed',
      seconds: Math.round(((endedAt ?? Date.now()) - startedAt) / 1000),
      riders: RIDERS,
      orders: ORDERS,
      ...counts,
      riders_over_capacity: rush.overCapacity,
    };
  }

  /** Stops the rush of a visit that ends. */
  async stop(visitId: string): Promise<void> {
    const rush = this.rushes.get(visitId);
    rush?.stopping.abort();
    await rush?.finished;
    this.rushes.delete(visitId);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.rushes.keys()].map((visitId) => this.stop(visitId)));
  }

  private async count({ cast }: Rush) {
    const { rows } = await this.db.query<{
      placed: number;
      delivered: number;
      double_assignments: number;
    }>(
      `SELECT count(*)::int AS placed,
              (count(*) FILTER (WHERE o.status = 'DELIVERED'))::int AS delivered,
              (count(*) FILTER (WHERE (SELECT count(*) FROM offers f
                 WHERE f.order_id = o.id AND f.status = 'ACCEPTED') > 1))::int AS double_assignments
       FROM orders o WHERE o.customer_id = $1`,
      [cast.customer.id],
    );
    return rows[0] ?? { placed: 0, delivered: 0, double_assignments: 0 };
  }

  private async play(visitId: string, rush: Rush): Promise<void> {
    const { cast, stopping } = rush;
    const pause = (ms: number) => sleep(ms, undefined, { signal: stopping.signal });
    const isOn = () => !stopping.signal.aborted;
    const until = Date.now() + FINISH_WITHIN_MS;

    const watch = async () => {
      while (isOn() && Date.now() < until) {
        rush.overCapacity = Math.max(rush.overCapacity, await this.ridersOverCapacity(cast));
        if ((await this.count(rush)).delivered === ORDERS) break;
        await pause(STEP_MS);
      }
      stopping.abort(); // everybody else goes home
    };
    const homes = new Map<string, Location>();
    const order = async (index: number) => {
      await pause(1_000 + index * ORDER_EVERY_MS);
      await this.readyOrder(visitId, cast, homes);
    };
    // Whoever is interrupted by the end is simply done.
    const quietly = (work: Promise<void>) =>
      work.catch((error: unknown) => {
        if (isOn()) throw error;
      });
    await Promise.all([
      quietly(watch()),
      ...cast.riders.map((rider) => quietly(this.ride(rider, cast, homes, pause, isOn))),
      ...Array.from({ length: ORDERS }, (_, index) => quietly(order(index))),
    ]);
  }

  private async readyOrder(visitId: string, cast: Cast, homes: Map<string, Location>) {
    const { customer, restaurant, restaurant_location: kitchen } = cast;
    const delivery = nearby(kitchen, 2);
    const { id } = await this.request<Order>(customer.token, 'POST', '/api/orders', {
      headers: { 'idempotency-key': randomUUID() },
      payload: {
        restaurant_id: restaurant.id,
        items: [{ name: 'Masala dosa', quantity: 1, price: 120 }],
        delivery,
      },
    });
    homes.set(id, delivery);
    await this.visits.pay(visitId, id, 'valid');
    for (const status of ['ACCEPTED', 'READY']) {
      await this.request(restaurant.token, 'POST', `/api/orders/${id}/status`, {
        payload: { status },
      });
    }
  }

  /** One rider: ping, look for offers, accept, and bring everything on one trip. */
  private async ride(
    { id, token }: Cast['riders'][number],
    { restaurant_location: kitchen }: Cast,
    homes: Map<string, Location>,
    pause: (ms: number) => Promise<void>,
    isOn: () => boolean,
  ): Promise<void> {
    const ping = (position: Location) =>
      this.request(token, 'POST', `/api/riders/${id}/location`, { payload: position });
    const setStatus = (orderId: string, status: string) =>
      this.request(token, 'POST', `/api/orders/${orderId}/status`, { payload: { status } });
    let position = nearby(kitchen, 2);

    while (isOn()) {
      await ping(position);
      const { offers } = await this.request<{ offers: OpenOffer[] }>(
        token,
        'GET',
        `/api/riders/${id}/offers`,
      );
      for (const { offer_id } of offers) {
        await this.request(token, 'POST', `/api/riders/${id}/offers/${offer_id}/accept`);
      }
      await pause(STEP_MS);
      if (offers.length === 0) continue;

      await ping(kitchen);
      for (const { order_id } of offers) await setStatus(order_id, 'PICKED_UP');
      for (const { order_id } of offers) {
        await pause(2 * STEP_MS);
        position = homes.get(order_id) ?? kitchen;
        await ping(position);
        await setStatus(order_id, 'DELIVERED');
      }
    }
  }

  private async ridersOverCapacity({ riders }: Cast): Promise<number> {
    const { rows } = await this.db.query<{ over: number }>(
      `SELECT count(*)::int AS over FROM riders r
       WHERE r.id = ANY($1::uuid[]) AND r.capacity < (
         SELECT count(*) FROM orders o
         WHERE o.rider_id = r.id AND o.status IN ('READY', 'PICKED_UP'))`,
      [riders.map(({ id }) => id)],
    );
    return rows[0]?.over ?? 0;
  }
}

/** Somewhere in a square around a place, up to this many km away each way. */
function nearby({ lat, lng }: Location, km: number): Location {
  const shift = () => ((Math.random() * 2 - 1) * km) / KM_PER_DEGREE;
  return { lat: lat + shift(), lng: lng + shift() };
}
