import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Order } from '../src/modules/orders/orders.schema.js';
import { signatureProblem, signPayload } from '../src/modules/payments/signature.js';
import { expectError } from './support/helpers.js';
import { paymentEvent, tally, TOTAL, World } from './support/world.js';

let world: World;
beforeAll(async () => {
  world = await World.start();
});
afterAll(() => world.stop());

const readOrder = async (id: string) => (await world.read(id, world.admin)).json<Order>();
const now = () => Math.floor(Date.now() / 1000);

describe('signature', () => {
  it('matches the formula in the brief', () => {
    const body = '{"id":"evt_1"}';
    const expected = createHmac('sha256', 'secret').update(`1700000000.${body}`).digest('hex');
    expect(signPayload('secret', 1_700_000_000, Buffer.from(body)).toString('hex')).toBe(expected);
  });

  it('allows 5 minutes either way, and no more', () => {
    const body = Buffer.from('{}');
    const at = 1_700_000_000;
    const header = `t=${at},v1=${signPayload('secret', at, body).toString('hex')}`;
    for (const age of [0, 300, -300]) {
      expect(signatureProblem(header, body, 'secret', at + age)).toBeNull();
    }
    for (const age of [301, -301]) {
      expect(signatureProblem(header, body, 'secret', at + age)).toMatch('timestamp');
    }
  });

  it('is checked on the exact bytes, so spacing and unusual text survive', async () => {
    const { id } = await world.newOrder();
    const event = randomUUID();
    const body = `{ "note": "café ☕",\n  "type":"payment.succeeded", "id" : "${event}",
      "data": {"amount": ${TOTAL}.00, "order_id": "${id}"} }`;
    expect((await world.webhook(body)).json()).toEqual({ event_id: event, result: 'applied' });
  });

  it('refuses every kind of forgery, and changes nothing', async () => {
    const { id } = await world.newOrder();
    const body = paymentEvent(id);
    const time = now();
    const good = signPayload('test-webhook-secret', time, Buffer.from(body)).toString('hex');
    const forgeries = [
      world.webhook(body, { secret: 'a-guessed-secret' }),
      world.webhook(body, { time: time - 301 }),
      world.webhook(body, { time: time + 310 }),
      world.webhook(body, { signature: `t=${time + 1},v1=${good}` }), // time changed after signing
      world.webhook(body.replace('209', '1'), { signature: `t=${time},v1=${good}` }),
      world.webhook(body, { signature: `t=${time},v1=${good.slice(2)}` }),
      world.webhook(body, { signature: `v1=${good}` }),
      world.webhook(body, { signature: '' }),
      world.webhook(body, { signature: 'nonsense' }),
      world.server.app.inject({ method: 'POST', url: '/api/payments/webhook', payload: body }),
      world.server.app.inject({ method: 'POST', url: '/api/payments/webhook' }),
    ];
    for (const response of await Promise.all(forgeries)) {
      expectError(response, 401, 'INVALID_SIGNATURE');
    }
    expect((await readOrder(id)).paid).toBe(false);
    expect(await world.count('payments', id)).toBe(0);
  });

  it('comes before parsing: bad JSON is 401 unsigned and 400 signed', async () => {
    expectError(await world.webhook('{"id":', { secret: 'wrong' }), 401, 'INVALID_SIGNATURE');
    expectError(await world.webhook('{"id":'), 400, 'BAD_REQUEST');
    expectError(await world.webhook('{"id":"evt"}'), 400, 'VALIDATION_ERROR');
  });
});

