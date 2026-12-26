import type { Database } from '../../shared/db.js';
import type { Location } from '../../shared/location.js';
import type { LocationPing, LocationStore, RiderPresence } from '../locations/location-store.js';
import type { OrderStatus } from '../orders/orders.schema.js';
import { estimateSeconds, type Stop } from './eta.js';

/** Everything needed to describe where an order is. Read from Postgres, plus the rider's ping. */
export interface OrderFacts {
  id: string;
  status: OrderStatus;
  customerId: string;
  restaurantId: string;
  /** The rider while they are assigned. Null before that, and once the order is finished. */
  riderId: string | null;
  restaurant: Location;
  dropoff: Location;
  createdAt: Date;
  promisedAt: Date;
  paidAt: Date | null;
  acceptedAt: Date | null;
  readyAt: Date | null;
  assignedAt: Date | null;
  deliveredAt: Date | null;
  stops: Stop[];
  presence: RiderPresence;
}

interface Row {
  id: string;
  status: OrderStatus;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  restaurant: Location;
  dropoff: Location;
  created_at: Date;
  promised_at: Date;
  paid_at: Date | null;
  accepted_at: Date | null;
  ready_at: Date | null;
  assigned_at: Date | null;
  delivered_at: Date | null;
  stops: Stop[];
}

const NOT_SEEN: RiderPresence = { online: false, lastPing: null };

export async function loadFacts(
  db: Database,
  locations: LocationStore,
  orderIds: string[],
): Promise<OrderFacts[]> {
  const { rows } = await db.query<Row>(
    `SELECT o.id, o.status, o.customer_id, o.restaurant_id, o.created_at, o.promised_at, o.paid_at,
            CASE WHEN o.status IN ('READY', 'PICKED_UP') THEN o.rider_id END AS rider_id,
            json_build_object('lat', r.lat, 'lng', r.lng) AS restaurant,
            json_build_object('lat', o.dropoff_lat, 'lng', o.dropoff_lng) AS dropoff,
            e.accepted_at, e.ready_at, e.delivered_at,
            (SELECT f.resolved_at FROM offers f
             WHERE f.order_id = o.id AND f.status = 'ACCEPTED') AS assigned_at,
            coalesce((
              SELECT json_agg(json_build_object(
                'orderId', s.id,
                'pickup', CASE WHEN s.status = 'READY'
                               THEN json_build_object('lat', sr.lat, 'lng', sr.lng) END,
                'dropoff', json_build_object('lat', s.dropoff_lat, 'lng', s.dropoff_lng)))
              FROM orders s JOIN restaurants sr ON sr.id = s.restaurant_id
              WHERE s.rider_id = o.rider_id AND s.status IN ('READY', 'PICKED_UP')
            ), '[]') AS stops
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     CROSS JOIN LATERAL (
       SELECT max(created_at) FILTER (WHERE to_status = 'ACCEPTED') AS accepted_at,
              max(created_at) FILTER (WHERE to_status = 'READY') AS ready_at,
              max(created_at) FILTER (WHERE to_status = 'DELIVERED') AS delivered_at
       FROM order_events WHERE order_id = o.id
     ) e
     WHERE o.id = ANY($1::uuid[])
     ORDER BY o.created_at`,
    [orderIds],
  );

  const riders = [...new Set(rows.flatMap((row) => row.rider_id ?? []))];
  const presence = await locations.presenceOf(riders);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    customerId: row.customer_id,
    restaurantId: row.restaurant_id,
    riderId: row.rider_id,
    restaurant: row.restaurant,
    dropoff: row.dropoff,
    createdAt: row.created_at,
    promisedAt: row.promised_at,
    paidAt: row.paid_at,
    acceptedAt: row.accepted_at,
    readyAt: row.ready_at,
    assignedAt: row.assigned_at,
    deliveredAt: row.delivered_at,
    stops: row.stops,
    presence: presence.get(row.rider_id ?? '') ?? NOT_SEEN,
  }));
}

export interface RiderLocation extends Location {
  online: boolean;
  last_seen_at: string;
}

export interface LiveState {
  rider_location: RiderLocation | null;
  eta_seconds: number | null;
  eta_minutes: number | null;
  eta_at: string | null;
}

const toRiderLocation = (ping: LocationPing, online: boolean): RiderLocation => ({
  lat: ping.lat,
  lng: ping.lng,
  online,
  last_seen_at: new Date(ping.at).toISOString(),
});

/** Where the rider is and when the food arrives, in the form the API shows. */
export function describeLive(facts: OrderFacts, now = new Date()): LiveState {
  const ping = facts.riderId === null ? null : facts.presence.lastPing;
  const seconds = estimateSeconds(
    {
      orderId: facts.id,
      status: facts.status,
      restaurant: facts.restaurant,
      dropoff: facts.dropoff,
      acceptedAt: facts.acceptedAt,
      rider: facts.riderId === null ? null : { position: ping, stops: facts.stops },
    },
    now,
  );
  return {
    rider_location: ping && toRiderLocation(ping, facts.presence.online),
    eta_seconds: seconds,
    eta_minutes: seconds === null ? null : Math.ceil(seconds / 60),
    eta_at: seconds === null ? null : new Date(now.getTime() + seconds * 1000).toISOString(),
  };
}
