import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { errorResponseSchema } from '../../shared/errors.js';
import { requireRole } from '../auth/tokens.js';
import type { LocationStore } from '../locations/location-store.js';
import { describeLive, loadFacts } from '../tracking/order-facts.js';
import type { TrackingSignals } from '../tracking/tracking.js';
import type { DispatchSignals } from '../dispatch/dispatch-queue.js';
import {
  changeStatusSchema,
  createOrderHeadersSchema,
  createOrderSchema,
  orderParamsSchema,
  orderSchema,
  trackedOrderSchema,
} from './orders.schema.js';
import { changeStatus, createOrder, findOrder } from './orders.service.js';

const security = [{ bearerAuth: [] }];
const errors = { 400: errorResponseSchema, 401: errorResponseSchema, 403: errorResponseSchema };

export interface OrderRouteDependencies {
  db: Database;
  locations: LocationStore;
  dispatch: DispatchSignals;
  tracking: TrackingSignals;
}

export function orderRoutes({
  db,
  locations,
  dispatch,
  tracking,
}: OrderRouteDependencies): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      '/api/orders',
      {
        onRequest: requireRole('customer'),
        schema: {
          tags: ['orders'],
          summary: 'Place an order',
          description:
            'Repeating a request with the same Idempotency-Key returns the original order.',
          security,
          headers: createOrderHeadersSchema,
          body: createOrderSchema,
          response: {
            200: orderSchema.describe('The original order, from an earlier identical request'),
            201: orderSchema.describe('A new order'),
            ...errors,
            404: errorResponseSchema.describe('No such restaurant'),
            409: errorResponseSchema.describe('The key was used for a different order'),
          },
        },
      },
      async (request, reply) => {
        const { order, created } = await createOrder(
          db,
          request.user.id,
          request.headers['idempotency-key'],
          request.body,
        );
        return reply.status(created ? 201 : 200).send(order);
      },
    );

    app.get(
      '/api/orders/:id',
      {
        onRequest: requireRole(),
        schema: {
          tags: ['orders'],
          summary: 'Read an order, with its ETA',
          description: "For the order's customer, restaurant and assigned rider, and for admins.",
          security,
          params: orderParamsSchema,
          response: { 200: trackedOrderSchema, ...errors, 404: errorResponseSchema },
        },
      },
      async (request) => {
        const order = await findOrder(db, request.user, request.params.id);
        const [facts] = await loadFacts(db, locations, [order.id]);
        if (!facts) throw new Error('The order disappeared while it was read');
        return { ...order, restaurant_location: facts.restaurant, ...describeLive(facts) };
      },
    );

    app.post(
      '/api/orders/:id/status',
      {
        onRequest: requireRole(),
        schema: {
          tags: ['orders'],
          summary: 'Move an order to its next status',
          description: [
            'PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED.',
            'The restaurant sets ACCEPTED (once paid) and READY.',
            'The assigned rider sets PICKED_UP and DELIVERED.',
            'CANCELLED is open to the customer while PLACED,',
            'and to the restaurant or an admin until PICKED_UP.',
          ].join(' '),
          security,
          params: orderParamsSchema,
          body: changeStatusSchema,
          response: {
            200: orderSchema,
            ...errors,
            404: errorResponseSchema,
            409: errorResponseSchema.describe('Illegal step, or not paid yet'),
          },
        },
      },
      async (request) => {
        const order = await changeStatus(db, request.user, request.params.id, request.body.status);
        // Only now, after the commit, so the worker is sure to see the new status.
        tracking.orderChanged(order.id, 'status');
        if (order.status === 'READY') dispatch.orderReady(order.id);
        if (order.status === 'DELIVERED' || order.status === 'CANCELLED') dispatch.riderAvailable();
        return order;
      },
    );
    done();
  };
}
