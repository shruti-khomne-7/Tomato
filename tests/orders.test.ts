import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Order, OrderStatus } from '../src/modules/orders/orders.schema.js';
import { expectError } from './support/helpers.js';
import { type Actor, ITEMS, NEAR, tally, TOTAL, World } from './support/world.js';

let world: World;
beforeAll(async () => {
  world = await World.start();
});
afterAll(() => world.stop());

describe('placing an order', () => {
  it('works out the total and uses the restaurant location when none is given', async () => {
    const response = await world.place();
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      id: expect.any(String) as string,
      status: 'PLACED',
      total: TOTAL,
      paid: false,
      customer_id: world.customer.id,
      restaurant_id: world.restaurant.id,
      rider_id: null,
      items: ITEMS,
      delivery: NEAR,
      created_at: expect.any(String) as string,
      updated_at: expect.any(String) as string,
      promised_at: expect.any(String) as string,
    });
  });

  it('keeps a delivery location, and ignores a total sent by the client', async () => {
    const delivery = { lat: 18.6, lng: 73.7 };
    const order = (await world.place({ delivery, total: 1 })).json<Order>();
    expect(order.delivery).toEqual(delivery);
    expect(order.total).toBe(TOTAL);
  });

  it('adds up prices exactly', async () => {
    const items = [
      { name: 'A', quantity: 3, price: 0.1 },
      { name: 'B', quantity: 1, price: 0.29 },
    ];
    expect((await world.place({ items })).json<Order>().total).toBe(0.59);
  });

  it('counts an item once when it has no quantity, and ignores unknown fields', async () => {
    const response = await world.place({
      items: [{ name: 'Idli', price: 40, spice: 'mild' }],
      notes: 'Ring twice',
      status: 'DELIVERED',
      id: 'my-own-id',
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      status: 'PLACED',
      total: 40,
      items: [{ name: 'Idli', quantity: 1, price: 40 }],
    });
    expect(response.json()).not.toHaveProperty('notes');
    expect(response.json<Order>().id).not.toBe('my-own-id');
  });

  describe('other names for the fields', () => {
    const PLACE = { lat: 18.55, lng: 73.9 };
    const ELSEWHERE = { lat: 18.6, lng: 73.9 };
    /** Sends exactly this, without the usual fields. */
    const placeOnly = (payload: object, key: string = randomUUID()) =>
      world.server.app.inject({
        method: 'POST',
        url: '/api/orders',
        headers: { authorization: `Bearer ${world.customer.token}`, 'idempotency-key': key },
        payload,
      });
    const items = [{ name: 'Idli', quantity: 2, price: 40.5 }];
    const plain = () => ({ restaurant_id: world.restaurant.id, items, delivery: PLACE });

    it('restaurantId means restaurant_id', async () => {
      const response = await placeOnly({ restaurantId: world.restaurant.id, items });
      expect(response.statusCode).toBe(201);
      expect(response.json<Order>().restaurant_id).toBe(world.restaurant.id);
      expect(response.json()).not.toHaveProperty('restaurantId');
    });

    it.each(['unit_price', 'unitPrice'])('%s means price', async (name) => {
      const response = await placeOnly({
        ...plain(),
        items: [{ name: 'Idli', quantity: 2, [name]: 40.5 }],
      });
      expect(response.statusCode).toBe(201);
      expect(response.json<Order>()).toMatchObject({ total: 81, items });
    });

    it.each(['dropoff', 'drop', 'delivery_location', 'deliveryLocation'])(
      '%s means delivery',
      async (name) => {
        const response = await placeOnly({
          restaurant_id: world.restaurant.id,
          items,
          [name]: PLACE,
        });
        expect(response.statusCode).toBe(201);
        expect(response.json<Order>().delivery).toEqual(PLACE);
      },
    );

    it('works with other names only, and is the same request as with ours', async () => {
      const key = randomUUID();
      const first = await placeOnly(
        {
          restaurantId: world.restaurant.id,
          items: [{ name: 'Idli', qty: 2, unitPrice: 40.5 }],
          dropoff: PLACE,
        },
        key,
      );
      expect(first.statusCode).toBe(201);
      const repeat = await placeOnly(plain(), key);
      expect(repeat.statusCode).toBe(200);
      expect(repeat.json<Order>().id).toBe(first.json<Order>().id);
      expectError(
        await placeOnly({ ...plain(), delivery: ELSEWHERE }, key),
        409,
        'IDEMPOTENCY_KEY_REUSED',
      );
    });

    it('accepts two names that agree, also when their keys are in another order', async () => {
      const response = await placeOnly({
        ...plain(),
        restaurantId: world.restaurant.id,
        items: [{ name: 'Idli', quantity: 2, price: 40.5, unit_price: 40.5, unitPrice: 40.5 }],
        dropoff: { lng: PLACE.lng, lat: PLACE.lat },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json<Order>().total).toBe(81);
    });

    it.each([
      ['restaurantId', { restaurantId: randomUUID() }],
      ['dropoff', { dropoff: ELSEWHERE }],
      ['drop', { drop: ELSEWHERE }],
      ['delivery_location', { delivery_location: ELSEWHERE }],
      ['deliveryLocation', { deliveryLocation: ELSEWHERE }],
      ['items.0.unit_price', { items: [{ name: 'A', price: 1, unit_price: 2 }] }],
      ['items.0.unitPrice', { items: [{ name: 'A', price: 1, unitPrice: 2 }] }],
      ['items.0.unitPrice', { items: [{ name: 'A', unit_price: 1, unitPrice: 2 }] }],
    ])('refuses %s when it differs from another name', async (field, changes) => {
      const response = await placeOnly({ ...plain(), ...changes });
      expectError(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { details: unknown[] } }>().error.details).toEqual([
        { path: `body.${field}`, message: expect.stringContaining('must be the same as') as string },
      ]);
    });

    it.each([
      ['no restaurant', () => ({ items }), 'body.restaurant_id'],
      ['a restaurantId that is no ID', () => ({ restaurantId: 'x', items }), 'body.restaurantId'],
      ['no price', () => ({ ...plain(), items: [{ name: 'A' }] }), 'body.items.0.price'],
      [
        'a negative unit_price',
        () => ({ ...plain(), items: [{ name: 'A', unit_price: -1 }] }),
        'body.items.0.unit_price',
      ],
      [
        'a unitPrice in words',
        () => ({ ...plain(), items: [{ name: 'A', unitPrice: '40' }] }),
        'body.items.0.unitPrice',
      ],
      ['a total of 0', () => ({ ...plain(), items: [{ name: 'A', unitPrice: 0 }] }), 'body.items'],
      [
        'a total that is too high',
        () => ({ ...plain(), items: [{ name: 'A', unit_price: 100_000, qty: 100 }] }),
        'body.items',
      ],
      ...['dropoff', 'drop', 'delivery_location', 'deliveryLocation'].map(
        (name) =>
          [
            `a ${name} outside the map`,
            () => ({ restaurant_id: world.restaurant.id, items, [name]: { lat: 91, lng: 0 } }),
            `body.${name}.lat`,
          ] as const,
      ),
    ] as const)('still refuses %s, and names the field', async (_case, body, field) => {
      const response = await placeOnly(body());
      expectError(response, 400, 'VALIDATION_ERROR');
      const { details } = response.json<{ error: { details: { path: string }[] } }>().error;
      expect(details.map(({ path }) => path)).toContain(field);
    });
  });

  it.each([
    ['qty alone', { qty: 3 }],
    ['quantity alone', { quantity: 3 }],
    ['both, when they agree', { qty: 3, quantity: 3 }],
  ])('counts %s', async (_case, count) => {
    const response = await world.place({ items: [{ name: 'Idli', price: 40, ...count }] });
    expect(response.statusCode).toBe(201);
    expect(response.json<Order>().total).toBe(120);
    expect(response.json<Order>().items).toEqual([{ name: 'Idli', quantity: 3, price: 40 }]);
  });

  it('refuses qty and quantity that differ, and says which field is wrong', async () => {
    const response = await world.place({
      items: [{ name: 'Idli', price: 40, quantity: 2, qty: 3 }],
    });
    expectError(response, 400, 'VALIDATION_ERROR');
    expect(response.body).toContain('must be the same as quantity');
    expect(response.body).toContain('qty');
  });

  it.each([
    ['no restaurant', { restaurant_id: undefined }],
    ['a restaurant ID that is not a UUID', { restaurant_id: 'r1' }],
    ['no items', { items: [] }],
    ['a quantity of 0', { items: [{ name: 'A', quantity: 0, price: 1 }] }],
    ['a qty of 0', { items: [{ name: 'A', qty: 0, price: 1 }] }],
    ['a qty in words', { items: [{ name: 'A', qty: 'two', price: 1 }] }],
    ['half a dosa', { items: [{ name: 'A', quantity: 0.5, price: 1 }] }],
    ['a negative price', { items: [{ name: 'A', quantity: 1, price: -1 }] }],
    ['a third decimal', { items: [{ name: 'A', quantity: 1, price: 1.005 }] }],
    ['a total of 0', { items: [{ name: 'A', quantity: 1, price: 0 }] }],
    ['a total over the limit', { items: [{ name: 'A', quantity: 2, price: 900_000 }] }],
    ['a location off the map', { delivery: { lat: 100, lng: 0 } }],
    ['text that cannot be stored', { items: [{ name: 'A\u0000', quantity: 1, price: 1 }] }],
  ])('refuses %s', async (_case, change) => {
    expectError(await world.place(change), 400, 'VALIDATION_ERROR');
  });

  it('needs an Idempotency-Key', async () => {
    expectError(await world.place({}, { key: '' }), 400, 'VALIDATION_ERROR');
  });

  it('is 404 for a restaurant that does not exist', async () => {
    const response = await world.place({ restaurant_id: randomUUID() });
    expectError(response, 404, 'RESTAURANT_NOT_FOUND');
  });

  it('is only for customers', async () => {
    for (const as of [world.restaurant, world.rider, world.admin]) {
      expectError(await world.place({}, { as }), 403, 'FORBIDDEN');
    }
    expectError(
      await world.place({}, { as: { id: '', token: 'bad' } }),
      401,
      'UNAUTHENTICATED',
    );
  });
});

