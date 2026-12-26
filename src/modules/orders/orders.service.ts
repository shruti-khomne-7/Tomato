import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { type Database, inTransaction } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import { toPaise, toRupees } from '../../shared/money.js';
import type { Caller } from '../auth/tokens.js';
import { cancelOpenOffer } from '../dispatch/offers.service.js';
import type { Location } from '../../shared/location.js';
import { firstEstimateMinutes } from '../tracking/eta.js';
import { type CreateOrder, type Order, type OrderStatus, totalPaise, withQuantity } from './orders.schema.js';
import { MINIMUM_PROMISE_MINUTES, PROMISE_MARGIN_MINUTES } from './timing.js';
import { checkTransition } from './transitions.js';

/** An order is late once this has passed. */
function promisedMinutes(restaurant: Location, dropoff: Location): number {
  const estimate = firstEstimateMinutes(restaurant, dropoff);
  return Math.max(MINIMUM_PROMISE_MINUTES, Math.ceil(estimate + PROMISE_MARGIN_MINUTES));
}

interface OrderRow {
  id: string;
  status: OrderStatus;
  total_paise: number;
  paid_at: Date | null;
  customer_id: string;
  restaurant_id: string;
  rider_id: string | null;
  items: { name: string; quantity: number; price_paise: number }[];
  dropoff_lat: number;
  dropoff_lng: number;
  created_at: Date;
  status_changed_at: Date;
  promised_at: Date;
}

const COLUMNS = `id, status, total_paise, paid_at, customer_id, restaurant_id, rider_id, items,
  dropoff_lat, dropoff_lng, created_at, status_changed_at, promised_at`;

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    status: row.status,
    total: toRupees(row.total_paise),
    paid: row.paid_at !== null,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    rider_id: row.rider_id,
    items: row.items.map(({ name, quantity, price_paise }) => ({
      name,
      quantity,
      price: toRupees(price_paise),
    })),
    delivery: { lat: row.dropoff_lat, lng: row.dropoff_lng },
    created_at: row.created_at.toISOString(),
    updated_at: row.status_changed_at.toISOString(),
    promised_at: row.promised_at.toISOString(),
  };
}

/** The same content gives the same hash, whatever order its keys were sent in. */
function hashRequest(body: unknown): string {
  const sorted = JSON.stringify(body, (_key, value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
  return createHash('sha256').update(sorted).digest('hex');
}

function recordEvent(
  tx: PoolClient,
  orderId: string,
  from: OrderStatus | null,
  to: OrderStatus,
  actorId: string,
) {
  return tx.query(
    `INSERT INTO order_events (order_id, from_status, to_status, actor_id, created_at)
     VALUES ($1, $2, $3, $4, clock_timestamp())`,
    [orderId, from, to, actorId],
  );
}

/**
 * Creates the order, or returns the original when this customer has used the key before.
 * The unique index on (customer_id, idempotency_key) decides. When identical requests arrive
 * together, the losing INSERTs wait for the winner to commit and then insert nothing.
 */
export async function createOrder(
  db: Database,
  customerId: string,
  idempotencyKey: string,
  sent: CreateOrder,
): Promise<{ order: Order; created: boolean }> {
  const input = { ...sent, items: sent.items.map(withQuantity) };
  const requestHash = hashRequest(input);
  const items = input.items.map(({ name, quantity, price }) => ({
    name,
    quantity,
    price_paise: toPaise(price),
  }));

  // A restaurant never moves, so this needs no lock.
  const found = await db.query<Location>('SELECT lat, lng FROM restaurants WHERE id = $1', [
    input.restaurant_id,
  ]);
  const [restaurant] = found.rows;
  const dropoff = input.delivery ?? restaurant;

  return inTransaction(db, async (tx) => {
    if (restaurant && dropoff) {
      const inserted = await tx.query<OrderRow>(
        `INSERT INTO orders (customer_id, restaurant_id, items, total_paise, dropoff_lat,
                             dropoff_lng, idempotency_key, request_hash, promised_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(mins => $9))
         ON CONFLICT (customer_id, idempotency_key) DO NOTHING
         RETURNING ${COLUMNS}`,
        [
          customerId,
          input.restaurant_id,
          JSON.stringify(items),
          totalPaise(input.items),
          dropoff.lat,
          dropoff.lng,
          idempotencyKey,
          requestHash,
          promisedMinutes(restaurant, dropoff),
        ],
      );
      const [order] = inserted.rows;
      if (order) {
        await recordEvent(tx, order.id, null, 'PLACED', customerId);
        return { order: toOrder(order), created: true };
      }
    }

    const existing = await tx.query<OrderRow & { request_hash: string }>(
      `SELECT ${COLUMNS}, request_hash FROM orders
       WHERE customer_id = $1 AND idempotency_key = $2`,
      [customerId, idempotencyKey],
    );
    const [original] = existing.rows;
    if (!original) {
      throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'There is no restaurant with this ID');
    }
    if (original.request_hash !== requestHash) {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different order',
      );
    }
    return { order: toOrder(original), created: false };
  });
}

