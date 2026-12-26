import type { Database } from '../../shared/db.js';
import type { LocationStore } from '../locations/location-store.js';
import type { OrderStatus } from '../orders/orders.schema.js';
import { describeLive, loadFacts } from '../tracking/order-facts.js';
import { classifyDelay, DELAY_REASONS, type DelayReason } from './delay.js';

/** Enough for a screen. The counts always cover every late order. */
const MAX_LISTED = 200;

export type LateReason = Exclude<DelayReason, 'NOT_LATE'>;

export interface LateOrders {
  total: number;
  counts: Record<LateReason, number>;
  orders: {
    order_id: string;
    status: OrderStatus;
    reason: LateReason;
    late_minutes: number;
    promised_at: string;
    eta_at: string | null;
  }[];
}

/** Orders that are or will be late, and those delivered late in the last 24 hours. */
export async function findLateOrders(db: Database, locations: LocationStore): Promise<LateOrders> {
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM orders WHERE status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP')
     UNION ALL
     SELECT id FROM orders
     WHERE status = 'DELIVERED' AND status_changed_at > promised_at
       AND status_changed_at > now() - interval '24 hours'`,
  );
  const now = new Date();
  const facts = await loadFacts(
    db,
    locations,
    rows.map((row) => row.id),
  );
  const orders = facts
    .flatMap((order) => {
      const { reason, lateMinutes } = classifyDelay(order, now);
      if (reason === 'NOT_LATE') return [];
      return {
        order_id: order.id,
        status: order.status,
        reason,
        late_minutes: lateMinutes,
        promised_at: order.promisedAt.toISOString(),
        eta_at: describeLive(order, now).eta_at,
      };
    })
    .sort((a, b) => b.late_minutes - a.late_minutes);

  const count = (reason: DelayReason) => orders.filter((order) => order.reason === reason).length;
  const reasons = DELAY_REASONS.filter((reason) => reason !== 'NOT_LATE');
  return {
    total: orders.length,
    counts: Object.fromEntries(
      reasons.map((reason) => [reason, count(reason)]),
    ) as LateOrders['counts'],
    orders: orders.slice(0, MAX_LISTED),
  };
}