describe('payment', () => {
  it('sets paid, leaves the status, and lets the restaurant accept', async () => {
    const { id } = await world.newOrder();
    expectError(await world.setStatus(id, 'ACCEPTED', world.restaurant), 409, 'ORDER_NOT_PAID');

    expect((await world.pay(id)).statusCode).toBe(200);
    expect(await readOrder(id)).toMatchObject({ status: 'PLACED', paid: true });
    expect((await world.setStatus(id, 'ACCEPTED', world.restaurant)).statusCode).toBe(200);
  });

  it('is applied once when the same event arrives 20 times at once', async () => {
    const { id } = await world.newOrder();
    const event = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => world.pay(id, { event })),
    );
    expect(tally(responses)).toEqual({ 200: 20 });
    const results = responses.map((response) => response.json<{ result: string }>().result);
    expect(results.filter((result) => result === 'applied')).toHaveLength(1);
    expect(results.filter((result) => result === 'duplicate')).toHaveLength(19);
    expect(await world.count('payments', id)).toBe(1);
    expect(await world.count('webhook_events', event)).toBe(1);
  });

  it('changes nothing when an event is repeated, even with other contents', async () => {
    const { id } = await world.newOrder();
    const other = await world.newOrder();
    const event = randomUUID();
    await world.pay(id, { event });
    const paidAt = await world.db.query('SELECT paid_at FROM orders WHERE id = $1', [id]);

    for (const [target, amount] of [
      [id, TOTAL],
      [id, 1],
      [other.id, TOTAL],
    ] as const) {
      const repeat = await world.pay(target, { event, amount });
      expect(repeat.statusCode).toBe(200);
      expect(repeat.json()).toMatchObject({ result: 'duplicate' });
    }
    expect((await readOrder(other.id)).paid).toBe(false);
    const after = await world.db.query('SELECT paid_at FROM orders WHERE id = $1', [id]);
    expect(after.rows).toEqual(paidAt.rows);
  });

  it('is applied once when different events for one order arrive together', async () => {
    const { id } = await world.newOrder();
    const responses = await Promise.all(Array.from({ length: 10 }, () => world.pay(id)));
    expect(tally(responses)).toEqual({ 200: 10 });
    const results = responses.map((response) => response.json<{ result: string }>().result);
    expect(results.filter((result) => result === 'applied')).toHaveLength(1);
    expect(results.filter((result) => result === 'ignored')).toHaveLength(9);
    expect(await world.count('payments', id)).toBe(1);
  });

  it.each([TOTAL - 1, TOTAL + 0.01, TOTAL + 0.001, -TOTAL, 0])(
    'rejects an amount of %d and records nothing',
    async (amount) => {
      const { id } = await world.newOrder();
      const event = randomUUID();
      expectError(await world.pay(id, { event, amount }), 409, 'AMOUNT_MISMATCH');
      expect((await readOrder(id)).paid).toBe(false);
      expect(await world.count('webhook_events', event)).toBe(0);
      // The provider can still send the right amount under the same event ID.
      expect((await world.pay(id, { event })).json()).toMatchObject({ result: 'applied' });
    },
  );

  it('is 404 for an unknown order, and ignores other event types', async () => {
    expectError(await world.pay(randomUUID()), 404, 'ORDER_NOT_FOUND');

    const { id } = await world.newOrder();
    const body = paymentEvent(id).replace('payment.succeeded', 'payment.failed');
    const response = await world.webhook(body);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ result: 'ignored' });
    expect((await readOrder(id)).paid).toBe(false);
  });
});

describe('payment and cancellation', () => {
  it('records a payment after cancellation, and the order stays cancelled', async () => {
    const { id } = await world.newOrder();
    await world.setStatus(id, 'CANCELLED', world.customer);
    expect((await world.pay(id)).json()).toMatchObject({ result: 'applied' });
    expect(await readOrder(id)).toMatchObject({ status: 'CANCELLED', paid: true });
    expect(await world.count('payments', id)).toBe(1);
    const accept = await world.setStatus(id, 'ACCEPTED', world.restaurant);
    expectError(accept, 409, 'ILLEGAL_TRANSITION');
  });

  it('leaves a valid state when both happen at the same moment', async () => {
    const orders = await Promise.all(Array.from({ length: 20 }, () => world.newOrder()));
    await Promise.all(
      orders.map(async ({ id }, index) => {
        const pay = () => world.pay(id);
        const cancel = () => world.setStatus(id, 'CANCELLED', world.customer);
        // Half start with the payment and half with the cancellation, so both orders occur.
        const calls = index % 2 === 0 ? [pay, cancel] : [cancel, pay];
        expect(tally(await Promise.all(calls.map((call) => call())))).toEqual({ 200: 2 });
        expect(await readOrder(id)).toMatchObject({ status: 'CANCELLED', paid: true });
        expect(await world.count('payments', id)).toBe(1);
        expect(await world.count('order_events', id)).toBe(2);
      }),
    );
  });

  it('never accepts an unpaid order when payment and acceptance race', async () => {
    const orders = await Promise.all(Array.from({ length: 20 }, () => world.newOrder()));
    for (const { id } of orders) {
      const [paid, accepted] = await Promise.all([
        world.pay(id),
        world.setStatus(id, 'ACCEPTED', world.restaurant),
      ]);
      expect(paid.statusCode).toBe(200);
      expect([200, 409]).toContain(accepted.statusCode);
      expect(await readOrder(id)).toMatchObject({
        paid: true,
        status: accepted.statusCode === 200 ? 'ACCEPTED' : 'PLACED',
      });
    }
  });
});
