import type { Location } from '../../shared/location.js';
import type { OrderStatus } from '../orders/orders.schema.js';
import {
  MINIMUM_PROMISE_MINUTES,
  PROMISE_MARGIN_MINUTES,
  STAGE_MINUTES,
} from '../orders/timing.js';

const EARTH_RADIUS_KM = 6371;
/** Roads are longer than a straight line. */
const ROAD_FACTOR = 1.3;
const SPEED_KMH = 20;
/** Parking, collecting the food, or handing it over. */
const STOP_MINUTES = 2;
/** The ride to the restaurant of a rider we do not know yet. */
const UNKNOWN_APPROACH_MINUTES = 5;

export interface Stop {
  orderId: string;
  /** Null once the food has been collected. */
  pickup: Location | null;
  dropoff: Location;
}

export interface EtaInput {
  orderId: string;
  status: OrderStatus;
  restaurant: Location;
  dropoff: Location;
  acceptedAt: Date | null;
  /** The rider's position and every order they still have to finish, this one included. */
  rider: { position: Location | null; stops: Stop[] } | null;
}

const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** The straight line between two points on the globe. */
export function distanceKm(from: Location, to: Location): number {
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

const rideMinutes = (from: Location, to: Location) =>
  ((distanceKm(from, to) * ROAD_FACTOR) / SPEED_KMH) * 60;

/**
 * Minutes until this rider reaches this customer. A rider with two orders is assumed to go to
 * whichever stop is nearest next, and can only drop off food that has been collected.
 */
function routeMinutes(orderId: string, start: Location, stops: Stop[]): number {
  let position = start;
  let minutes = 0;
  const remaining = stops.map((stop) => ({ ...stop }));

  while (remaining.length > 0) {
    const next = remaining
      .map((stop) => ({ stop, place: stop.pickup ?? stop.dropoff }))
      .reduce((best, candidate) =>
        distanceKm(position, candidate.place) < distanceKm(position, best.place) ? candidate : best,
      );
    minutes += rideMinutes(position, next.place);
    position = next.place;

    if (next.stop.pickup) {
      next.stop.pickup = null;
      minutes += STOP_MINUTES;
    } else if (next.stop.orderId === orderId) {
      return minutes;
    } else {
      remaining.splice(remaining.indexOf(next.stop), 1);
      minutes += STOP_MINUTES;
    }
  }
  return minutes;
}

/** Whole seconds until delivery, never negative. Null when the order is finished. */
export function estimateSeconds(input: EtaInput, now: Date): number | null {
  const minutes = estimateMinutes(input, now);
  return minutes === null ? null : Math.max(0, Math.round(minutes * 60));
}

function estimateMinutes(input: EtaInput, now: Date): number | null {
  const { status, restaurant, dropoff, rider } = input;
  if (status === 'DELIVERED' || status === 'CANCELLED') return null;

  if (rider) {
    // Without a position, start from the last place we know the rider had to be.
    const start = rider.position ?? restaurant;
    return routeMinutes(input.orderId, start, rider.stops);
  }

  // No rider yet: whoever takes it still has to come, collect the food and ride to the customer.
  const lastPart = UNKNOWN_APPROACH_MINUTES + STOP_MINUTES + rideMinutes(restaurant, dropoff);
  if (status === 'READY') return lastPart;
  if (status === 'ACCEPTED') {
    const cookedFor = input.acceptedAt ? (now.getTime() - input.acceptedAt.getTime()) / 60_000 : 0;
    return Math.max(0, STAGE_MINUTES.kitchen - cookedFor) + lastPart;
  }
  return STAGE_MINUTES.acceptance + STAGE_MINUTES.kitchen + lastPart;
}

/** What the customer is promised when they order. The order is late once this has passed. */
export function promisedMinutes(restaurant: Location, dropoff: Location): number {
  const input = { orderId: '', acceptedAt: null, rider: null, restaurant, dropoff };
  const estimate = estimateMinutes({ ...input, status: 'PLACED' }, new Date()) ?? 0;
  return Math.max(MINIMUM_PROMISE_MINUTES, Math.ceil(estimate + PROMISE_MARGIN_MINUTES));
}

/**
 * How long a rider normally needs from accepting until the food is handed over: whatever the
 * other stages leave of the promise. That is 15 minutes, and more when the customer lives far away.
 */
export function normalDeliveryMinutes(restaurant: Location, dropoff: Location): number {
  const { payment, acceptance, kitchen, findingRider } = STAGE_MINUTES;
  return promisedMinutes(restaurant, dropoff) - payment - acceptance - kitchen - findingRider;
}
