import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { type Database, inTransaction } from '../../shared/db.js';
import { AppError } from '../../shared/errors.js';
import type { Location } from '../../shared/location.js';
import { toRupees } from '../../shared/money.js';
import { RateLimitError } from '../../shared/rate-limit.js';
import { type Role, signToken } from '../auth/tokens.js';
import { createActors } from '../eval/eval.service.js';
import type { LocationStore } from '../locations/location-store.js';
import { signPayload } from '../payments/signature.js';
import { classifyDelay } from '../support/delay.js';
import type { LateOrders } from '../support/late-orders.js';
import { describeLive, loadFacts } from '../tracking/order-facts.js';
import { RESTAURANTS_AT, toLocation } from './town.js';
import {
  type Cast,
  opsSurgeSchema,
  type PaymentEvidence,
  type PaymentKind,
  type VisitState,
  type VisitSurge,
} from './visits.schema.js';

/** Enough for a whole jury at once. Each open page asks for the state every 1.5 seconds. */
const MAX_VISITS = 60;
/** Every guided demo and proof brings its own users. */
const MAX_CASTS = 60;
const IDLE_MINUTES = 30;
const LONGEST_MINUTES = 180;
const MAX_LISTED = 30;
const OLD_SECONDS = 10 * 60;
const SWEEP_MS = 60_000;
const RETRY_AFTER_SECONDS = 60;

export interface VisitDependencies {
  app: FastifyInstance;
  db: Database;
  locations: LocationStore;
  webhookSecret: string;
}

/** Postgres writes the same format as Date.toISOString. */
const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');

/**
 * Places in the open Indian Ocean, half a degree (about 50 km) apart. Riders are only offered
 * orders within 5 km, so no visit can meet another one, or a contest order.
 */
export function placeNumber(count: number): Location {
  return { lat: -30 + 0.5 * (Math.floor(count / 60) % 50), lng: 66 + 0.5 * (count % 60) };
}

/**
 * Private sets of sample users for the showcase. A visitor gets tokens of their own sample users
 * and a key that only opens the routes under /api/demo/visit. Nobody gets an admin token.
 */
