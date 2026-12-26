import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { Database } from '../../shared/db.js';
import type { Location } from '../../shared/location.js';
import { RateLimitError } from '../../shared/rate-limit.js';
import { type Caller, signToken } from '../auth/tokens.js';
import type { OpenOffer } from '../dispatch/offers.service.js';
import { createActors } from '../eval/eval.service.js';
import type { Order, OrderStatus } from '../orders/orders.schema.js';
import { changeStatus } from '../orders/orders.service.js';
import { signPayload } from '../payments/signature.js';

/** Each demo pings about once a second, so a few at a time are plenty for a small server. */
const MAX_RUNNING = 5;
const RETRY_AFTER_SECONDS = 20;
const OFFER_WITHIN_MS = 40_000;
/** Pings of the ride to the restaurant, and of the ride to the customer. */
const PICKUP_STEPS = 10;
const DELIVERY_STEPS = 20;

const KM_PER_DEGREE = 111.195;

interface Person extends Caller {
  token: string;
}
interface Cast {
  customer: Person;
  restaurant: Person;
  rider: Person;
  riderStart: Location;
  kitchen: Location;
  home: Location;
}

export interface DemoDependencies {
  app: FastifyInstance;
  db: Database;
  webhookSecret: string;
  /** Milliseconds between two steps. */
  stepMs?: number;
}

/**
 * Plays the customer, restaurant, rider and payment provider of one order, so a visitor can
 * watch a delivery without an account. Every step is an ordinary request to the public routes.
 */
export class Demos {
  private readonly running = new Set<Promise<void>>();
  private readonly stopping = new AbortController();
  private starting = 0;

  constructor(private readonly deps: DemoDependencies) {}

  async start(): Promise<{ order_id: string; token: string }> {
    if (this.running.size + this.starting >= MAX_RUNNING || this.stopping.signal.aborted) {
      throw new RateLimitError(RETRY_AFTER_SECONDS);
    }
    this.starting += 1;
    try {
      const cast = await this.cast();
      const order = await this.request<Order>(cast.customer, 'POST', '/api/orders', {
        headers: { 'idempotency-key': randomUUID() },
        payload: {
          restaurant_id: cast.restaurant.id,
          items: [{ name: 'Tomato rice', quantity: 1, price: 180 }],
          delivery: cast.home,
        },
      });
      const run: Promise<void> = this.play(order, cast)
        .catch((error: unknown) => this.giveUp(order.id, cast, error))
        .finally(() => this.running.delete(run));
      this.running.add(run);
      return { order_id: order.id, token: cast.customer.token };
    } finally {
      this.starting -= 1;
    }
  }

  /** Ends the demos in progress. Call while Postgres is still connected. */
  async stop(): Promise<void> {
    this.stopping.abort();
    await Promise.all(this.running);
  }

  /** Resolves when no demo is running. */
  async idle(): Promise<void> {
    await Promise.all(this.running);
  }

  private async cast(): Promise<Cast> {
    // In the Arabian Sea, somewhere else each time. No real rider is within 5 km, so a demo
    // never takes an order from anyone, and nobody takes the demo's order.
    const kitchen = { lat: 12 + Math.random() * 6, lng: 62 + Math.random() * 6 };
    const north = (km: number) => ({ lat: kitchen.lat + km / KM_PER_DEGREE, lng: kitchen.lng });
    const ids = await createActors(this.deps.db, {
      riders: 1,
      restaurants: 1,
      customers: 1,
      near: kitchen,
      rider_capacity: 1,
    });
    const person = (role: Caller['role'], [id]: string[]): Person => {
      if (id === undefined) throw new Error(`No ${role} was created`);
      const caller = { id, role, isTest: true };
      return { ...caller, token: signToken(this.deps.app, caller) };
    };
    return {
      customer: person('customer', ids.customers),
      restaurant: person('restaurant', ids.restaurants),
      rider: person('rider', ids.riders),
      riderStart: north(-1.2),
      kitchen,
      home: north(2.5),
    };
  }

