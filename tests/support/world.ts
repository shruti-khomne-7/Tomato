import { randomUUID } from 'node:crypto';
import { signPayload } from '../../src/modules/payments/signature.js';
import type { Order, OrderStatus } from '../../src/modules/orders/orders.schema.js';
import { type RunningServer, startServer } from '../../src/server.js';
import { createDatabase, type Database } from '../../src/shared/db.js';
import { TEST_DATABASE_URL } from './env.js';
import { type Injected, silentLog, testConfig } from './helpers.js';

export interface Actor {
  id: string;
  token: string;
}

interface Payment {
  event?: string;
  amount?: number;
}

export const NEAR = { lat: 18.52, lng: 73.85 };
export const ITEMS = [
  { name: 'Masala dosa', quantity: 2, price: 89.5 },
  { name: 'Filter coffee', quantity: 1, price: 30 },
];
export const TOTAL = 209;

const config = testConfig({ evalHooksEnabled: true });

/** A running server with two of each actor, and short names for the calls tests make. */
export class World {
  private constructor(
    readonly server: RunningServer,
    readonly db: Database,
    readonly customer: Actor,
    readonly otherCustomer: Actor,
    readonly restaurant: Actor,
    readonly otherRestaurant: Actor,
    readonly rider: Actor,
    readonly otherRider: Actor,
    readonly admin: Actor,
  ) {}

  static async start(): Promise<World> {
    const server = await startServer(config);
    const db = createDatabase(TEST_DATABASE_URL, silentLog());
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/eval/actors',
      payload: { riders: 2, restaurants: 2, customers: 2, near: NEAR, rider_capacity: 20 },
    });
    const made = response.json<Record<'riders' | 'restaurants' | 'customers', [Actor, Actor]>>();

    const adminId = randomUUID();
    await db.query(`INSERT INTO users (id, role, name) VALUES ($1, 'admin', 'Admin')`, [adminId]);
    const admin = { id: adminId, token: server.app.jwt.sign({ sub: adminId, role: 'admin' }) };

    return new World(server, db, ...made.customers, ...made.restaurants, ...made.riders, admin);
  }

  async stop(): Promise<void> {
    await this.db.end();
    await this.server.close();
  }

  place(
    changes: object = {},
    { key = randomUUID(), as = this.customer }: { key?: string; as?: Actor } = {},
  ): Promise<Injected> {
    return this.server.app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { authorization: `Bearer ${as.token}`, 'idempotency-key': key },
      payload: { restaurant_id: this.restaurant.id, items: ITEMS, ...changes },
    });
  }

  async newOrder(): Promise<Order> {
    return (await this.place()).json<Order>();
  }

  read(id: string, as: Actor): Promise<Injected> {
    return this.server.app.inject({
      url: `/api/orders/${id}`,
      headers: { authorization: `Bearer ${as.token}` },
    });
  }

  setStatus(id: string, status: string, as: Actor): Promise<Injected> {
    return this.server.app.inject({
      method: 'POST',
      url: `/api/orders/${id}/status`,
      headers: { authorization: `Bearer ${as.token}` },
      payload: { status },
    });
  }

  /** Sends exactly these bytes, signed correctly unless told otherwise. */
  webhook(
    body: string,
    {
      secret = config.paymentWebhookSecret,
      time = Math.floor(Date.now() / 1000),
      signature,
    }: { secret?: string; time?: number; signature?: string } = {},
  ): Promise<Injected> {
    const correct = signPayload(secret, time, Buffer.from(body)).toString('hex');
    return this.server.app.inject({
      method: 'POST',
      url: '/api/payments/webhook',
      headers: { 'content-type': 'application/json', 'x-signature': signature ?? `t=${time},v1=${correct}` },
      payload: body,
    });
  }

  pay(orderId: string, payment: Payment = {}): Promise<Injected> {
    return this.webhook(paymentEvent(orderId, payment));
  }

  /**
   * Puts an order straight into a status, as if the earlier steps had happened.
   * Riders are assigned here by hand because dispatch is a later step.
   */
  async orderIn(status: OrderStatus): Promise<Order> {
    const order = await this.newOrder();
    const hasRider = status === 'READY' || status === 'PICKED_UP' || status === 'DELIVERED';
    await this.db.query(
      `UPDATE orders SET status = $2, paid_at = now(), rider_id = $3 WHERE id = $1`,
      [order.id, status, hasRider ? this.rider.id : null],
    );
    if (hasRider && status !== 'DELIVERED') {
      await this.db.query('UPDATE riders SET active_orders = active_orders + 1 WHERE id = $1', [
        this.rider.id,
      ]);
    }
    return order;
  }

  async activeOrders(): Promise<number | undefined> {
    const { rows } = await this.db.query<{ active_orders: number }>(
      'SELECT active_orders FROM riders WHERE id = $1',
      [this.rider.id],
    );
    return rows[0]?.active_orders;
  }

  async count(table: 'order_events' | 'payments' | 'webhook_events', id: string) {
    const column = table === 'webhook_events' ? 'id' : 'order_id';
    const { rows } = await this.db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table} WHERE ${column}::text = $1`,
      [id],
    );
    return rows[0]?.count;
  }
}

export function paymentEvent(
  orderId: string,
  { event = randomUUID(), amount = TOTAL }: Payment = {},
): string {
  return JSON.stringify({
    id: event,
    type: 'payment.succeeded',
    data: { order_id: orderId, amount },
  });
}

/** How many responses had each status code, such as { 200: 1, 409: 1 }. */
export function tally(responses: Injected[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const { statusCode } of responses) counts[statusCode] = (counts[statusCode] ?? 0) + 1;
  return counts;
}
