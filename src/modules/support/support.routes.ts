import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { AppError, errorResponseSchema } from '../../shared/errors.js';
import { LIMITS, type RateLimiter } from '../../shared/rate-limit.js';
import { requireRole } from '../auth/tokens.js';
import type { LocationStore } from '../locations/location-store.js';
import { NO_ORDERS, templateAnswer } from './answers.js';
import type { Assistant } from './assistant.js';
import { findLateOrders } from './late-orders.js';
import { answerSchema, askSchema, lateOrdersSchema } from './support.schema.js';
import { latestOrderId, readSupportFacts } from './support-facts.js';

const security = [{ bearerAuth: [] }];

export function supportRoutes(
  db: Database,
  locations: LocationStore,
  assistant: Assistant,
  limiter: RateLimiter,
): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      '/api/support/ask',
      {
        onRequest: requireRole(),
        schema: {
          tags: ['support'],
          summary: 'Ask where an order is, or why it is late',
          description: [
            'An AI writes the answer from facts it looks up with tools. The status, ETA and delay',
            'reason beside it come straight from the database. If the answer does not match them,',
            'or the AI is unavailable, a fixed template built from the same facts is sent instead.',
          ].join(' '),
          security,
          body: askSchema,
          response: {
            200: answerSchema,
            400: errorResponseSchema,
            401: errorResponseSchema,
            403: errorResponseSchema.describe('The order belongs to someone else'),
            404: errorResponseSchema.describe('No such order'),
            429: errorResponseSchema,
          },
        },
      },
      async (request) => {
        const caller = request.user;
        await limiter.check(LIMITS.support, caller.id);
        const question = request.body.question ?? request.body.message ?? '';
        const orderId =
          request.body.order_id ?? request.body.orderId ?? (await latestOrderId(db, caller));
        if (orderId === null) {
          if (caller.role === 'admin') {
            throw new AppError(400, 'ORDER_ID_REQUIRED', 'An admin has to say which order_id');
          }
          return {
            answer: NO_ORDERS,
            order_id: null,
            status: null,
            eta_minutes: null,
            eta_at: null,
            delay_reason: null,
            late_minutes: null,
            source: 'template' as const,
          };
        }

        const read = (id: string) => readSupportFacts(db, locations, caller, id);
        const facts = await read(orderId);
        const written = await assistant.answer(question, facts, read);
        return {
          answer: written ?? templateAnswer(facts),
          order_id: facts.orderId,
          status: facts.status,
          eta_minutes: facts.etaMinutes,
          eta_at: facts.etaAt,
          delay_reason: facts.delayReason,
          late_minutes: facts.lateMinutes,
          source: written === null ? ('template' as const) : ('ai' as const),
        };
      },
    );

    app.get(
      '/api/admin/late-orders',
      {
        onRequest: requireRole('admin'),
        schema: {
          tags: ['support'],
          summary: 'List late orders and count them by reason',
          description:
            'Unfinished orders that are or will be late, and orders delivered late in the last 24 hours. Latest first, up to 200. The reasons follow fixed rules, not AI.',
          security,
          response: { 200: lateOrdersSchema, 401: errorResponseSchema, 403: errorResponseSchema },
        },
      },
      () => findLateOrders(db, locations),
    );
    done();
  };
}
