import type { FastifyInstance, InjectOptions } from 'fastify';

export type Requester = <T>(
    token: string | null,
    method: 'GET' | 'POST',
    url: string,
    options?: Pick<InjectOptions, 'headers' | 'payload'>,
  ) => Promise<T>;

/** Sends ordinary requests to our own public routes, with every check they have. */
export function requesterFor(app: FastifyInstance): Requester {
  return async <T>(
    token: string | null,
    method: 'GET' | 'POST',
    url: string,
    { headers, payload }: Pick<InjectOptions, 'headers' | 'payload'> = {},
  ): Promise<T> => {
    const response = await app.inject({
      method,
      url,
      headers: { ...headers, ...(token !== null && { authorization: `Bearer ${token}` }) },
      ...(payload !== undefined && { payload }),
    });
    if (response.statusCode >= 300) {
      throw new Error(`Demo request ${method} ${url} was answered ${response.statusCode}`);
    }
    return response.json<T>();
  };
}
