import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import type { Database } from '../../shared/db.js';
import { healthReportSchema } from './health.schema.js';
import { getHealth } from './health.service.js';

export function healthRoutes(db: Database, redis: Redis): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.get(
      '/health',
      {
        schema: {
          tags: ['system'],
          summary: 'Check Postgres, Redis and the worker',
          response: {
            200: healthReportSchema.describe('Postgres and Redis both answer'),
            503: healthReportSchema.describe('Postgres or Redis is not answering'),
          },
        },
      },
      async (request, reply) => {
        const report = await getHealth(db, redis, request.log);
        return reply
          .status(report.status === 'ok' ? 200 : 503)
          .header('cache-control', 'no-store')
          .send(report);
      },
    );
    done();
  };
}