function assertInvolved(row: OrderRow, caller: Caller): void {
  const involved = {
    customer: row.customer_id === caller.id,
    restaurant: row.restaurant_id === caller.id,
    rider: row.rider_id === caller.id,
    admin: true,
  };
  if (!involved[caller.role]) {
    throw new AppError(403, 'FORBIDDEN', 'This order belongs to someone else');
  }
}

const orderNotFound = () => new AppError(404, 'ORDER_NOT_FOUND', 'There is no order with this ID');

export async function findOrder(db: Database, caller: Caller, id: string): Promise<Order> {
  const { rows } = await db.query<OrderRow>(`SELECT ${COLUMNS} FROM orders WHERE id = $1`, [id]);
  const [row] = rows;
  if (!row) throw orderNotFound();
  assertInvolved(row, caller);
  return toOrder(row);
}

export async function changeStatus(
  db: Database,
  caller: Caller,
  id: string,
  to: OrderStatus,
): Promise<Order> {
  return inTransaction(db, async (tx) => {
    // The lock makes every other change to this order wait, so what we check stays true
    // until we commit.
    const { rows } = await tx.query<OrderRow>(
      `SELECT ${COLUMNS} FROM orders WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const [row] = rows;
    if (!row) throw orderNotFound();
    assertInvolved(row, caller);

    const check = checkTransition(caller.role, row.status, to);
    if (check === 'wrong-role') {
      throw new AppError(403, 'FORBIDDEN', `A ${caller.role} cannot set an order to ${to}`);
    }
    if (check === 'illegal') {
      throw new AppError(
        409,
        'ILLEGAL_TRANSITION',
        `A ${caller.role} cannot move an order from ${row.status} to ${to}`,
      );
    }
    if (to === 'ACCEPTED' && row.paid_at === null) {
      throw new AppError(409, 'ORDER_NOT_PAID', 'The order must be paid before it is accepted');
    }

    const updated = await tx.query<OrderRow>(
      `UPDATE orders SET status = $2, status_changed_at = now() WHERE id = $1 RETURNING ${COLUMNS}`,
      [id, to],
    );
    const [changed] = updated.rows;
    if (!changed) throw new Error('The locked order disappeared');
    await recordEvent(tx, id, row.status, to, caller.id);

    if (to === 'CANCELLED') await cancelOpenOffer(tx, id);

    // These statuses are final, so an order can free its rider's slot only once.
    if (row.rider_id !== null && (to === 'DELIVERED' || to === 'CANCELLED')) {
      await tx.query('UPDATE riders SET active_orders = active_orders - 1 WHERE id = $1', [
        row.rider_id,
      ]);
    }
    return toOrder(changed);
  });
}
