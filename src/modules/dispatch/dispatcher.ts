import type { Database } from '../../shared/db.js';
import type { Logger } from '../../shared/logger.js';
import type { LocationStore } from '../locations/location-store.js';
import {
  type OfferOptions,
  offerToNearest,
  type OfferResult,
  ridersWithRoom,
  type WaitingOrder,
  waitingOrders,
} from './offers.service.js';

/** Brings together who is nearby (Redis) and who has room (Postgres). Runs only in the worker. */
export class Dispatcher {
  constructor(
    private readonly db: Database,
    private readonly locations: LocationStore,
    private readonly options: OfferOptions,
    private readonly onOffered: (orderId: string, expiresInMs: number) => void,
    private readonly log: Logger,
  ) {}

  /** Handles one order: right after it is READY, and again whenever its offer runs out. */
  async dispatch(orderId: string): Promise<OfferResult> {
    const { rows } = await this.db.query<{ lat: number; lng: number }>(
      `SELECT r.lat, r.lng FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1 AND o.status = 'READY' AND o.rider_id IS NULL`,
      [orderId],
    );
    const [pickup] = rows;
    if (!pickup) return { result: 'not-needed' };
    return this.offer(orderId, await this.nearestRiders(pickup));
  }

  /**
   * Handles every waiting order, oldest first. This is what makes lost jobs harmless.
   * Riders are looked up once for all orders, so a long queue costs little when nobody is free.
   */
  async sweep(): Promise<void> {
    const orders = await waitingOrders(this.db);
    if (orders.length === 0) return;

    const nearby = new Map<string, string[]>();
    const placeOf = ({ lat, lng }: WaitingOrder) => `${lat},${lng}`;
    for (const order of orders) {
      const place = placeOf(order);
      if (!nearby.has(place)) nearby.set(place, await this.nearestRiders(order));
    }
    const room = await ridersWithRoom(this.db, [...new Set([...nearby.values()].flat())]);

    for (const order of orders) {
      const riders = (nearby.get(placeOf(order)) ?? []).filter((id) => (room.get(id) ?? 0) > 0);
      // An expired offer is closed even when there is nobody to offer the order to next.
      if (riders.length === 0 && !order.has_expired_offer) continue;

      // "room" only avoids pointless work. The transaction checks again under a lock.
      const outcome = await this.offer(order.id, riders);
      if (outcome.result === 'offered') {
        room.set(outcome.riderId, (room.get(outcome.riderId) ?? 0) - 1);
      }
    }
  }

  private async nearestRiders(place: { lat: number; lng: number }): Promise<string[]> {
    return (await this.locations.findNearest(place)).map((rider) => rider.riderId);
  }

  private async offer(orderId: string, riders: string[]): Promise<OfferResult> {
    const outcome = await offerToNearest(this.db, orderId, riders, this.options);
    this.log.info({ orderId, ...outcome }, 'dispatch');
    if (outcome.result === 'offered') this.onOffered(orderId, outcome.expiresInMs);
    return outcome;
  }
}
