import type { Database } from '../../shared/db.js';
import type { Caller } from '../auth/tokens.js';
import type { LocationStore } from '../locations/location-store.js';
import type { OrderStatus } from '../orders/orders.schema.js';
import { findOrder } from '../orders/orders.service.js';
import { describeLive, loadFacts } from '../tracking/order-facts.js';
import { classifyDelay, type DelayReason } from './delay.js';

/** What support may say about an order. Everything here comes from the database. */
export interface SupportFacts {
  orderId: string;
  status: OrderStatus;
  hasRider: boolean;
  etaMinutes: number | null;
  etaAt: string | null;
  delayReason: DelayReason;
  lateMinutes: number;
}

/** Throws the usual 403 or 404 when this caller may not see the order. */
export async function readSupportFacts(
  db: Database,
  locations: LocationStore,
  caller: Caller,
  orderId: string,
): Promise<SupportFacts> {
  await findOrder(db, caller, orderId);
  const [facts] = await loadFacts(db, locations, [orderId]);
  if (!facts) throw new Error('The order disappeared while it was read');
  const now = new Date();
  const live = describeLive(facts, now);
  const delay = classifyDelay(facts, now);
  return {
    orderId: facts.id,
    status: facts.status,
    hasRider: facts.riderId !== null,
    etaMinutes: live.eta_minutes,
    etaAt: live.eta_at,
    delayReason: delay.reason,
    lateMinutes: delay.lateMinutes,
  };
}

/** The newest order the caller is part of. */
export async function latestOrderId(db: Database, caller: Caller): Promise<string | null> {
  const column = { customer: 'customer_id', restaurant: 'restaurant_id', rider: 'rider_id' };
  if (caller.role === 'admin') return null; // an admin is part of every order, so must name one
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM orders WHERE ${column[caller.role]} = $1 ORDER BY created_at DESC LIMIT 1`,
    [caller.id],
  );
  return rows[0]?.id ?? null;
}
