import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { Redis } from 'ioredis';
import { authRoutes } from './modules/auth/auth.routes.js';
import { type Caller, registerTokens } from './modules/auth/tokens.js';
import { Demos } from './modules/demo/demo.js';
import { demoRoutes } from './modules/demo/demo.routes.js';
import { Rushes } from './modules/demo/rush.js';
import { visitRoutes } from './modules/demo/visits.routes.js';
import { Visits } from './modules/demo/visits.js';
import type { DispatchSignals } from './modules/dispatch/dispatch-queue.js';
import { dispatchRoutes } from './modules/dispatch/dispatch.routes.js';
import type { Surges } from './modules/dispatch/surge.js';
import { evalRoutes } from './modules/eval/eval.routes.js';
import { healthRoutes } from './modules/health/health.routes.js';
import type { LocationStore } from './modules/locations/location-store.js';
import { locationRoutes } from './modules/locations/locations.routes.js';
import { orderRoutes } from './modules/orders/orders.routes.js';
import { paymentRoutes } from './modules/payments/payments.routes.js';
import type { Assistant } from './modules/support/assistant.js';
import { supportRoutes } from './modules/support/support.routes.js';
import type { Tracking } from './modules/tracking/tracking.js';
import { trackingRoutes } from './modules/tracking/tracking.routes.js';
import type { Config } from './shared/config.js';
import type { Database } from './shared/db.js';
import { LIMITS, RateLimiter } from './shared/rate-limit.js';
import {
  errorResponseSchema,
  handleError,
  pathOf,
  registerErrorHandling,
} from './shared/errors.js';
import { requestId } from './shared/logger.js';

export function createApp(
  logLevel: Config['logLevel'],
  logTo: NodeJS.WritableStream = process.stdout,
): FastifyInstance {
  const app = Fastify({
    logger: {
      level: logLevel,
      stream: logTo,
      // Headers are never logged. Neither is the query string, because it may hold a token.
      serializers: {
        req: (request: FastifyRequest) => ({
          method: request.method,
          path: pathOf(request),
          remoteAddress: request.ip,
        }),
      },
    },
    genReqId: requestId,
    // Malformed URLs fail before routing, so they need our error format separately.
    frameworkErrors: handleError,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  app.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id).header('x-content-type-options', 'nosniff');
    // Many clients name a content type even when they send nothing, as when accepting an offer.
    const { 'content-length': length, 'transfer-encoding': chunked } = request.headers;
    if (chunked === undefined && (length === undefined || length === '0')) {
      delete request.headers['content-type'];
    }
    done();
  });
  return app;
}

/** Every address the frontend has a page for, besides "/". */
const PAGES = [
  '/customer',
  '/restaurant',
  '/rider/1',
  '/rider/2',
  '/rider/3',
  '/operations',
  '/demos',
  '/proof',
  '/track',
  '/system',
];

export interface AppDependencies {
  config: Pick<
    Config,
    'jwtSecret' | 'paymentWebhookSecret' | 'evalHooksEnabled' | 'clientIpHeader'
  >;
  db: Database;
  redis: Redis;
  locations: LocationStore;
  dispatch: DispatchSignals;
  /** Null when surges are switched off. */
  surges: Surges | null;
  tracking: Tracking;
  assistant: Assistant;
  /** Folder of the built frontend. Left out when only the API should be served. */
  webRoot?: string;
}

export async function registerRoutes(
  app: FastifyInstance,
  {
    config,
    db,
    redis,
    locations,
    dispatch,
    surges,
    tracking,
    assistant,
    webRoot,
  }: AppDependencies,
): Promise<void> {
  // Swagger only sees routes that are registered after it.
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Tomato Live API',
        description: 'Order dispatch and live rider tracking.',
        version: '0.1.0',
      },
      tags: [
        { name: 'auth', description: 'Accounts and tokens' },
        { name: 'orders', description: 'Placing orders and moving them along' },
        { name: 'riders', description: 'Rider positions, offers and accepting them' },
        { name: 'payments', description: 'Signed events from the payment provider' },
        { name: 'support', description: 'Questions about orders, and late orders' },
        { name: 'eval', description: 'Test hooks, present only when switched on' },
        { name: 'demo', description: 'The showcase, present only when switched on' },
        { name: 'system', description: 'Service status' },
      ],
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  // Everyone who signs in can reach their limit, so every such route documents it.
  app.addHook('onRoute', ({ schema }) => {
    if (schema?.security) {
      schema.response = {
        ...(schema.response as object),
        429: errorResponseSchema.describe('Too many requests. Retry-After says when to try again'),
      };
    }
  });

  await registerTokens(app, config.jwtSecret);

  const limiter = new RateLimiter(redis, app.log);
  // Behind a proxy every connection comes from the proxy, so it names the visitor in a header.
  // Anyone could send that header, so it only counts when the config says there is a proxy.
  const addressOf = (request: FastifyRequest): string => {
    const named = config.clientIpHeader && request.headers[config.clientIpHeader];
    return typeof named === 'string' ? named : request.ip;
  };
  // After the route's own guard, which has verified the token and set request.user.
  app.addHook('preHandler', async (request) => {
    const caller = request.user as Caller | undefined;
    if (caller && caller.isTest !== true) await limiter.check(LIMITS.user, caller.id);
  });

  await app.register(healthRoutes(db, redis));
  await app.register(authRoutes(db, limiter, addressOf));
  await app.register(orderRoutes({ db, locations, dispatch, tracking }));
  await app.register(trackingRoutes(db, tracking));
  await app.register(locationRoutes(db, locations, dispatch));
  await app.register(dispatchRoutes(db, tracking, locations, surges));
  await app.register(supportRoutes(db, locations, assistant, limiter));
  await app.register(paymentRoutes(db, config.paymentWebhookSecret));
  if (config.evalHooksEnabled) {
    await app.register(evalRoutes(db));
    const demos = new Demos({ app, db, webhookSecret: config.paymentWebhookSecret });
    await app.register(demoRoutes(demos, limiter, addressOf));
    const visits = new Visits({
      app,
      db,
      locations,
      webhookSecret: config.paymentWebhookSecret,
    });
    await app.register(visitRoutes(visits, new Rushes(app, db, visits), limiter, addressOf));
  }

  if (webRoot !== undefined) {
    await app.register(fastifyStatic, {
      root: webRoot,
      cacheControl: false,
      setHeaders: (reply, path) => {
        // Built assets have a content hash in their name, so they can be cached for good.
        const isPage = path.endsWith('.html');
        reply.header(
          'cache-control',
          isPage ? 'no-cache' : 'public, max-age=31536000, immutable',
        );
        if (isPage) {
          reply.header('content-security-policy', "default-src 'self'; frame-ancestors 'none'");
        }
      },
    });
    // The page itself decides what to show for these addresses.
    for (const path of PAGES) {
      app.get(path, { schema: { hide: true } }, (_request, reply) => reply.sendFile('index.html'));
    }
  }
}
