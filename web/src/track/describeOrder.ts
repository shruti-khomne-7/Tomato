import type { OrderStatus, TrackedOrder } from '../../../src/modules/orders/orders.schema.js';
import { distanceKm } from '../../../src/modules/tracking/eta.js';

/** One message of the stream. Every message holds the complete state. */
export interface LiveUpdate extends Pick<
  TrackedOrder,
  'status' | 'rider_id' | 'rider_location' | 'eta_seconds' | 'eta_minutes' | 'eta_at'
> {
  type: 'snapshot' | 'status' | 'rider_assigned' | 'location' | 'heartbeat';
}

/** The parts of an order that never change while it is followed. */
export type OrderPlan = Pick<
  TrackedOrder,
  'restaurant_location' | 'delivery' | 'created_at' | 'promised_at'
>;

export const isFinished = (status: OrderStatus) => status === 'DELIVERED' || status === 'CANCELLED';

export function headlineFor({ status, rider_id, rider_location }: LiveUpdate): string {
  switch (status) {
    case 'PLACED':
      return 'Waiting for the restaurant';
    case 'ACCEPTED':
      return 'Your food is being cooked';
    case 'READY':
      if (rider_id === null) return 'Food is ready, finding the nearest rider';
      return 'Your rider is going to the restaurant';
    case 'PICKED_UP':
      return rider_location?.online === false
        ? 'No signal from your rider'
        : 'Your rider is coming to you';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'This order was cancelled';
  }
}

/** The large figure. Null when there is nothing left to wait for. */
export function etaFigure({ eta_minutes }: LiveUpdate): { figure: string; unit: string } | null {
  if (eta_minutes === null) return null;
  return eta_minutes === 0
    ? { figure: 'Now', unit: '' }
    : { figure: String(eta_minutes), unit: 'min' };
}

/** Minutes after the promised time that it arrived, or is expected to. 0 when it is not late. */
export function lateMinutes(plan: OrderPlan, { status, eta_at }: LiveUpdate, at: Date): number {
  if (status === 'CANCELLED') return 0;
  const arrival = eta_at === null ? at.getTime() : Date.parse(eta_at);
  return Math.max(0, Math.ceil((arrival - Date.parse(plan.promised_at)) / 60_000));
}

/** Where the restaurant sits on the line, as a share of its length. */
export const RESTAURANT_AT = 0.35;

/** The rider's distance to their next stop, or null without a position. */
export function kmToNextStop(plan: OrderPlan, update: LiveUpdate): number | null {
  if (!update.rider_location) return null;
  const next = update.status === 'PICKED_UP' ? plan.delivery : plan.restaurant_location;
  return distanceKm(update.rider_location, next);
}

/**
 * How far along the line the rider is, from 0 to 1, or null when there is no rider to show.
 * `approachKm` is how far from the restaurant they were when we first saw them.
 */
export function progress(plan: OrderPlan, update: LiveUpdate, approachKm: number): number | null {
  if (update.status === 'DELIVERED') return 1;
  const left = kmToNextStop(plan, update);
  if (left === null) return null;

  const share = (whole: number) => (whole === 0 ? 0 : Math.min(1, Math.max(0, 1 - left / whole)));
  if (update.status === 'PICKED_UP') {
    const whole = distanceKm(plan.restaurant_location, plan.delivery);
    return RESTAURANT_AT + (1 - RESTAURANT_AT) * share(whole);
  }
  return RESTAURANT_AT * share(approachKm);
}

export const distance = (km: number) =>
  km < 0.995 ? `${Math.round(km * 100) * 10} m` : `${km.toFixed(1)} km`;

const STATUS_TEXT: Record<OrderStatus, string> = {
  PLACED: 'Order placed',
  ACCEPTED: 'Restaurant accepted, cooking',
  READY: 'Food is ready',
  PICKED_UP: 'Rider has the food',
  DELIVERED: 'Delivered',
  CANCELLED: 'Order cancelled',
};

/** One line of the timeline, or null for a message that brings no news. */
export function describeUpdate(plan: OrderPlan, update: LiveUpdate): string | null {
  switch (update.type) {
    case 'heartbeat':
      return null;
    case 'rider_assigned':
      return 'A rider took the order';
    case 'location': {
      const km = kmToNextStop(plan, update);
      if (km === null) return null;
      const place = update.status === 'PICKED_UP' ? 'you' : 'the restaurant';
      return km < 0.05 ? `Rider is at ${place === 'you' ? 'your door' : place}` : `Rider is ${distance(km)} from ${place}`;
    }
    case 'snapshot':
    case 'status':
      return STATUS_TEXT[update.status];
  }
}