export class Visits {
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly deps: VisitDependencies) {}

  /** Ends old visits every minute, also those a restart left behind. */
  startSweeping(): void {
    this.timer = setInterval(() => {
      this.sweep().catch((error: unknown) => {
        this.deps.app.log.warn({ err: error }, 'old visits were not removed');
      });
    }, SWEEP_MS);
    this.timer.unref();
  }

  stopSweeping(): void {
    clearInterval(this.timer);
  }

  async start(): Promise<{ key: string; cast: Cast }> {
    const key = randomBytes(32).toString('base64url');
    const { rows } = await this.deps.db.query<{ id: string }>(
      `INSERT INTO demo_visits (key_hash)
       SELECT $1 WHERE (SELECT count(*) FROM demo_visits) < $2 RETURNING id`,
      [hashOf(key), MAX_VISITS],
    );
    const [visit] = rows;
    if (!visit) throw new RateLimitError(RETRY_AFTER_SECONDS);
    return { key, cast: await this.addCast(visit.id, { riders: 3, capacity: 2, restaurants: 3 }) };
  }

  /** The visit this key opens. Also notes that the visitor is still here. */
  async open(key: string): Promise<string> {
    const { rows } = await this.deps.db.query<{ id: string }>(
      `WITH seen AS (
         UPDATE demo_visits SET last_seen_at = now()
         WHERE key_hash = $1 AND last_seen_at < now() - interval '30 seconds'
       )
       SELECT id FROM demo_visits WHERE key_hash = $1`,
      [hashOf(key)],
    );
    const [visit] = rows;
    if (!visit) throw new AppError(404, 'VISIT_ENDED', 'This visit has ended. Start a new one');
    return visit.id;
  }

  /** A customer, up to three restaurants and some riders, in a town of their own. */
  async addCast(
    visitId: string,
    options: {
      riders: number;
      capacity: number;
      restaurants?: number;
      purpose?: 'sample' | 'rush';
    },
  ): Promise<Cast> {
    const { app, db } = this.deps;
    const { rows } = await db.query<{ place: string }>(
      `UPDATE demo_visits SET casts = casts + 1 WHERE id = $1 AND casts < $2
       RETURNING nextval('demo_places') AS place`,
      [visitId, MAX_CASTS],
    );
    const [next] = rows;
    if (!next) throw new AppError(409, 'VISIT_FULL', 'This visit has run enough demos. Start a new one');

    const restaurantLocation = placeNumber(Number(next.place));
    const ids = await createActors(db, {
      riders: options.riders,
      restaurants: 1,
      customers: 1,
      near: restaurantLocation,
      rider_capacity: options.capacity,
    });
    // The eval hook puts all its restaurants in one place, so the others are created one by one.
    for (const point of RESTAURANTS_AT.slice(1, options.restaurants ?? 1)) {
      const near = toLocation(restaurantLocation, point);
      const more = await createActors(db, {
        riders: 0,
        restaurants: 1,
        customers: 0,
        near,
        rider_capacity: options.capacity,
      });
      ids.restaurants.push(...more.restaurants);
    }
    const everyone = [...ids.customers, ...ids.restaurants, ...ids.riders];
    await db.query(
      `INSERT INTO demo_users (user_id, visit_id, purpose)
       SELECT id, $2, $3 FROM unnest($1::uuid[]) AS id`,
      [everyone, visitId, options.purpose ?? 'sample'],
    );

    const person = (role: Role) => (id: string) => ({ id, token: signToken(app, { id, role }) });
    const [customer] = ids.customers.map(person('customer'));
    const restaurants = ids.restaurants.map((id, index) => ({
      ...person('restaurant')(id),
      location: toLocation(restaurantLocation, RESTAURANTS_AT[index] ?? { x: 0, y: 0 }),
    }));
    const [restaurant] = restaurants;
    if (!customer || !restaurant) throw new Error('The sample users were not created');
    return {
      customer,
      restaurant: { id: restaurant.id, token: restaurant.token },
      restaurants,
      riders: ids.riders.map(person('rider')),
      restaurant_location: restaurantLocation,
    };
  }

  /** Everything the showcase screens list. Only this visit's own orders and riders. */
  async state(visitId: string): Promise<VisitState> {
    const { db, locations } = this.deps;
    const [orders, riders] = await Promise.all([
      db.query<{ now: Date; total_paise: number; order: Omit<VisitState['orders'][number], 'total'> }>(
        `SELECT o.total_paise, json_build_object(
           'id', o.id, 'status', o.status, 'paid', o.paid_at IS NOT NULL,
           'customer_id', o.customer_id, 'restaurant_id', o.restaurant_id, 'rider_id', o.rider_id,
           'delivery', json_build_object('lat', o.dropoff_lat, 'lng', o.dropoff_lng),
           'created_at', to_char(o.created_at AT TIME ZONE 'UTC', '${ISO}'),
           'promised_at', to_char(o.promised_at AT TIME ZONE 'UTC', '${ISO}'),
           'items', (SELECT json_agg(json_build_object('name', i->>'name', 'quantity', (i->>'quantity')::int))
                     FROM jsonb_array_elements(o.items) AS i),
           'history', (SELECT json_agg(json_build_object(
                         'status', e.to_status,
                         'at', to_char(e.created_at AT TIME ZONE 'UTC', '${ISO}')) ORDER BY e.id)
                       FROM order_events e WHERE e.order_id = o.id),
           'offers', coalesce((SELECT json_agg(json_build_object(
                         'offer_id', f.id, 'rider_id', f.rider_id,
                         'status', CASE WHEN f.status = 'PENDING' AND f.expires_at <= clock_timestamp()
                                        THEN 'EXPIRED' ELSE f.status END,
                         'expires_at', to_char(f.expires_at AT TIME ZONE 'UTC', '${ISO}'))
                         ORDER BY f.created_at)
                       FROM offers f WHERE f.order_id = o.id), '[]')
         ) AS order
         FROM demo_users d JOIN orders o ON o.customer_id = d.user_id
         WHERE d.visit_id = $1 AND d.purpose = 'sample'
         ORDER BY o.created_at DESC LIMIT $2`,
        [visitId, MAX_LISTED],
      ),
      db.query<{ id: string }>(
        `SELECT r.id FROM demo_users d JOIN riders r ON r.id = d.user_id
         WHERE d.visit_id = $1 AND d.purpose = 'sample'`,
        [visitId],
      ),
    ]);
    const ids = riders.rows.map(({ id }) => id);
    const presence = await locations.presenceOf(ids);
    return {
      now: new Date().toISOString(),
      orders: orders.rows.map(({ total_paise, order }) => ({
        ...order,
        total: toRupees(total_paise),
      })),
      riders: ids.map((id) => {
        const { online = false, lastPing = null } = presence.get(id) ?? {};
        return {
          id,
          online,
          last_seen_at: lastPing && new Date(lastPing.at).toISOString(),
          location: lastPing && { lat: lastPing.lat, lng: lastPing.lng },
        };
      }),
    };
  }

  /** The report for operations, from the same rules as the real one, for this visit only. */
  async lateOrders(visitId: string): Promise<LateOrders> {
    const { db, locations } = this.deps;
    const { rows } = await db.query<{ id: string }>(
      `SELECT o.id FROM orders o JOIN demo_users d ON d.user_id = o.customer_id
       WHERE d.visit_id = $1 AND d.purpose = 'sample' AND o.status <> 'CANCELLED'`,
      [visitId],
    );
    const now = new Date();
    const facts = await loadFacts(
      db,
      locations,
      rows.map(({ id }) => id),
    );
    const counts: LateOrders['counts'] = {
      PAYMENT_PENDING: 0,
      RESTAURANT_SLOW_TO_ACCEPT: 0,
      KITCHEN_SLOW: 0,
      NO_RIDER_FOUND: 0,
      RIDER_OFFLINE: 0,
      RIDER_SLOW: 0,
    };
    const orders = facts.flatMap((order) => {
      const { reason, lateMinutes } = classifyDelay(order, now);
      if (reason === 'NOT_LATE') return [];
      counts[reason] += 1;
      return {
        order_id: order.id,
        status: order.status,
        reason,
        late_minutes: lateMinutes,
        promised_at: order.promisedAt.toISOString(),
        eta_at: describeLive(order, now).eta_at,
      };
    });
    orders.sort((a, b) => b.late_minutes - a.late_minutes);
    return { total: orders.length, counts, orders };
  }

  /**
   * Surges at the restaurants of this visit, taken from the real report for ops. The admin token
   * is made here and used here. It never leaves the server.
   */
  async surge(visitId: string): Promise<VisitSurge> {
    const { app, db } = this.deps;
    const url = '/api/admin/surge';
    if (!app.hasRoute({ method: 'GET', url })) return { available: false, surges: [] };
    const token = signToken(app, { id: visitId, role: 'admin' });
    const reply = await app.inject({ url, headers: { authorization: `Bearer ${token}` } });
    if (reply.statusCode !== 200) throw new Error(`The surge report answered ${reply.statusCode}`);
    const report = opsSurgeSchema.parse(reply.json());
    const { rows } = await db.query<Location & { id: string }>(
      `SELECT r.id, r.lat, r.lng FROM demo_users d JOIN restaurants r ON r.id = d.user_id
       WHERE d.visit_id = $1 AND d.purpose = 'sample'`,
      [visitId],
    );
    return {
      available: report.enabled,
      surges: report.surges.flatMap(({ restaurant_location: { lat, lng }, ...surge }) => {
        const mine = rows.find((one) => one.lat === lat && one.lng === lng);
        return mine ? [{ restaurant_id: mine.id, ...surge }] : [];
      }),
    };
  }

  /**
   * The mock payment provider, for orders of this visit only. The secret stays here. The event goes
   * through the public webhook, and the wrong kinds are there to show how it refuses them.
   */
  async pay(visitId: string, orderId: string, kind: PaymentKind): Promise<PaymentEvidence> {
    const { app, db, webhookSecret } = this.deps;
    const { rows } = await db.query<{ total_paise: number }>(
      `SELECT o.total_paise FROM orders o JOIN demo_users d ON d.user_id = o.customer_id
       WHERE o.id = $1 AND d.visit_id = $2`,
      [orderId, visitId],
    );
    const [order] = rows;
    if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'No such order in this visit');

    // The same ID every time an order is really paid, so paying again is a repeated event.
    const id = kind === 'valid' ? `demo-${orderId}` : `demo-${randomUUID()}`;
    const data = { order_id: orderId, amount: toRupees(order.total_paise) };
    const body = JSON.stringify({ id, type: 'payment.succeeded', data });
    const time = Math.floor(Date.now() / 1000) - (kind === 'old' ? OLD_SECONDS : 0);
    const secret = kind === 'forged' ? randomBytes(16).toString('hex') : webhookSecret;
    const signature = signPayload(secret, time, Buffer.from(body)).toString('hex');
    const headers = {
      'content-type': 'application/json',
      'x-signature': `t=${time},v1=${signature}`,
    };
    const url = '/api/payments/webhook';
    const response = await app.inject({ method: 'POST', url, headers, payload: body });
    return {
      request: { method: 'POST', path: url, signature: headers['x-signature'], body: JSON.parse(body) },
      response: { status: response.statusCode, body: response.json() },
    };
  }

  /** Deletes a visit, its sample users and everything they did. */
  async end(visitId: string): Promise<void> {
    await inTransaction(this.deps.db, async (tx) => {
      const { rows } = await tx.query<{ user_id: string }>(
        'SELECT user_id FROM demo_users WHERE visit_id = $1',
        [visitId],
      );
      const users = rows.map(({ user_id }) => user_id);
      // Locks in the usual order: the orders first, then what hangs on them.
      const locked = await tx.query<{ id: string }>(
        'SELECT id FROM orders WHERE customer_id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [users],
      );
      const orders = locked.rows.map(({ id }) => id);
      const events = await tx.query<{ webhook_event_id: string }>(
        'DELETE FROM payments WHERE order_id = ANY($1::uuid[]) RETURNING webhook_event_id',
        [orders],
      );
      await tx.query('DELETE FROM webhook_events WHERE id = ANY($1::text[])', [
        events.rows.map(({ webhook_event_id }) => webhook_event_id),
      ]);
      for (const table of ['offers', 'order_events']) {
        await tx.query(`DELETE FROM ${table} WHERE order_id = ANY($1::uuid[])`, [orders]);
      }
      await tx.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orders]);
      for (const table of ['riders', 'restaurants', 'users']) {
        await tx.query(`DELETE FROM ${table} WHERE id = ANY($1::uuid[])`, [users]);
      }
      await tx.query('DELETE FROM demo_visits WHERE id = $1', [visitId]);
    });
  }

  /** Ends the visits that nobody has looked at for a while, and very long ones. */
  async sweep(): Promise<number> {
    const { rows } = await this.deps.db.query<{ id: string }>(
      `SELECT id FROM demo_visits
       WHERE last_seen_at < now() - make_interval(mins => $1)
          OR started_at < now() - make_interval(mins => $2)`,
      [IDLE_MINUTES, LONGEST_MINUTES],
    );
    for (const { id } of rows) await this.end(id);
    return rows.length;
  }
}
