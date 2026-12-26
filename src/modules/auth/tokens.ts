import fastifyJwt from '@fastify/jwt';
import type { FastifyInstance, FastifyRequest, onRequestAsyncHookHandler } from 'fastify';
import { AppError } from '../../shared/errors.js';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

/** Who is calling, taken from a verified token. */
export interface Caller {
  id: string;
  role: Role;
  /** Made by the eval hook. Rate limits do not apply, so load tests measure the real system. */
  isTest?: boolean;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; role: Role; test?: true };
    user: Caller;
  }
}

export async function registerTokens(app: FastifyInstance, secret: string): Promise<void> {
  await app.register(fastifyJwt, {
    secret,
    sign: { algorithm: 'HS256', expiresIn: '24h' },
    // Pinned, so a token cannot choose a weaker algorithm or "none".
    verify: { algorithms: ['HS256'] },
    formatUser: ({ sub, role, test }) => ({ id: sub, role, isTest: test === true }),
  });
}

export function signToken(app: FastifyInstance, { id, role, isTest }: Caller): string {
  return app.jwt.sign({ sub: id, role, ...(isTest === true && { test: true }) });
}

/**
 * Route guard. With no roles, any valid token passes.
 * Used as an onRequest hook, so it runs before the body is read or validated.
 */
export function requireRole(...roles: Role[]): onRequestAsyncHookHandler {
  return async (request) => {
    try {
      await request.jwtVerify();
    } catch (error) {
      request.log.info({ reason: error instanceof Error ? error.message : error }, 'token refused');
      throw new AppError(401, 'UNAUTHENTICATED', 'Send a valid token as "Authorization: Bearer"');
    }
    if (roles.length > 0 && !roles.includes(request.user.role)) {
      throw new AppError(403, 'FORBIDDEN', `This needs the role ${roles.join(' or ')}`);
    }
  };
}

/** Goes after requireRole on /riders/:id routes: riders act only for themselves, admins for all. */
export function requireOwnId(request: FastifyRequest<{ Params: { id: string } }>): Promise<void> {
  const { id, role } = request.user;
  if (role !== 'admin' && request.params.id.toLowerCase() !== id) {
    return Promise.reject(new AppError(403, 'FORBIDDEN', 'This belongs to someone else'));
  }
  return Promise.resolve();
}
