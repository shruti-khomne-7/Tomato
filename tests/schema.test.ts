import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../src/shared/db.js';
import { migrate } from '../src/shared/migrate.js';
import { TEST_DATABASE_URL } from './support/env.js';
import { silentLog } from './support/helpers.js';

let db: Database;
beforeAll(async () => {
  db = createDatabase(TEST_DATABASE_URL, silentLog());
  await migrate(db);
});
afterAll(() => db.end());

describe('migrations', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'migrations-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true });
    await db.query(`DELETE FROM schema_migrations WHERE name LIKE '9%'`);
    await db.query('DROP TABLE IF EXISTS sample');
  });

  it('does nothing the second time', async () => {
    expect(await migrate(db)).toEqual([]);
  });

  it('applies a file once when instances start together', async () => {
    await writeFile(join(directory, '900_a.sql'), 'CREATE TABLE sample (id int);');
    const runs = await Promise.all([1, 2, 3].map(() => migrate(db, directory)));
    expect(runs.flat()).toEqual(['900_a.sql']);
  });

  it('undoes a file that fails halfway', async () => {
    await writeFile(join(directory, '900_a.sql'), 'CREATE TABLE sample (id int); SELECT 1/0;');
    await expect(migrate(db, directory)).rejects.toThrow('division by zero');
    const { rows } = await db.query(`SELECT to_regclass('sample') AS sample`);
    expect(rows).toEqual([{ sample: null }]);
  });

  it('refuses a file edited after it was applied, but accepts Windows line endings', async () => {
    const file = join(directory, '900_a.sql');
    await writeFile(file, 'CREATE TABLE sample (\n  id int\n);\n');
    await migrate(db, directory);

    await writeFile(file, 'CREATE TABLE sample (\r\n  id int\r\n);\r\n');
    expect(await migrate(db, directory)).toEqual([]);

    await writeFile(file, 'CREATE TABLE sample (id bigint);');
    await expect(migrate(db, directory)).rejects.toThrow('changed after it was applied');
  });
});

