import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { AppError, errorResponseSchema } from '../../shared/errors.js';
import { paymentEventSchema, webhookHeadersSchema, webhookResultSchema } from './payments.schema.js';
import { applyPaymentEvent } from './payments.service.js';
import { signatureProblem } from './signature.js';

export function paymentRoutes(db: Database, secret: string): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    // Only inside this plugin, the body arrives as the exact bytes that were signed.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, parsed) => {
      parsed(null, body);
    });

    app.post(
      '/api/payments/webhook',
      {
        // Runs before validation: check the signature first, and only then read the JSON.
        preValidation: (request, _reply, next) => {
          const body: unknown = request.body;
          const rawBody = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
          const problem = signatureProblem(request.headers['x-signature'], rawBody, secret);
          if (problem !== null) {
            request.log.warn({ problem }, 'payment webhook refused');
            next(new AppError(401, 'INVALID_SIGNATURE', 'The webhook signature is not valid'));
            return;
          }
          try {
            (request as { body: unknown }).body = JSON.parse(rawBody.toString('utf8'));
            next();
          } catch {
            next(new AppError(400, 'BAD_REQUEST', 'The body is not valid JSON'));
          }
        },
        schema: {
          tags: ['payments'],
          summary: 'Receive a signed payment event',
          headers: webhookHeadersSchema,
          body: paymentEventSchema,
          response: {
            200: webhookResultSchema.describe('Received. Repeats also get 200'),
            400: errorResponseSchema,
            401: errorResponseSchema.describe('Bad signature, or a timestamp outside 5 minutes'),
            404: errorResponseSchema.describe('No such order'),
            409: errorResponseSchema.describe('The amount does not match the order total'),
          },
        },
      },
      async (request) => {
        const result = await applyPaymentEvent(db, request.body);
        request.log.info({ eventId: request.body.id, result }, 'payment webhook handled');
        return { event_id: request.body.id, result };
      },
    );
    done();
  };
}
