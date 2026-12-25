import { expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../src/app.js';
import type { Logger } from '../../src/shared/logger.js';

export function silentLog(): Logger {
  return createApp('silent').log;
}

/** The part of an app response these tests look at. */
export type Injected = Awaited<ReturnType<FastifyInstance['inject']>>;

export function expectError(response: Injected, status: number, code: string): void {
  expect(response.statusCode).toBe(status);
  const body: unknown = response.json();
  expect(body).toEqual({
    error: { code, message: expect.any(String) as string, details: expect.any(Array) as unknown[] },
  });
}