describe('constraints', () => {
  const CUSTOMER = '00000000-0000-4000-8000-000000000001';
  const RESTAURANT = '00000000-0000-4000-8000-000000000002';
  const RIDER = '00000000-0000-4000-8000-000000000003';
  const OTHER_RIDER = '00000000-0000-4000-8000-000000000004';
  const ORDER = '00000000-0000-4000-8000-000000000009';

  // Each test runs in a transaction that is rolled back, so none of them sees another's data.
  let tx: PoolClient;
  beforeEach(async () => {
    tx = await db.connect();
    await tx.query('BEGIN');
    await tx.query(`
      INSERT INTO users (id, role, name) VALUES
        ('${CUSTOMER}', 'customer', 'Asha'), ('${RESTAURANT}', 'restaurant', 'Udupi Grand'),
        ('${RIDER}', 'rider', 'Imran'), ('${OTHER_RIDER}', 'rider', 'Shalini');
      INSERT INTO restaurants (id, lat, lng) VALUES ('${RESTAURANT}', 12.97, 77.64);
      INSERT INTO riders (id, capacity) VALUES ('${RIDER}', 2), ('${OTHER_RIDER}', 2);`);
    await addOrder({ id: ORDER });
    await tx.query(`INSERT INTO webhook_events (id, type, payload, outcome)
                    VALUES ('evt_1', 'payment.succeeded', '{}', 'APPLIED')`);
  });
  afterEach(async () => {
    await tx.query('ROLLBACK');
    tx.release();
  });

  async function addOrder(values: Record<string, unknown> = {}): Promise<void> {
    const row = {
      customer_id: CUSTOMER,
      restaurant_id: RESTAURANT,
      items: '[{"name":"Masala dosa","qty":1}]',
      total_paise: 24_900,
      dropoff_lat: 12.98,
      dropoff_lng: 77.6,
      idempotency_key: 'key-1',
      request_hash: 'hash',
      promised_at: new Date(Date.now() + 40 * 60_000),
      ...values,
    };
    const columns = Object.keys(row);
    await tx.query(
      `INSERT INTO orders (${columns.join(', ')})
       VALUES (${columns.map((_column, index) => `$${index + 1}`).join(', ')})`,
      Object.values(row),
    );
  }
  const updateOrder = (change: string) => tx.query(`UPDATE orders SET ${change} WHERE id = '${ORDER}'`);
  const addOffer = (rider: string, status = 'PENDING') =>
    tx.query(
      `INSERT INTO offers (order_id, rider_id, status, expires_at, resolved_at)
       VALUES ($1, $2, $3, now() + interval '30 seconds', CASE WHEN $3 <> 'PENDING' THEN now() END)`,
      [ORDER, rider, status],
    );
  const addEvent = (from: string | null, to: string) =>
    tx.query(
      'INSERT INTO order_events (order_id, from_status, to_status, actor_id) VALUES ($1, $2, $3, $4)',
      [ORDER, from, to, CUSTOMER],
    );
  const addPayment = (amount: number, event = 'evt_1') =>
    tx.query(
      'INSERT INTO payments (order_id, amount_paise, webhook_event_id) VALUES ($1, $2, $3)',
      [ORDER, amount, event],
    );
  const violates = (constraint: string) => expect.objectContaining({ constraint }) as Error;

  describe('users and riders', () => {
    it('stores only riders as riders', async () => {
      await expect(
        tx.query('INSERT INTO riders (id, capacity) VALUES ($1, 2)', [CUSTOMER]),
      ).rejects.toEqual(violates('riders_id_role_fkey'));
    });

    it('treats an email in capitals as the same address', async () => {
      const add = (email: string) =>
        tx.query(
          `INSERT INTO users (role, name, email, password_hash) VALUES ('customer', 'A', $1, 'h')`,
          [email],
        );
      await add('asha@example.com');
      await expect(add('ASHA@example.com')).rejects.toEqual(violates('users_email_key'));
    });

    it.each([3, -1])('refuses a load of %i for a capacity of 2', async (load) => {
      await expect(tx.query('UPDATE riders SET active_orders = $1 WHERE id = $2', [load, RIDER])).rejects.toEqual(
        violates('riders_load_within_capacity'),
      );
    });
  });

  describe('orders', () => {
    it('refuses a second order with the same idempotency key', async () => {
      await expect(addOrder()).rejects.toEqual(violates('orders_customer_id_idempotency_key_key'));
    });

    it.each(['[]', '{}', '"dosa"'])('refuses items of %s', async (items) => {
      await expect(addOrder({ idempotency_key: 'key-2', items })).rejects.toEqual(
        violates('orders_items_not_empty'),
      );
    });

    it('cannot be accepted before it is paid', async () => {
      await expect(updateOrder(`status = 'ACCEPTED'`)).rejects.toEqual(
        violates('orders_paid_before_accepted'),
      );
    });

    it('can be accepted once it is paid', async () => {
      const result = await updateOrder(`status = 'ACCEPTED', paid_at = now()`);
      expect(result.rowCount).toBe(1);
    });

    it.each([
      ['be picked up without a rider', `status = 'PICKED_UP', paid_at = now()`],
      ['have a rider before it is ready', `rider_id = '${RIDER}'`],
    ])('cannot %s', async (_case, change) => {
      await expect(updateOrder(change)).rejects.toEqual(violates('orders_rider_matches_status'));
    });
  });

  describe('order events', () => {
    it('accepts the whole journey from placed to delivered', async () => {
      const journey = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];
      for (const [index, status] of journey.entries()) {
        const added = await addEvent(journey[index - 1] ?? null, status);
        expect(added.rowCount).toBe(1);
      }
    });

    it.each(['PLACED', 'ACCEPTED', 'READY'])('accepts cancelling from %s', async (from) => {
      expect((await addEvent(from, 'CANCELLED')).rowCount).toBe(1);
    });

    it.each([
      [null, 'READY'],
      ['PLACED', 'READY'],
      ['PLACED', 'DELIVERED'],
      ['READY', 'ACCEPTED'],
      ['PICKED_UP', 'CANCELLED'],
      ['DELIVERED', 'CANCELLED'],
      ['CANCELLED', 'ACCEPTED'],
    ])('refuses %s to %s', async (from, to) => {
      await expect(addEvent(from, to)).rejects.toEqual(violates('order_events_legal_transition'));
    });

    it('records each status once', async () => {
      await addEvent('PICKED_UP', 'DELIVERED');
      await expect(addEvent('PICKED_UP', 'DELIVERED')).rejects.toEqual(
        violates('order_events_order_id_to_status_key'),
      );
    });
  });

  describe('offers', () => {
    it.each(['PENDING', 'ACCEPTED'])('refuses a second rider while one is %s', async (status) => {
      await addOffer(RIDER, status);
      await expect(addOffer(OTHER_RIDER)).rejects.toEqual(violates('offers_one_live_per_order'));
    });

    it('allows the next rider after an offer expires', async () => {
      await addOffer(RIDER, 'EXPIRED');
      expect((await addOffer(OTHER_RIDER)).rowCount).toBe(1);
    });
  });

  describe('payments', () => {
    it('refuses the same webhook event twice', async () => {
      await expect(
        tx.query(`INSERT INTO webhook_events (id, type, payload, outcome)
                  VALUES ('evt_1', 'payment.succeeded', '{}', 'APPLIED')`),
      ).rejects.toEqual(violates('webhook_events_pkey'));
    });

    it('refuses an amount that differs from the order total', async () => {
      await expect(addPayment(24_800)).rejects.toEqual(violates('payments_amount_matches_order'));
    });

    it('refuses to change the total of a paid order', async () => {
      await addPayment(24_900);
      await expect(updateOrder('total_paise = 100')).rejects.toEqual(
        violates('payments_amount_matches_order'),
      );
    });

    it('refuses to pay for one order twice', async () => {
      await tx.query(`INSERT INTO webhook_events (id, type, payload, outcome)
                      VALUES ('evt_2', 'payment.succeeded', '{}', 'APPLIED')`);
      await addPayment(24_900);
      await expect(addPayment(24_900, 'evt_2')).rejects.toEqual(violates('payments_order_id_key'));
    });

    it('keeps the payment when a paid order is cancelled', async () => {
      await addPayment(24_900);
      await updateOrder('paid_at = now()');
      await updateOrder(`status = 'CANCELLED'`);
      const { rows } = await tx.query(
        `SELECT o.status, p.amount_paise FROM orders o JOIN payments p ON p.order_id = o.id
         WHERE o.id = '${ORDER}'`,
      );
      expect(rows).toEqual([{ status: 'CANCELLED', amount_paise: 24_900 }]);
    });

    it('records a payment that arrives after cancellation without reviving the order', async () => {
      await updateOrder(`status = 'CANCELLED'`);
      await addPayment(24_900);
      await updateOrder('paid_at = now()');
      const { rows } = await tx.query(
        'SELECT status, paid_at IS NOT NULL AS paid FROM orders WHERE id = $1',
        [ORDER],
      );
      expect(rows).toEqual([{ status: 'CANCELLED', paid: true }]);
    });
  });
});
