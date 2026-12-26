import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Database } from '../../shared/db.js';
import { errorResponseSchema } from '../../shared/errors.js';
import { requireRole } from '../auth/tokens.js';
import { orderParamsSchema } from '../orders/orders.schema.js';
import { findOrder } from '../orders/orders.service.js';
import type { Tracking } from './tracking.js';

const EXAMPLE = {
  type: 'location',
  order_id: '0b8f6c1e-54c0-4c52-9d0b-6c1f1f6a2a11',
  status: 'PICKED_UP',
  rider_id: 'ee6870dc-b44a-41b7-8ce7-8c56ca8570c2',
  rider_location: {
    lat: 18.5204,
    lng: 73.8567,
    online: true,
    last_seen_at: '2026-12-26T09:00:00.000Z',
  },
  eta_seconds: 415,
  eta_minutes: 7,
  eta_at: '2026-12-26T09:06:55.000Z',
};

export function trackingRoutes(db: Database, tracking: Tracking): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.addHook('preClose', (closed) => {
      tracking.closeAll();
      closed();
    });

    app.get(
      '/api/orders/:id/track',
      {
        onRequest: [
          // A browser's EventSource cannot send headers, so this one route also takes ?token=.
          (request, _reply, next) => {
            const { token } = request.query as { token?: unknown };
            if (request.headers.authorization === undefined && typeof token === 'string') {
              request.headers.authorization = `Bearer ${token}`;
            }
            next();
          },
          requireRole(),
        ],
        schema: {
          tags: ['orders'],
          summary: 'Follow an order live (Server-Sent Events)',
          description: [
            'Sends the current state at once, then an update on every status change, rider',
            'assignment and rider ping, and a heartbeat every 15 seconds. Each message is one',
            '`data:` line of JSON. `type` is snapshot, status, rider_assigned, location or',
            'heartbeat, and every message holds the complete state. The rider is shown only while',
            'assigned. After DELIVERED or CANCELLED the last state is sent and the stream closes;',
            'a browser that then reconnects gets a 204, which tells EventSource to stop.',
            `\n\nExample message:\n\n\`data: ${JSON.stringify(EXAMPLE)}\``,
          ].join(' '),
          security: [{ bearerAuth: [] }],
          params: orderParamsSchema,
          querystring: z.object({
            token: z
              .string()
              .optional()
              .describe('The same token, for browsers. Prefer the Authorization header'),
          }),
          response: {
            200: { description: 'A stream of updates', content: { 'text/event-stream': { schema: z.string() } } },
            204: z.null().describe('Reconnected after the order was finished'),
            400: errorResponseSchema,
            401: errorResponseSchema,
            403: errorResponseSchema,
            404: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const order = await findOrder(db, request.user, request.params.id);
        const finished = order.status === 'DELIVERED' || order.status === 'CANCELLED';
        if (finished && request.headers['last-event-id'] !== undefined) {
          return reply.status(204).send(null);
        }

        reply.hijack();
        reply.raw.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          'x-accel-buffering': 'no',
          'x-content-type-options': 'nosniff',
          'x-request-id': request.id,
        });
        tracking.open(order.id, reply.raw);
        return reply;
      },
    );
    done();
  };
}
