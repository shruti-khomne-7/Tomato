import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/shared/config.js';

const valid = {
  DATABASE_URL: 'postgres://user:db-password@localhost:5432/tomato',
  REDIS_URL: 'redis://localhost:6379',
  PAYMENT_WEBHOOK_SECRET: 'a-long-enough-secret',
};

describe('loadConfig', () => {
  it('fills in defaults, with the eval hook off', () => {
    expect(loadConfig(valid)).toEqual({
      host: '0.0.0.0',
      port: 3000,
      logLevel: 'info',
      databaseUrl: valid.DATABASE_URL,
      redisUrl: valid.REDIS_URL,
      paymentWebhookSecret: valid.PAYMENT_WEBHOOK_SECRET,
      evalHooksEnabled: false,
    });
  });

  it('reads numbers and switches from text', () => {
    const config = loadConfig({ ...valid, PORT: '8080', EVAL_HOOKS_ENABLED: 'true' });
    expect(config.port).toBe(8080);
    expect(config.evalHooksEnabled).toBe(true);
  });

  it('keeps the eval hook off for the text "false"', () => {
    expect(loadConfig({ ...valid, EVAL_HOOKS_ENABLED: 'false' }).evalHooksEnabled).toBe(false);
  });

  it('reports every missing variable at once', () => {
    expect(() => loadConfig({})).toThrow(
      /DATABASE_URL.*\n.*REDIS_URL.*\n.*PAYMENT_WEBHOOK_SECRET/,
    );
  });

  it.each([
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['LOG_LEVEL', 'loud'],
    ['DATABASE_URL', 'mysql://localhost/tomato'],
    ['REDIS_URL', 'localhost:6379'],
    ['PAYMENT_WEBHOOK_SECRET', 'short'],
    ['EVAL_HOOKS_ENABLED', 'yes'],
  ])('rejects %s=%s', (name, value) => {
    const load = () => loadConfig({ ...valid, [name]: value });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(name);
  });

  it('never prints a secret', () => {
    let message = '';
    try {
      loadConfig({ ...valid, DATABASE_URL: 'http://db-password@x', PAYMENT_WEBHOOK_SECRET: 'tiny' });
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toMatch(/db-password|tiny/);
  });
});