describe('a delivery that is not coordinates', () => {
  const NAMES = ['delivery', 'dropoff', 'drop', 'delivery_location', 'deliveryLocation'];
  const ADDRESSES = [
    ['a written address', 'Flat 4, MG Road, Pune'],
    ['an address in parts', { street: 'MG Road', city: 'Pune' }],
    ['nothing', null],
    ['a number', 7],
  ] as const;

  it.each(NAMES)('%s is ignored, and the order goes to the restaurant', async (name) => {
    for (const [what, value] of ADDRESSES) {
      const response = await world.place({ [name]: value });
      expect(response.statusCode, what).toBe(201);
      expect(response.json<Order>().delivery, what).toEqual(NEAR);
    }
  });

  it.each(NAMES)('%s off the map, or only half there, is still refused', async (name) => {
    const broken = [{ lat: 91, lng: 73 }, { lat: 18, lng: 181 }, { lat: 18 }, { lat: '18', lng: 73 }];
    for (const value of broken) {
      const response = await world.place({ [name]: value });
      expectError(response, 400, 'VALIDATION_ERROR');
      expect(response.body).toContain(name);
    }
  });

  it('gives way to coordinates sent under another name', async () => {
    const dropoff = { lat: 18.6, lng: 73.7 };
    const response = await world.place({ delivery: 'MG Road', dropoff });
    expect(response.statusCode).toBe(201);
    expect(response.json<Order>().delivery).toEqual(dropoff);
  });

  it('still belongs to the request, so a changed address needs a new Idempotency-Key', async () => {
    const key = randomUUID();
    const first = await world.place({ delivery: 'MG Road' }, { key });
    const again = await world.place({ delivery: 'MG Road' }, { key });
    expect([again.statusCode, again.json<Order>().id]).toEqual([200, first.json<Order>().id]);
    const moved = await world.place({ delivery: 'FC Road' }, { key });
    expectError(moved, 409, 'IDEMPOTENCY_KEY_REUSED');
  });
});

