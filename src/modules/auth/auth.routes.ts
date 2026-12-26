import type { FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import type { Database } from '../../shared/db.js';
import { AppError, errorResponseSchema } from '../../shared/errors.js';
import { LIMITS, type RateLimiter } from '../../shared/rate-limit.js';
import { loginSchema, registerSchema, sessionSchema, userSchema } from './auth.schema.js';
import { findUser, logIn, registerUser } from './auth.service.js';
import { requireRole, signToken } from './tokens.js';

export function authRoutes(
  db: Database,
  limiter: RateLimiter,
  addressOf: (request: FastifyRequest) => string,
): FastifyPluginCallbackZod {
  return (app, _options, done) => {
    app.post(
      '/api/auth/register',
      {
        schema: {
          tags: ['auth'],
          summary: 'Create a customer, restaurant or rider account',
          body: registerSchema,
          response: {
            201: sessionSchema,
            400: errorResponseSchema,
            409: errorResponseSchema,
            429: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        await limiter.check(LIMITS.passwordsPerAddress, addressOf(request));
        const user = await registerUser(db, request.body);
        return reply.status(201).send({ token: signToken(app, user), user });
      },
    );

    app.post(
      '/api/auth/login',
      {
        schema: {
          tags: ['auth'],
          summary: 'Get a token with an email and password',
          body: loginSchema,
          response: {
            200: sessionSchema,
            400: errorResponseSchema,
            401: errorResponseSchema,
            429: errorResponseSchema,
          },
        },
      },
      async (request) => {
        await limiter.check(LIMITS.passwordsPerAddress, addressOf(request));
        await limiter.check(LIMITS.loginPerEmail, request.body.email);
        const user = await logIn(db, request.body.email, request.body.password);
        return { token: signToken(app, user), user };
      },
    );

    app.get(
      '/api/auth/me',
      {
        onRequest: requireRole(),
        schema: {
          tags: ['auth'],
          summary: 'Show who the token belongs to',
          security: [{ bearerAuth: [] }],
          response: { 200: userSchema, 401: errorResponseSchema },
        },
      },
      async (request) => {
        const user = await findUser(db, request.user.id);
        if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'This account no longer exists');
        return user;
      },
    );
    done();
  };
}
