import type { ErrorResponse } from '../../src/shared/errors.js';

export interface Reply<T> {
  /** 0 when the server gave no answer at all. */
  status: number;
  ok: boolean;
  body: T | null;
  /** The server's own words when it refused, or ours when there was no answer. */
  problem: string | null;
}

interface CallOptions {
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

const NO_ANSWER = 'The server is not answering. Check your connection, then try again.';

/** One request to the real API. Never throws, so every caller has to look at the result. */
export async function call<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  { token, body, headers }: CallOptions = {},
): Promise<Reply<T>> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, {
      method,
      headers: {
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch {
    return { status: 0, ok: false, body: null, problem: NO_ANSWER };
  }
  const { ok, status } = response;
  const isJson = response.headers.get('content-type')?.includes('json') === true;
  const parsed: unknown = isJson && text !== '' ? JSON.parse(text) : null;
  if (ok) return { status, ok, body: parsed as T, problem: null };
  const refusal = parsed as Partial<ErrorResponse> | null;
  return { status, ok, body: parsed as T, problem: refusal?.error?.message ?? NO_ANSWER };
}

export const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
