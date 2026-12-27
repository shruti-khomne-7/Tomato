import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { errorResponseSchema } from '../../shared/errors.js';
import type { TrackingSignals } from '../tracking/tracking.js';
import { requireOwnId, requireRole } from '../auth/tokens.js';
import type { LocationStore } from '../locations/location-store.js';
import { riderParamsSchema } from '../locations/locations.schema.js';
import { orderSchema } from '../orders/orders.schema.js';
import { findOrder } from '../orders/orders.service.js';
import { offerParamsSchema, riderOffersSchema, surgeReportSchema } from './dispatch.schema.js';
import { acceptOffer, openOffers } from './offers.service.js';
import type { Surges } from './surge.js';
import { reportSurges } from './surge-report.js';

const security = [{ bearerAuth: [] }];
const errors = { 400: errorResponseSchema, 401: errorResponseSchema, 403: errorResponseSchema };

export function dispatchRoutes(
  db: Database,
  tracking: TrackingSignals,
  locations: LocationStore,
  surges: Surges | null,
): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.get(
      '/api/riders/:id/offers',
      {
        onRequest: [requireRole('rider'), requireOwnId],
        schema: {
          tags: ['riders'],
          summary: "List a rider's open offers",
          description: 'Only offers that can still be accepted.',
          security,
          params: riderParamsSchema,
          response: { 200: riderOffersSchema, ...errors },
        },
      },
      async (request) => ({ offers: await openOffers(db, request.user.id) }),
    );

    app.post(
      '/api/riders/:id/offers/:offerId/accept',
      {
        onRequest: [requireRole('rider'), requireOwnId],
        schema: {
          tags: ['riders'],
          summary: 'Accept an offer',
          description:
            'Assigns the order to the rider. Repeating a successful accept returns 200 again.',
          security,
          params: offerParamsSchema,
          response: {
            200: orderSchema.describe('The order, now assigned to this rider'),
            ...errors,
            404: errorResponseSchema.describe('No such offer'),
            409: errorResponseSchema.describe(
              'Too late, the order is no longer available, or the rider is full',
            ),
          },
        },
      },
      async (request) => {
        const { orderId } = await acceptOffer(db, request.user.id, request.params.offerId);
        tracking.orderChanged(orderId, 'rider_assigned');
        return findOrder(db, request.user, orderId);
      },
    );

    app.get(
      '/api/admin/surge',
      {
        onRequest: requireRole('admin'),
        schema: {
          tags: ['riders'],
          summary: 'Show where a surge is going on',
          description:
            'A surge starts when at least 5 orders near a restaurant wait without an offer and the riders nearby cannot take them all. Until they all have an offer, the oldest go first and riders up to 8 km away are asked too.',
          security,
          response: { 200: surgeReportSchema, 401: errorResponseSchema, 403: errorResponseSchema },
        },
      },
      () => reportSurges(db, locations, surges),
    );
    done();
  };
}
