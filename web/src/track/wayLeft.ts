import type { Point } from '../../../src/modules/demo/town.js';
import type { OrderStatus } from '../../../src/modules/orders/orders.schema.js';
import { roadKm } from '../town/streets.js';

export interface Way {
  /** The stops still to come: the restaurant until the food is collected, then the customer. */
  goals: Point[];
  /** Along the streets, from the rider's last ping over all those stops. */
  km: number;
}

/** What is left of the ride for one order, or null when nobody is riding for it. */
export function wayLeft(status: OrderStatus, rider: Point | null, kitchen: Point, home: Point): Way | null {
  if (!rider) return null;
  if (status !== 'READY' && status !== 'PICKED_UP') return null;
  const goals = status === 'READY' ? [kitchen, home] : [home];
  let from = rider;
  let km = 0;
  for (const goal of goals) {
    km += roadKm(from, goal);
    from = goal;
  }
  return { goals, km };
}