  private async play(order: Order, cast: Cast): Promise<void> {
    const { restaurant, rider } = cast;
    await this.moveRider(rider, cast.riderStart);
    await this.pause(3);
    await this.pay(order);
    await this.pause(2);
    await this.setStatus(order.id, 'ACCEPTED', restaurant);
    await this.pause(5);
    await this.setStatus(order.id, 'READY', restaurant);

    const offer = await this.waitForOffer(rider, order.id);
    await this.pause(2);
    await this.request(rider, 'POST', `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`);

    await this.ride(rider, cast.riderStart, cast.kitchen, PICKUP_STEPS);
    await this.pause(1);
    await this.setStatus(order.id, 'PICKED_UP', rider);
    await this.ride(rider, cast.kitchen, cast.home, DELIVERY_STEPS);
    await this.pause(1);
    await this.setStatus(order.id, 'DELIVERED', rider);
  }

  /** The mock payment provider. The secret stays on the server. */
  private async pay(order: Order): Promise<void> {
    const payload = JSON.stringify({
      id: randomUUID(),
      type: 'payment.succeeded',
      data: { order_id: order.id, amount: order.total },
    });
    const time = Math.floor(Date.now() / 1000);
    const signature = signPayload(this.deps.webhookSecret, time, Buffer.from(payload));
    await this.request(null, 'POST', '/api/payments/webhook', {
      headers: {
        'content-type': 'application/json',
        'x-signature': `t=${time},v1=${signature.toString('hex')}`,
      },
      payload,
    });
  }

  private async waitForOffer(rider: Person, orderId: string): Promise<OpenOffer> {
    const until = Date.now() + OFFER_WITHIN_MS;
    while (Date.now() < until) {
      const url = `/api/riders/${rider.id}/offers`;
      const { offers } = await this.request<{ offers: OpenOffer[] }>(rider, 'GET', url);
      const offer = offers.find(({ order_id }) => order_id === orderId);
      if (offer) return offer;
      await this.pause(0.5);
    }
    throw new Error('The demo rider was not offered the order');
  }

  private async ride(rider: Person, from: Location, to: Location, steps: number): Promise<void> {
    for (let step = 1; step <= steps; step += 1) {
      await this.pause(1);
      await this.moveRider(rider, {
        lat: from.lat + ((to.lat - from.lat) * step) / steps,
        lng: from.lng + ((to.lng - from.lng) * step) / steps,
      });
    }
  }

  private moveRider(rider: Person, position: Location): Promise<unknown> {
    return this.request(rider, 'POST', `/api/riders/${rider.id}/location`, { payload: position });
  }

  private setStatus(orderId: string, status: OrderStatus, person: Person): Promise<unknown> {
    return this.request(person, 'POST', `/api/orders/${orderId}/status`, { payload: { status } });
  }

  private async pause(steps: number): Promise<void> {
    await sleep(steps * (this.deps.stepMs ?? 1_000), undefined, { signal: this.stopping.signal });
  }

  private async request<T>(
    person: Person | null,
    method: 'GET' | 'POST',
    url: string,
    { headers, payload }: Pick<InjectOptions, 'headers' | 'payload'> = {},
  ): Promise<T> {
    const response = await this.deps.app.inject({
      method,
      url,
      headers: { ...headers, ...(person && { authorization: `Bearer ${person.token}` }) },
      ...(payload !== undefined && { payload }),
    });
    if (response.statusCode >= 300) {
      throw new Error(`Demo request ${method} ${url} was answered ${response.statusCode}`);
    }
    return response.json<T>();
  }

  /**
   * Leaves no order open behind. Goes to the database directly, because this also runs while the
   * server is stopping and no longer takes requests.
   */
  private async giveUp(orderId: string, cast: Cast, reason: unknown): Promise<void> {
    const { app, db } = this.deps;
    app.log.info({ err: reason, orderId }, 'demo order ended early');
    try {
      await changeStatus(db, cast.restaurant, orderId, 'CANCELLED');
    } catch {
      // Food that has been picked up can no longer be cancelled, only delivered.
      await changeStatus(db, cast.rider, orderId, 'DELIVERED').catch((error: unknown) => {
        app.log.warn({ err: error, orderId }, 'demo order was left open');
      });
    }
  }
}
