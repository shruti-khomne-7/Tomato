import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { AppError, errorResponseSchema } from '../../shared/errors.js';
import { requireOwnId, requireRole } from '../auth/tokens.js';
import type { DispatchSignals } from '../dispatch/dispatch-queue.js';
import type { LocationStore, RiderPresence } from './location-store.js';
import {
  pingRequestSchema,
  riderParamsSchema,
  riderSchema,
  type RiderStatus,
} from './locations.schema.js';

const security = [{ bearerAuth: [] }];
const errors = { 400: errorResponseSchema, 401: errorResponseSchema, 403: errorResponseSchema };

function toRiderStatus(id: string, { online, lastPing }: RiderPresence): RiderStatus {
  return {
    id,
    online,
    last_seen_at: lastPing && new Date(lastPing.at).toISOString(),
    position: lastPing && { lat: lastPing.lat, lng: lastPing.lng },
  };
}

export function locationRoutes(
  db: Database,
  locations: LocationStore,
  dispatch: DispatchSignals,
): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      '/api/riders/:id/location',
      {
        onRequest: [requireRole('rider'), requireOwnId],
        schema: {
          tags: ['riders'],
          summary: "Send a rider's current position",
          description: 'Send one every 5 seconds. After 60 seconds of silence a rider is offline.',
          security,
          params: riderParamsSchema,
          body: pingRequestSchema,
          response: { 200: riderSchema, ...errors, 503: errorResponseSchema },
        },
      },
      async (request) => {
        // The ID comes from the token, so its spelling is always the same.
        const riderId = request.user.id;
        const { ping, cameOnline } = await locations
          .record(riderId, request.body)
          .catch((error: unknown) => {
            request.log.error({ err: error }, 'could not save a ping');
            throw new AppError(
              503,
              'LOCATIONS_UNAVAILABLE',
              'Positions cannot be saved right now. Keep sending pings',
            );
          });
        if (cameOnline) dispatch.riderAvailable();
        return toRiderStatus(riderId, { online: true, lastPing: ping });
      },
    );

    app.get(
      '/api/riders/:id',
      {
        onRequest: [requireRole('rider', 'admin'), requireOwnId],
        schema: {
          tags: ['riders'],
          summary: 'Show whether a rider is online, and where',
          description: 'For that rider, or an admin.',
          security,
          params: riderParamsSchema,
          response: { 200: riderSchema, ...errors, 404: errorResponseSchema },
        },
      },
      async (request) => {
        const id = request.params.id.toLowerCase();
        const { rowCount } = await db.query('SELECT 1 FROM riders WHERE id = $1', [id]);
        if (rowCount === 0) {
          throw new AppError(404, 'RIDER_NOT_FOUND', 'There is no rider with this ID');
        }
        return toRiderStatus(id, await locations.presence(id));
      },
    );
    done();
  };
}