describe('Idempotency-Key', () => {
  it('creates one order from 20 parallel requests', async () => {
    const key = randomUUID();
    const responses = await Promise.all(Array.from({ length: 20 }, () => world.place({}, { key })));
    expect(tally(responses)).toEqual({ 201: 1, 200: 19 });
    expect(new Set(responses.map((response) => response.json<Order>().id)).size).toBe(1);

    const { rows } = await world.db.query(
      `SELECT count(*)::int AS orders,
              (SELECT count(*)::int FROM order_events e JOIN orders o ON o.id = e.order_id
               WHERE o.idempotency_key = $1) AS events
       FROM orders WHERE idempotency_key = $1`,
      [key],
    );
    expect(rows).toEqual([{ orders: 1, events: 1 }]);
  });

  it('returns the original order as it is now', async () => {
    const key = randomUUID();
    const order = (await world.place({}, { key })).json<Order>();
    await world.setStatus(order.id, 'CANCELLED', world.customer);
    const repeat = await world.place({}, { key });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json()).toMatchObject({ id: order.id, status: 'CANCELLED' });
  });

  it('ignores the order of JSON keys', async () => {
    const key = randomUUID();
    await world.place({ items: [{ name: 'A', quantity: 1, price: 5 }] }, { key });
    const repeat = await world.place({ items: [{ price: 5, quantity: 1, name: 'A' }] }, { key });
    expect(repeat.statusCode).toBe(200);
  });

  it('treats qty and quantity as the same order', async () => {
    const key = randomUUID();
    await world.place({ items: [{ name: 'A', price: 5, qty: 2 }] }, { key });
    const repeat = await world.place({ items: [{ name: 'A', price: 5, quantity: 2 }] }, { key });
    expect(repeat.statusCode).toBe(200);
    const other = await world.place({ items: [{ name: 'A', price: 5, qty: 3 }] }, { key });
    expectError(other, 409, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('treats a missing quantity and a quantity of 1 as the same order', async () => {
    const key = randomUUID();
    await world.place({ items: [{ name: 'A', price: 5 }] }, { key });
    const repeat = await world.place({ items: [{ name: 'A', price: 5, quantity: 1 }] }, { key });
    expect(repeat.statusCode).toBe(200);
  });

  it.each([
    ['another quantity', { items: [{ ...ITEMS[0], quantity: 9 }] }],
    ['a new delivery location', { delivery: { lat: 1, lng: 1 } }],
    ['an extra field', { note: 'No onions' }],
    ['another restaurant that does not exist', { restaurant_id: randomUUID() }],
  ])('is 409 for %s', async (_case, change) => {
    const key = randomUUID();
    await world.place({}, { key });
    expectError(await world.place(change, { key }), 409, 'IDEMPOTENCY_KEY_REUSED');
  });

  it('belongs to one customer', async () => {
    const key = randomUUID();
    const mine = (await world.place({}, { key })).json<Order>();
    const theirs = await world.place({}, { key, as: world.otherCustomer });
    expect(theirs.statusCode).toBe(201);
    expect(theirs.json<Order>().id).not.toBe(mine.id);
  });
});

describe('reading an order', () => {
  it('is for the people involved only', async () => {
    const { id } = await world.orderIn('READY');
    for (const as of [world.customer, world.restaurant, world.rider, world.admin]) {
      const response = await world.read(id, as);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id, status: 'READY', total: TOTAL });
    }
    for (const as of [world.otherCustomer, world.otherRestaurant, world.otherRider]) {
      expectError(await world.read(id, as), 403, 'FORBIDDEN');
    }
    expectError(await world.read(id, { id: '', token: 'bad' }), 401, 'UNAUTHENTICATED');
  });

  it('is 404 when missing and 400 for a malformed ID', async () => {
    expectError(await world.read(randomUUID(), world.admin), 404, 'ORDER_NOT_FOUND');
    expectError(await world.read('42', world.admin), 400, 'VALIDATION_ERROR');
  });
});

