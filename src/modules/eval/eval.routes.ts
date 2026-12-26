import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { errorResponseSchema } from '../../shared/errors.js';
import { type Role, signToken } from '../auth/tokens.js';
import { actorsSchema, createActorsSchema } from './eval.schema.js';
import { createActors } from './eval.service.js';

/** Registered only when EVAL_HOOKS_ENABLED is true. Otherwise the path is an ordinary 404. */
export function evalRoutes(db: Database): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      '/api/eval/actors',
      {
        schema: {
          tags: ['eval'],
          summary: 'Create test riders, restaurants and customers with tokens',
          body: createActorsSchema,
          response: { 201: actorsSchema, 400: errorResponseSchema },
        },
      },
      async (request, reply) => {
        const ids = await createActors(db, request.body);
        const withToken = (role: Role) => (id: string) => ({
          id,
          token: signToken(app, { id, role, isTest: true }),
        });
        return reply.status(201).send({
          riders: ids.riders
            .map(withToken('rider'))
            .map((rider) => ({ ...rider, capacity: request.body.rider_capacity })),
          restaurants: ids.restaurants.map(withToken('restaurant')),
          customers: ids.customers.map(withToken('customer')),
        });
      },
    );
    done();
  };
}
