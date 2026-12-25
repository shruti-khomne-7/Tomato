import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { FastifyBaseLogger } from 'fastify';

/** JSON lines written by Fastify's logger. The app and the worker share one instance. */
export type Logger = FastifyBaseLogger;

const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Keeps a caller's X-Request-Id so one request can be followed across systems.
 * Anything unusual is replaced, because the value is written to our logs and headers.
 */
export function requestId(request: IncomingMessage): string {
  const incoming = request.headers['x-request-id'];
  return typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
}
