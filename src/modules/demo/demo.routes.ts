import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { errorResponseSchema } from '../../shared/errors.js';
import { LIMITS, type RateLimiter } from '../../shared/rate-limit.js';
import type { Demos } from './demo.js';

/** Registered only when EVAL_HOOKS_ENABLED is true. */
export function demoRoutes(
  demos: Demos,
  limiter: RateLimiter,
  addressOf: (request: FastifyRequest) => string,
): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.addHook('preClose', () => demos.stop());

    app.post(
      '/api/demo/orders',
      {
        schema: {
          tags: ['eval'],
          summary: 'Start a demo order',
          description:
            'Places an order that is paid, cooked, dispatched and delivered by itself in about a minute. The token belongs to its customer, and works with every order endpoint.',
          response: {
            201: z.object({ order_id: z.uuid(), token: z.string() }),
            429: errorResponseSchema.describe('Too many demos are running, or were started by you'),
          },
        },
      },
      async (request, reply) => {
        await limiter.check(LIMITS.demo, addressOf(request));
        return reply.status(201).send(await demos.start());
      },
    );
    done();
  };
}
