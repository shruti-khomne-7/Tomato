import type { PoolClient } from 'pg';
import { type Database, inTransaction } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';

/*
 * The rules that keep dispatch safe:
 *
 * 1. Locks are always taken in the order: order, then offer, then rider. A transaction locks one
 *    order and at most one rider, so two transactions can never each wait for the other.
 * 2. Anything that adds to a rider's load locks that rider first. Offers waiting for an answer
 *    count as load, so an offer is only made when the rider can really carry it.
 * 3. Time is read from the database clock, after the last lock is held.
 */

/** Offers that still hold a place. One past its time cannot be accepted, so it holds none. */
const PENDING_OFFERS = `(
  SELECT count(*) FROM offers p
  WHERE p.rider_id = r.id AND p.status = 'PENDING' AND p.expires_at > clock_timestamp()
)`;

export type OfferResult =
  | { result: 'offered'; riderId: string; expiresInMs: number }
  /** An earlier offer is still open. */
  | { result: 'already-offered' }
  /** Nobody nearby has room. The order keeps waiting. */
  | { result: 'no-rider' }
  /** The order is assigned, cancelled or not ready. */
  | { result: 'not-needed' };

/** Every retry means another order took the rider we chose, so real progress was made. */
const MAX_ATTEMPTS = 20;

/**
 * Offers the order to the best of the given riders, who must be sorted nearest first.
 * Safe to call any number of times, from any number of workers, for the same order.
 */
export async function offerToNearest(
  db: Database,
  orderId: string,
  nearestFirst: string[],
  offerSeconds: number,
): Promise<OfferResult> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const outcome = await inTransaction(db, (tx) =>
      tryOffer(tx, orderId, nearestFirst, offerSeconds),
    );
    if (outcome.result !== 'rider-just-filled') return outcome;
  }
  return { result: 'no-rider' };
}

async function tryOffer(
  tx: PoolClient,
  orderId: string,
  nearestFirst: string[],
  offerSeconds: number,
): Promise<OfferResult | { result: 'rider-just-filled' }> {
  const order = await tx.query(
    `SELECT 1 FROM orders WHERE id = $1 AND status = 'READY' AND rider_id IS NULL FOR UPDATE`,
    [orderId],
  );
  if (order.rowCount === 0) return { result: 'not-needed' };

  await tx.query(
    `UPDATE offers SET status = 'EXPIRED', resolved_at = clock_timestamp()
     WHERE order_id = $1 AND status = 'PENDING' AND expires_at <= clock_timestamp()`,
    [orderId],
  );
  const open = await tx.query(`SELECT 1 FROM offers WHERE order_id = $1 AND status = 'PENDING'`, [
    orderId,
  ]);
  if (open.rowCount !== 0) return { result: 'already-offered' };

  // Fewest earlier offers for this order first, then nearest. So everyone is tried once
  // before anyone is asked again.
  const chosen = await tx.query<{ id: string }>(
    `SELECT r.id
     FROM unnest($2::uuid[]) WITH ORDINALITY AS near (rider_id, position)
     JOIN riders r ON r.id = near.rider_id
     WHERE r.active_orders + ${PENDING_OFFERS} < r.capacity
     ORDER BY (SELECT count(*) FROM offers t WHERE t.order_id = $1 AND t.rider_id = r.id),
              near.position
     LIMIT 1`,
    [orderId, nearestFirst],
  );
  const riderId = chosen.rows[0]?.id;
  if (riderId === undefined) return { result: 'no-rider' };

  // The choice was made without a lock. Take it, then count again: another order may have
  // been offered to this rider in between.
  await tx.query('SELECT 1 FROM riders WHERE id = $1 FOR UPDATE', [riderId]);
  const room = await tx.query(
    `SELECT 1 FROM riders r WHERE r.id = $1 AND r.active_orders + ${PENDING_OFFERS} < r.capacity`,
    [riderId],
  );
  if (room.rowCount === 0) return { result: 'rider-just-filled' };

  await tx.query(
    `INSERT INTO offers (order_id, rider_id, created_at, expires_at)
     VALUES ($1, $2, clock_timestamp(), clock_timestamp() + make_interval(secs => $3))`,
    [orderId, riderId, offerSeconds],
  );
  return { result: 'offered', riderId, expiresInMs: offerSeconds * 1000 };
}

