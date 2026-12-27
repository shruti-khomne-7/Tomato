import type { Cast, VisitOrder, VisitState, VisitSurge } from '../../../src/modules/demo/visits.schema.js';
import type { Order } from '../../../src/modules/orders/orders.schema.js';
import { call, type Reply, wait } from '../api.js';
import { Fleet, type Spot } from './fleet.js';
import type { Point } from '../../../src/modules/demo/town.js';
import { placeOf } from './names.js';
import { acceptOffer, pay, setStatus } from './playOrder.js';

/** Thrown when the visitor leaves, to end a scene quietly. */
export class SceneStopped extends Error {}

const POLL_MS = 500;

/**
 * A fresh customer, restaurant and riders for one demo. Every method is a real request, so what a
 * demo shows is what the server did.
 */
export class Scene {
  private isStopped = false;

  private constructor(
    private readonly key: string,
    readonly cast: Cast,
    readonly fleet: Fleet,
  ) {}

  static async open(
    key: string,
    options: { spots: Spot[]; capacity: number; onSpots: (spots: Spot[]) => void },
  ): Promise<Scene> {
    const { capacity, onSpots } = options;
    let { spots } = options;
    const reply = await call<Cast>('POST', '/api/demo/visit/casts', {
      token: key,
      body: { riders: spots.length, capacity },
    });
    if (!reply.ok || !reply.body) throw new Error(reply.problem ?? 'The sample users are missing');
    const fleet = new Fleet(reply.body, {
      read: () => spots,
      write: (next) => {
        spots = next;
        onSpots(next);
      },
    });
    onSpots(spots);
    // Every rider is on the map before the first order.
    await Promise.all(spots.map((_spot, index) => fleet.place(index, {})));
    fleet.start();
    return new Scene(key, reply.body, fleet);
  }

  /** The riders' phones go silent. Orders stay as they are until the visit ends. */
  stop(): void {
    this.isStopped = true;
    this.fleet.stop();
  }

  /** Tells the seconds that are left, once a second, when somebody wants to know. */
  async wait(ms: number, onSecond?: (left: number) => void): Promise<void> {
    const end = Date.now() + ms;
    for (let left = ms; left > 0; left = end - Date.now()) {
      onSecond?.(Math.ceil(left / 1000));
      await wait(onSecond ? Math.min(left, 1_000) : left);
      if (this.isStopped) throw new SceneStopped();
    }
  }

  rider(index: number): { id: string; token: string } {
    const rider = this.cast.riders[index];
    if (!rider) throw new Error(`There is no rider ${index + 1}`);
    return rider;
  }

  indexOf(riderId: string | null | undefined): number {
    return this.cast.riders.findIndex(({ id }) => id === riderId);
  }

  /** A new order for a customer who lives there. Only placed, not paid. */
  async place(home: Point, item = 'Tomato rice'): Promise<Order> {
    const reply = await call<Order>('POST', '/api/orders', {
      token: this.cast.customer.token,
      headers: { 'idempotency-key': crypto.randomUUID() },
      body: {
        restaurant_id: this.cast.restaurant.id,
        items: [{ name: item, quantity: 1, price: 140 }],
        delivery: placeOf(this.cast, home),
      },
    });
    return needed(reply, 'The order was not placed');
  }

  /** The same, paid, cooked and ready to be collected. */
  async readyOrder(home: Point, item?: string): Promise<Order> {
    const order = await this.place(home, item);
    needed(await pay(this.key, order.id), 'The payment did not work');
    for (const status of ['ACCEPTED', 'READY']) {
      needed(await setStatus(order.id, status, this.cast.restaurant.token), `${status} was refused`);
    }
    return order;
  }

  async order(orderId: string): Promise<VisitOrder> {
    const state = await this.state();
    const order = state.orders.find(({ id }) => id === orderId);
    if (!order) throw new Error('The order is gone');
    return order;
  }

  async state(): Promise<VisitState> {
    return needed(
      await call<VisitState>('GET', '/api/demo/visit', { token: this.key }),
      'The visit is not answering',
    );
  }

  /** The surge at this scene's restaurant, as the server sees it. */
  async surge(): Promise<VisitSurge> {
    const { available, surges } = needed(
      await call<VisitSurge>('GET', '/api/demo/visit/surge', { token: this.key }),
      'The surge report is not answering',
    );
    return { available, surges: surges.filter((one) => one.restaurant_id === this.cast.restaurant.id) };
  }

  /** Looks at the order until this finds something, or gives up. */
  async until<T>(
    orderId: string,
    find: (order: VisitOrder) => T | null | undefined,
    seconds: number,
  ): Promise<T | null> {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      const found = find(await this.order(orderId));
      if (found !== null && found !== undefined) return found;
      await this.wait(POLL_MS);
    }
    return null;
  }

  /** The open offer for an order, once there is one. */
  offerFor(orderId: string, seconds = 12) {
    return this.until(
      orderId,
      ({ offers }) => offers.find(({ status }) => status === 'PENDING'),
      seconds,
    );
  }

  accept(index: number, offerId: string): Promise<Reply<unknown>> {
    return acceptOffer(this.rider(index), offerId);
  }

  setStatus(orderId: string, status: string, token: string): Promise<Reply<unknown>> {
    return setStatus(orderId, status, token);
  }

  /** Collects and delivers without the ride, to leave nothing open behind. */
  async finish(orderId: string, index: number): Promise<void> {
    const { token } = this.rider(index);
    await setStatus(orderId, 'PICKED_UP', token);
    await setStatus(orderId, 'DELIVERED', token);
  }
}

function needed<T>(reply: Reply<T>, problem: string): T {
  if (!reply.ok || reply.body === null) {
    throw new Error(`${problem}. ${reply.problem ?? ''}`.trim());
  }
  return reply.body;
}