describe('changing status', () => {
  const STATUSES: OrderStatus[] = [
    'PLACED',
    'ACCEPTED',
    'READY',
    'PICKED_UP',
    'DELIVERED',
    'CANCELLED',
  ];
  const ROLES = ['customer', 'restaurant', 'rider', 'admin'] as const;

  // Written out from CLAUDE.md, not taken from the code under test.
  const ALLOWED = new Set([
    'customer PLACED CANCELLED',
    'restaurant PLACED ACCEPTED',
    'restaurant ACCEPTED READY',
    'restaurant PLACED CANCELLED',
    'restaurant ACCEPTED CANCELLED',
    'restaurant READY CANCELLED',
    'rider READY PICKED_UP',
    'rider PICKED_UP DELIVERED',
    'admin PLACED CANCELLED',
    'admin ACCEPTED CANCELLED',
    'admin READY CANCELLED',
  ]);

  beforeEach(async () => {
    await world.db.query('UPDATE riders SET active_orders = 0 WHERE id = $1', [world.rider.id]);
  });

  describe.each(ROLES)('as %s', (role) => {
    it.each(STATUSES)('from %s, allows only the listed steps', async (from) => {
      for (const to of STATUSES) {
        const { id } = await world.orderIn(from);
        const response = await world.setStatus(id, to, world[role]);
        const now = (await world.read(id, world.admin)).json<Order>().status;

        if (ALLOWED.has(`${role} ${from} ${to}`)) {
          expect([response.statusCode, now], `${from} to ${to}`).toEqual([200, to]);
        } else {
          expect([403, 409], `${from} to ${to}`).toContain(response.statusCode);
          expect(now, `${from} to ${to}`).toBe(from);
        }
      }
    });
  });

  it('is 403 for the wrong role and 409 for the wrong moment', async () => {
    const { id } = await world.orderIn('ACCEPTED');
    expectError(await world.setStatus(id, 'READY', world.customer), 403, 'FORBIDDEN');
    expectError(await world.setStatus(id, 'CANCELLED', world.customer), 409, 'ILLEGAL_TRANSITION');
    expectError(await world.setStatus(id, 'ACCEPTED', world.restaurant), 409, 'ILLEGAL_TRANSITION');
  });

  it('is 403 for everyone who is not part of the order', async () => {
    const attempts: [OrderStatus, OrderStatus, Actor][] = [
      ['PLACED', 'CANCELLED', world.otherCustomer],
      ['PLACED', 'ACCEPTED', world.otherRestaurant],
      ['ACCEPTED', 'READY', world.otherRestaurant],
      ['READY', 'PICKED_UP', world.otherRider],
      ['PICKED_UP', 'DELIVERED', world.otherRider],
    ];
    for (const [from, to, as] of attempts) {
      const { id } = await world.orderIn(from);
      expectError(await world.setStatus(id, to, as), 403, 'FORBIDDEN');
      expect((await world.read(id, world.admin)).json<Order>().status).toBe(from);
    }
  });

  it('does not let a rider pick up an order nobody was assigned to', async () => {
    const { id } = await world.orderIn('ACCEPTED');
    await world.setStatus(id, 'READY', world.restaurant);
    expectError(await world.setStatus(id, 'PICKED_UP', world.rider), 403, 'FORBIDDEN');
  });

  it('is 400 for an unknown status and 404 for an unknown order', async () => {
    const { id } = await world.newOrder();
    expectError(await world.setStatus(id, 'EATEN', world.restaurant), 400, 'VALIDATION_ERROR');
    expectError(
      await world.setStatus(randomUUID(), 'READY', world.restaurant),
      404,
      'ORDER_NOT_FOUND',
    );
  });

  it('records who did what', async () => {
    const { id } = await world.newOrder();
    await world.pay(id);
    await world.setStatus(id, 'ACCEPTED', world.restaurant);
    const { rows } = await world.db.query(
      'SELECT from_status, to_status, actor_id FROM order_events WHERE order_id = $1 ORDER BY id',
      [id],
    );
    expect(rows).toEqual([
      { from_status: null, to_status: 'PLACED', actor_id: world.customer.id },
      { from_status: 'PLACED', to_status: 'ACCEPTED', actor_id: world.restaurant.id },
    ]);
  });

  it('lets only one of accept and cancel win when they arrive together', async () => {
    const orders = await Promise.all(Array.from({ length: 15 }, () => world.orderIn('PLACED')));
    for (const { id } of orders) {
      const responses = await Promise.all([
        world.setStatus(id, 'ACCEPTED', world.restaurant),
        world.setStatus(id, 'CANCELLED', world.customer),
      ]);
      expect(tally(responses)).toEqual({ 200: 1, 409: 1 });
    }
  });

  it.each([
    ['delivery', 'PICKED_UP', 'DELIVERED', 'rider'],
    ['cancellation', 'READY', 'CANCELLED', 'restaurant'],
  ] as const)('frees the rider once when a %s is sent 5 times', async (_case, from, to, role) => {
    const { id } = await world.orderIn(from);
    await world.orderIn('READY'); // a second order the rider still carries
    expect(await world.activeOrders()).toBe(2);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => world.setStatus(id, to, world[role])),
    );
    expect(tally(responses)).toEqual({ 200: 1, 409: 4 });
    expect(await world.activeOrders()).toBe(1);
  });
});
