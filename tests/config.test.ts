import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/shared/config.js';

const valid = {
  DATABASE_URL: 'postgres://user:db-password@localhost:5432/tomato',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'a-long-enough-secret-for-signing-tokens',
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
      jwtSecret: valid.JWT_SECRET,
      paymentWebhookSecret: valid.PAYMENT_WEBHOOK_SECRET,
      evalHooksEnabled: false,
      clientIpHeader: null,
      dispatchRadiusKm: 5,
      offerSeconds: 30,
      batchingEnabled: true,
      surgeEnabled: true,
      gemini: null,
      admin: null,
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
      /DATABASE_URL.*\n.*REDIS_URL.*\n.*JWT_SECRET.*\n.*PAYMENT_WEBHOOK_SECRET/,
    );
  });

  it.each([
    ['PORT', 'abc'],
    ['PORT', '70000'],
    ['LOG_LEVEL', 'loud'],
    ['DATABASE_URL', 'mysql://localhost/tomato'],
    ['REDIS_URL', 'localhost:6379'],
    ['JWT_SECRET', 'only-31-characters-long-secret-'],
    ['PAYMENT_WEBHOOK_SECRET', 'short'],
    ['EVAL_HOOKS_ENABLED', 'yes'],
    ['DISPATCH_RADIUS_KM', '0'],
    ['OFFER_SECONDS', '0'],
  ])('rejects %s=%s', (name, value) => {
    const load = () => loadConfig({ ...valid, [name]: value });
    expect(load).toThrow(ConfigError);
    expect(load).toThrow(name);
  });

  it('uses Gemini only when a key is set, and never prints the key', () => {
    expect(loadConfig({ ...valid, GEMINI_API_KEY: 'g-key\r\n' }).gemini).toEqual({
      apiKey: 'g-key',
      model: 'gemini-3.5-flash-lite',
    });
    const load = () => loadConfig({ ...valid, GEMINI_API_KEY: 'g-key', GEMINI_MODEL: 'a/b?key' });
    expect(load).toThrow('GEMINI_MODEL');
    expect(load).not.toThrow('g-key');
  });

  it('treats empty text as not set', () => {
    const config = loadConfig({ ...valid, PORT: '', ADMIN_EMAIL: '', ADMIN_PASSWORD: '' });
    expect(config).toMatchObject({ port: 3000, admin: null });
    expect(() => loadConfig({ ...valid, JWT_SECRET: '' })).toThrow('JWT_SECRET: is required');
  });

  it('needs the admin email and password together', () => {
    const email = 'admin@example.com';
    const password = 'a-long-password';
    expect(loadConfig({ ...valid, ADMIN_EMAIL: email, ADMIN_PASSWORD: password }).admin).toEqual({
      email,
      password,
    });
    expect(() => loadConfig({ ...valid, ADMIN_EMAIL: email })).toThrow('ADMIN_PASSWORD');
    expect(() => loadConfig({ ...valid, ADMIN_PASSWORD: password })).toThrow('ADMIN_EMAIL');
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