/** Assigns the order to the rider, or throws a 409 that says why not. */
export async function acceptOffer(
  db: Database,
  riderId: string,
  offerId: string,
): Promise<{ orderId: string }> {
  return inTransaction(db, async (tx) => {
    // An offer never changes its order or rider, so reading them needs no lock.
    const found = await tx.query<{ order_id: string; rider_id: string }>(
      'SELECT order_id, rider_id FROM offers WHERE id = $1',
      [offerId],
    );
    const [offer] = found.rows;
    if (!offer) throw new AppError(404, 'OFFER_NOT_FOUND', 'There is no offer with this ID');
    if (offer.rider_id !== riderId) {
      throw new AppError(409, 'OFFER_NOT_YOURS', 'This offer was made to another rider');
    }
    const orderId = offer.order_id;

    await tx.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    await tx.query('SELECT 1 FROM offers WHERE id = $1 FOR UPDATE', [offerId]);
    await tx.query('SELECT 1 FROM riders WHERE id = $1 FOR UPDATE', [riderId]);

    // Read again now that nothing can change. The clock matters most: once the time is up,
    // another order may already have been given this rider's place.
    const { rows } = await tx.query<{
      offer_status: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'CANCELLED';
      in_time: boolean;
      order_open: boolean;
      has_room: boolean;
    }>(
      `SELECT f.status AS offer_status,
              f.expires_at > clock_timestamp() AS in_time,
              o.status = 'READY' AND o.rider_id IS NULL AS order_open,
              r.active_orders < r.capacity AS has_room
       FROM offers f JOIN orders o ON o.id = f.order_id JOIN riders r ON r.id = f.rider_id
       WHERE f.id = $1`,
      [offerId],
    );
    const [now] = rows;
    if (!now) throw new Error('The locked offer disappeared');

    // The rider's app is repeating itself, perhaps because our first answer got lost.
    if (now.offer_status === 'ACCEPTED') return { orderId };

    if (now.offer_status === 'EXPIRED' || (now.offer_status === 'PENDING' && !now.in_time)) {
      throw new AppError(409, 'OFFER_EXPIRED', 'The time to accept this offer has passed');
    }
    if (now.offer_status !== 'PENDING' || !now.order_open) {
      throw new AppError(409, 'ORDER_NOT_AVAILABLE', 'This order can no longer be accepted');
    }
    if (!now.has_room) {
      throw new AppError(409, 'RIDER_FULL', 'You are already carrying as many orders as you can');
    }

    await tx.query(`UPDATE orders SET rider_id = $2 WHERE id = $1`, [orderId, riderId]);
    await tx.query(
      `UPDATE offers SET status = 'ACCEPTED', resolved_at = clock_timestamp() WHERE id = $1`,
      [offerId],
    );
    await tx.query('UPDATE riders SET active_orders = active_orders + 1 WHERE id = $1', [riderId]);
    return { orderId };
  });
}

/** Closes the open offer of a cancelled order. The caller already holds the order's lock. */
export async function cancelOpenOffer(tx: PoolClient, orderId: string): Promise<void> {
  await tx.query(
    `UPDATE offers SET status = 'CANCELLED', resolved_at = clock_timestamp()
     WHERE order_id = $1 AND status = 'PENDING'`,
    [orderId],
  );
}

export interface OpenOffer {
  offer_id: string;
  order_id: string;
}

/** Offers this rider can accept right now. */
export async function openOffers(db: Database, riderId: string): Promise<OpenOffer[]> {
  const { rows } = await db.query<OpenOffer>(
    `SELECT id AS offer_id, order_id FROM offers
     WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > clock_timestamp()
     ORDER BY created_at`,
    [riderId],
  );
  return rows;
}

export interface WaitingOrder {
  id: string;
  lat: number;
  lng: number;
  /** An offer that ran out of time but has not been closed yet. */
  has_expired_offer: boolean;
}

/** READY orders with no rider and no open offer, oldest first. */
export async function waitingOrders(db: Database): Promise<WaitingOrder[]> {
  const { rows } = await db.query<WaitingOrder>(
    `SELECT o.id, r.lat, r.lng, f.id IS NOT NULL AS has_expired_offer
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     LEFT JOIN offers f ON f.order_id = o.id AND f.status = 'PENDING'
     WHERE o.status = 'READY' AND o.rider_id IS NULL
       AND (f.id IS NULL OR f.expires_at <= clock_timestamp())
     ORDER BY o.status_changed_at`,
  );
  return rows;
}

/** How many more orders each of these riders could take. Riders without room are left out. */
export async function ridersWithRoom(
  db: Database,
  riderIds: string[],
): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: string; room: number }>(
    `SELECT * FROM (
       SELECT r.id, (r.capacity - r.active_orders - ${PENDING_OFFERS})::int AS room
       FROM riders r WHERE r.id = ANY($1::uuid[])
     ) AS riders WHERE room > 0`,
    [riderIds],
  );
  return new Map(rows.map(({ id, room }) => [id, room]));
}
