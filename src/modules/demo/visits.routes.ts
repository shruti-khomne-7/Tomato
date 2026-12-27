import type { FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError, errorResponseSchema } from '../../shared/errors.js';
import { LIMITS, type RateLimiter } from '../../shared/rate-limit.js';
import { lateOrdersSchema } from '../support/support.schema.js';
import type { Rushes } from './rush.js';
import type { Visits } from './visits.js';
import {
  castRequestSchema,
  castSchema,
  newVisitSchema,
  paymentEvidenceSchema,
  paymentRequestSchema,
  rushStateSchema,
  visitStateSchema,
  visitSurgeSchema,
} from './visits.schema.js';

const security = [{ bearerAuth: [] }];
const errors = {
  401: errorResponseSchema,
  404: errorResponseSchema.describe('This visit has ended'),
};

/** Registered only when EVAL_HOOKS_ENABLED is true. */
export function visitRoutes(
  visits: Visits,
  rushes: Rushes,
  limiter: RateLimiter,
  addressOf: (request: FastifyRequest) => string,
): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.addHook('onReady', (ready) => {
      visits.startSweeping();
      ready();
    });
    app.addHook('preClose', () => rushes.stopAll());
    app.addHook('onClose', (_app, closed) => {
      visits.stopSweeping();
      closed();
    });

    /** The ID of the visit whose key came with the request. */
    const visitOf = async (request: FastifyRequest): Promise<string> => {
      const [, key] = /^Bearer (\S+)$/.exec(request.headers.authorization ?? '') ?? [];
      if (key === undefined) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Send the visit key as "Authorization: Bearer"');
      }
      const visitId = await visits.open(key);
      await limiter.check(LIMITS.user, visitId);
      return visitId;
    };

    app.post(
      '/api/demo/visits',
      {
        schema: {
          tags: ['demo'],
          summary: 'Start a visit to the showcase',
          description:
            'Creates a private customer, three restaurants and three riders. They work with every normal endpoint, and are deleted when the visit ends.',
          response: {
            201: newVisitSchema,
            429: errorResponseSchema.describe('Too many visits at the same time'),
          },
        },
      },
      async (request, reply) => {
        await limiter.check(LIMITS.visit, addressOf(request));
        return reply.status(201).send(await visits.start());
      },
    );

    app.get(
      '/api/demo/visit',
      {
        schema: {
          tags: ['demo'],
          summary: 'Read the orders and riders of a visit',
          security,
          response: { 200: visitStateSchema, ...errors },
        },
      },
      async (request) => visits.state(await visitOf(request)),
    );

    app.get(
      '/api/demo/visit/late-orders',
      {
        schema: {
          tags: ['demo'],
          summary: 'List the late orders of a visit, with reasons',
          description:
            'What operations sees at /api/admin/late-orders, but only for the orders of this visit. No admin token is involved.',
          security,
          response: { 200: lateOrdersSchema, ...errors },
        },
      },
      async (request) => visits.lateOrders(await visitOf(request)),
    );

    app.get(
      '/api/demo/visit/surge',
      {
        schema: {
          tags: ['demo'],
          summary: 'Show the surges at the restaurants of a visit',
          security,
          response: { 200: visitSurgeSchema, ...errors },
        },
      },
      async (request) => visits.surge(await visitOf(request)),
    );

    app.delete(
      '/api/demo/visit',
      {
        schema: {
          tags: ['demo'],
          summary: 'End a visit and delete everything in it',
          security,
          response: { 204: z.null(), ...errors },
        },
      },
      async (request, reply) => {
        const visitId = await visitOf(request);
        await rushes.stop(visitId);
        await visits.end(visitId);
        return reply.status(204).send(null);
      },
    );

    app.post(
      '/api/demo/visit/casts',
      {
        schema: {
          tags: ['demo'],
          summary: 'Add fresh sample users for one demo',
          security,
          body: castRequestSchema,
          response: { 201: castSchema, 400: errorResponseSchema, ...errors, 409: errorResponseSchema },
        },
      },
      async (request, reply) => {
        const visitId = await visitOf(request);
        return reply.status(201).send(await visits.addCast(visitId, request.body));
      },
    );

    app.post(
      '/api/demo/visit/payments',
      {
        schema: {
          tags: ['demo'],
          summary: 'Let the mock provider send a payment',
          description:
            "Signs an event for one of this visit's own orders and sends it to the public webhook. A forged or old one shows how the webhook refuses it.",
          security,
          body: paymentRequestSchema,
          response: { 200: paymentEvidenceSchema, 400: errorResponseSchema, ...errors },
        },
      },
      async (request) => {
        const { order_id, kind } = request.body;
        return visits.pay(await visitOf(request), order_id, kind);
      },
    );

    app.post(
      '/api/demo/visit/rush',
      {
        schema: {
          tags: ['demo'],
          summary: 'Start a small rush of 10 riders and 30 orders',
          security,
          response: { 202: rushStateSchema, ...errors, 409: errorResponseSchema },
        },
      },
      async (request, reply) => {
        const visitId = await visitOf(request);
        await rushes.start(visitId);
        return reply.status(202).send(await rushes.state(visitId));
      },
    );

    app.get(
      '/api/demo/visit/rush',
      {
        schema: {
          tags: ['demo'],
          summary: 'Count the orders of the rush, in the database',
          security,
          response: { 200: rushStateSchema, ...errors },
        },
      },
      async (request) => rushes.state(await visitOf(request)),
    );
    done();
  };
}
