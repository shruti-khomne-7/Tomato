import { existsSync } from 'node:fs';

// Picks up POSTGRES_PORT and REDIS_PORT from .env. Variables that are already set win.
if (existsSync('.env')) process.loadEnvFile('.env');

const postgresPort = process.env.POSTGRES_PORT ?? '15432';
const redisPort = process.env.REDIS_PORT ?? '16379';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  `postgres://tomato:tomato@localhost:${postgresPort}/tomato_test`;
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? `redis://localhost:${redisPort}/15`;
