import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { AppError } from '../src/shared/errors.js';
import { expectError } from './support/helpers.js';

describe('error format', () => {
  let app: FastifyInstance;

  // These routes exist only here, to trigger each kind of error through the real handler.
  beforeAll(async () => {
    app = createApp('silent');
    app
      .withTypeProvider<ZodTypeProvider>()
      .post('/orders', { schema: { body: z.object({ items: z.array(z.object({ qty: z.int() })) }) } }, () => 'ok');
    app.post('/no-body', () => 'ok');
    app.get('/conflict', () => {
      throw new AppError(409, 'ILLEGAL_TRANSITION', 'The order is already delivered');
    });
    app.get('/crash', () => {
      throw new Error('password=hunter2');
    });
    await app.ready();
  });
  afterAll(() => app.close());

  it('names the invalid field', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      payload: { items: [{ qty: 'two' }] },
    });
    expectError(response, 400, 'VALIDATION_ERROR');
    expect(response.json<{ error: { details: unknown[] } }>().error.details).toEqual([
      { path: 'body.items.0.qty', message: expect.stringContaining('number') as string },
    ]);
  });

  it('covers a body that is not JSON', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { 'content-type': 'application/json' },
      payload: '{"items":',
    });
    expectError(response, 400, 'BAD_REQUEST');
  });

  it.each(['application/json', 'application/x-www-form-urlencoded'])(
    'accepts an empty body that is labelled %s',
    async (type) => {
      const response = await app.inject({
        method: 'POST',
        url: '/no-body',
        headers: { 'content-type': type, 'content-length': '0' },
      });
      expect(response.statusCode).toBe(200);
    },
  );

  it('still demands a body where one is needed', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { 'content-type': 'application/json' },
    });
    expectError(response, 400, 'VALIDATION_ERROR');
  });

  it('covers an unsupported content type', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      headers: { 'content-type': 'text/csv' },
      payload: 'a,b',
    });
    expectError(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('covers a body over the size limit', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/orders',
      payload: { items: 'x'.repeat(1_100_000) },
    });
    expectError(response, 413, 'PAYLOAD_TOO_LARGE');
  });

  it('covers an unknown route, without echoing the query string', async () => {
    const response = await app.inject('/nope?token=secret');
    expectError(response, 404, 'NOT_FOUND');
    expect(response.body).toContain('/nope');
    expect(response.body).not.toContain('secret');
  });

  it('covers a malformed URL', async () => {
    expectError(await app.inject('/%zz'), 400, 'BAD_REQUEST');
  });

  it('passes on an expected error', async () => {
    const response = await app.inject('/conflict');
    expectError(response, 409, 'ILLEGAL_TRANSITION');
    expect(response.body).toContain('already delivered');
  });

  it('hides the cause of an unexpected error', async () => {
    const response = await app.inject('/crash');
    expectError(response, 500, 'INTERNAL_ERROR');
    expect(response.body).not.toContain('hunter2');
  });

  it('gives every response a request ID', async () => {
    const response = await app.inject('/nope');
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps a safe request ID and replaces an unsafe one', async () => {
    const safe = await app.inject({ url: '/nope', headers: { 'x-request-id': 'trace-42' } });
    expect(safe.headers['x-request-id']).toBe('trace-42');

    const unsafe = await app.inject({ url: '/nope', headers: { 'x-request-id': 'a b<script>' } });
    expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
