import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import pg from 'pg';
import { z } from 'zod';

export const errorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().describe('Stable, machine-readable code'),
      message: z.string().describe('What went wrong, for a person'),
      details: z
        .array(z.object({ path: z.string(), message: z.string() }))
        .describe('One entry per invalid field, otherwise empty'),
    }),
  })
  .describe('Every error from this API has this shape');

export type ErrorResponse = z.infer<typeof errorResponseSchema>;
type ErrorDetail = ErrorResponse['error']['details'][number];

/** An expected failure. Throw it anywhere and the handler below turns it into a response. */
export class AppError extends Error {
  override readonly name = 'AppError';
  /** Sent as Retry-After, for a refusal that ends by itself. */
  readonly retryAfterSeconds?: number;

  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message);
  }
}

/** Codes for requests that Fastify itself refuses before a route runs. */
const FRAMEWORK_CODES: Readonly<Record<number, string>> = {
  413: 'PAYLOAD_TOO_LARGE',
  414: 'URI_TOO_LONG',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

/** Postgres text cannot hold a zero character, which JSON allows as \u0000. */
const UNSTORABLE_TEXT = ['22021', '22P05'];

function toAppError(error: FastifyError | AppError): AppError | undefined {
  if (error instanceof AppError) return error;

  if (hasZodFastifySchemaValidationErrors(error)) {
    const details = error.validation.map((issue) => ({
      path: [error.validationContext, ...issue.instancePath.split('/')].filter(Boolean).join('.'),
      message: issue.message ?? 'is invalid',
    }));
    return new AppError(400, 'VALIDATION_ERROR', 'The request is not valid', details);
  }

  if (error instanceof pg.DatabaseError && UNSTORABLE_TEXT.includes(error.code)) {
    return new AppError(400, 'VALIDATION_ERROR', 'The request has text that cannot be stored');
  }

  const status = error.statusCode;
  if (status !== undefined && status >= 400 && status < 500) {
    return new AppError(status, FRAMEWORK_CODES[status] ?? 'BAD_REQUEST', error.message);
  }
  return undefined;
}

export function handleError(
  error: FastifyError | AppError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  let known = toAppError(error);
  if (known) {
    request.log.info({ code: known.code, statusCode: known.statusCode }, 'request refused');
  } else {
    // The cause goes to the log only. The caller finds it again through the request ID.
    request.log.error({ err: error }, 'unexpected error');
    known = new AppError(500, 'INTERNAL_ERROR', 'Something went wrong on our side');
  }

  if (known.retryAfterSeconds !== undefined) {
    void reply.header('retry-after', known.retryAfterSeconds);
  }
  const body: ErrorResponse = {
    error: { code: known.code, message: known.message, details: known.details },
  };
  void reply.status(known.statusCode).header('x-request-id', request.id).send(body);
}

/** The URL without its query string, which may hold a token. */
export function pathOf(request: FastifyRequest): string {
  return request.url.split('?', 1)[0] ?? '/';
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler(handleError);
  app.setNotFoundHandler((request, reply) => {
    handleError(
      new AppError(404, 'NOT_FOUND', `No route for ${request.method} ${pathOf(request)}`),
      request,
      reply,
    );
  });
}
