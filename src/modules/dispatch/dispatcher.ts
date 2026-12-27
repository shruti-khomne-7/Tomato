import type { Database } from '../../shared/db.js';
import type { Location } from '../../shared/location.js';
import type { Logger } from '../../shared/logger.js';
import type { LocationStore, NearbyRider } from '../locations/location-store.js';
import {
  type OfferOptions,
  offerToNearest,
  type OfferResult,
  ridersWithRoom,
  waitingOrders,
} from './offers.service.js';
import { countWithin, isSurge, keyOf, type Surge, type Surges } from './surge.js';

/** In a surge, an order gets its turn in a sweep instead of being handled by itself. */
type DispatchResult = OfferResult | { result: 'took-its-turn' };

export interface DispatcherOptions extends OfferOptions {
  /** Null when surges are switched off. */
  surges: Surges | null;
}

/** Brings together who is nearby (Redis) and who has room (Postgres). Runs only in the worker. */
export class Dispatcher {
  constructor(
    private readonly db: Database,
    private readonly locations: LocationStore,
    private readonly options: DispatcherOptions,
    private readonly onOffered: (orderId: string, expiresInMs: number) => void,
    private readonly log: Logger,
  ) {}

  /** Handles one order: right after it is READY, and again whenever its offer runs out. */
  async dispatch(orderId: string): Promise<DispatchResult> {
    const { rows } = await this.db.query<Location>(
      `SELECT r.lat, r.lng FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
       WHERE o.id = $1 AND o.status = 'READY' AND o.rider_id IS NULL`,
      [orderId],
    );
    const [pickup] = rows;
    if (!pickup) return { result: 'not-needed' };
    if (await this.options.surges?.isActive(pickup)) {
      // Others have waited longer. The sweep serves them first, and then this one.
      await this.sweep();
      return { result: 'took-its-turn' };
    }
    return this.offer(orderId, idsOf(await this.locations.findNearest(pickup)));
  }

  /**
   * Handles every waiting order, oldest first. This is what makes lost jobs harmless.
   * Riders are looked up once for all orders, so a long queue costs little when nobody is free.
   */
  async sweep(): Promise<void> {
    const { surges } = this.options;
    const orders = await waitingOrders(this.db);
    const active = new Map((await surges?.active())?.map((surge) => [keyOf(surge.place), surge]));

    // Look far only when it can matter, so a quiet evening costs what it always did.
    const lookFar = surges !== null && (active.size > 0 || isSurge(orders.length, 0));
    const search = lookFar ? { radiusKm: surges.widestKm } : {};
    const nearby = new Map<string, NearbyRider[]>();
    for (const order of orders) {
      const place = keyOf(order);
      if (!nearby.has(place)) nearby.set(place, await this.locations.findNearest(order, search));
    }
    const room = await ridersWithRoom(this.db, [...new Set([...nearby.values()].flatMap(idsOf))]);
    if (surges && lookFar) await this.startSurges(surges, active, orders, nearby, room);

    const stillWaiting: Location[] = [];
    for (const order of orders) {
      const place = keyOf(order);
      const radiusKm = active.get(place)?.radiusKm ?? this.locations.radiusKm;
      const riders = idsOf(
        (nearby.get(place) ?? []).filter(
          (rider) => rider.distanceKm <= radiusKm && (room.get(rider.riderId) ?? 0) > 0,
        ),
      );
      // An expired offer is closed even when there is nobody to offer the order to next.
      if (riders.length === 0 && !order.has_expired_offer) {
        stillWaiting.push(order);
        continue;
      }

      // "room" only avoids pointless work. The transaction checks again under a lock.
      const outcome = await this.offer(order.id, riders);
      if (outcome.result === 'offered') {
        room.set(outcome.riderId, (room.get(outcome.riderId) ?? 0) - 1);
      }
      if (outcome.result === 'no-rider') stillWaiting.push(order);
    }

    if (surges) await this.endSurges(surges, active, stillWaiting);
  }

  private async startSurges(
    surges: Surges,
    active: Map<string, Surge>,
    orders: Location[],
    nearby: Map<string, NearbyRider[]>,
    room: Map<string, number>,
  ): Promise<void> {
    const places = new Map(orders.map(({ lat, lng }) => [keyOf({ lat, lng }), { lat, lng }]));
    let started = false;
    for (const [key, place] of places) {
      if (active.has(key)) continue;
      const waiting = this.countNear(place, orders);
      const freePlaces = (nearby.get(key) ?? [])
        .filter((rider) => rider.distanceKm <= this.locations.radiusKm)
        .reduce((sum, rider) => sum + (room.get(rider.riderId) ?? 0), 0);
      if (!isSurge(waiting, freePlaces)) continue;
      if (await surges.start(place)) this.log.info({ place, waiting, freePlaces }, 'surge started');
      started = true;
    }
    // Read back, because another server may have started the same surge a moment earlier.
    if (started) for (const surge of await surges.active()) active.set(keyOf(surge.place), surge);
  }

  /** A surge is over when no order near its restaurant is left without an offer. */
  private async endSurges(
    surges: Surges,
    active: Map<string, Surge>,
    stillWaiting: Location[],
  ): Promise<void> {
    for (const { place, startedAt } of active.values()) {
      if (this.countNear(place, stillWaiting) > 0 || !(await surges.end(place))) continue;
      this.log.info({ place, seconds: Math.round((Date.now() - startedAt) / 1000) }, 'surge ended');
    }
  }

  private countNear(place: Location, orders: Location[]): number {
    return countWithin(this.locations.radiusKm, place, orders);
  }

  private async offer(orderId: string, riders: string[]): Promise<OfferResult> {
    const outcome = await offerToNearest(this.db, orderId, riders, this.options);
    this.log.info({ orderId, ...outcome }, 'dispatch');
    if (outcome.result === 'offered') this.onOffered(orderId, outcome.expiresInMs);
    return outcome;
  }
}

const idsOf = (riders: NearbyRider[]) => riders.map((rider) => rider.riderId);
