import { z } from 'zod';

/** Not a coerced boolean: Boolean("false") is true, which would open the test hook by mistake. */
const onOrOff = (byDefault: 'true' | 'false') =>
  z
    .enum(['true', 'false'], 'must be true or false')
    .default(byDefault)
    .transform((value) => value === 'true');

const envSchema = z
  .object({
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    LOG_LEVEL: z
      .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
      .default('info'),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// URL' }),
    REDIS_URL: z.url({ protocol: /^rediss?$/, error: 'must be a redis:// or rediss:// URL' }),
    JWT_SECRET: z.string('is required').min(32, 'must be at least 32 characters'),
    PAYMENT_WEBHOOK_SECRET: z.string('is required').min(16, 'must be at least 16 characters'),
    EVAL_HOOKS_ENABLED: onOrOff('false'),
    BATCHING_ENABLED: onOrOff('true'),
    SURGE_ENABLED: onOrOff('true'),
    CLIENT_IP_HEADER: z.string().regex(/^[a-z-]+$/, 'must be a lower-case header name').optional(),
    DISPATCH_RADIUS_KM: z.coerce.number().min(0.1).max(50).default(5),
    OFFER_SECONDS: z.coerce.number().int().min(1).max(600).default(30),
    // Trimmed, because piping a value from a terminal often adds a line break.
    GEMINI_API_KEY: z.string().trim().min(1).optional(),
    GEMINI_MODEL: z.string().regex(/^[\w.-]+$/, 'must be a model name').default('gemini-3.5-flash-lite'),
    ADMIN_EMAIL: z.email('must be an email address').optional(),
    ADMIN_PASSWORD: z.string().min(12, 'must be at least 12 characters').max(128).optional(),
  })
  .refine((env) => (env.ADMIN_EMAIL === undefined) === (env.ADMIN_PASSWORD === undefined), {
    path: ['ADMIN_EMAIL'],
    error: 'must be set together with ADMIN_PASSWORD',
  });

export interface Config {
  host: string;
  port: number;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  paymentWebhookSecret: string;
  evalHooksEnabled: boolean;
  /** The header in which a trusted proxy puts the visitor's address. Null: use the connection. */
  clientIpHeader: string | null;
  /** How far from a restaurant to look for riders. */
  dispatchRadiusKm: number;
  /** How long a rider has to accept an offer. */
  offerSeconds: number;
  /** Whether a rider already collecting at a restaurant may be preferred for its next order. */
  batchingEnabled: boolean;
  /** Whether a long queue is served oldest first, by riders from farther away as well. */
  surgeEnabled: boolean;
  /** Null means support answers from its template only. */
  gemini: { apiKey: string; model: string } | null;
  /** The admin account to create at startup, when one is configured. */
  admin: { email: string; password: string } | null;
}

/** Names the variables that are wrong. Never includes their values, which may be secrets. */
export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // Hosts and Compose files often pass an unset variable as empty text. Both mean "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = envSchema.safeParse(present);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new ConfigError(`Invalid environment configuration:\n${problems.join('\n')}`);
  }

  const values = result.data;
  return {
    host: values.HOST,
    port: values.PORT,
    logLevel: values.LOG_LEVEL,
    databaseUrl: values.DATABASE_URL,
    redisUrl: values.REDIS_URL,
    jwtSecret: values.JWT_SECRET,
    paymentWebhookSecret: values.PAYMENT_WEBHOOK_SECRET,
    evalHooksEnabled: values.EVAL_HOOKS_ENABLED,
    clientIpHeader: values.CLIENT_IP_HEADER ?? null,
    dispatchRadiusKm: values.DISPATCH_RADIUS_KM,
    offerSeconds: values.OFFER_SECONDS,
    batchingEnabled: values.BATCHING_ENABLED,
    surgeEnabled: values.SURGE_ENABLED,
    gemini:
      values.GEMINI_API_KEY === undefined
        ? null
        : { apiKey: values.GEMINI_API_KEY, model: values.GEMINI_MODEL },
    admin:
      values.ADMIN_EMAIL !== undefined && values.ADMIN_PASSWORD !== undefined
        ? { email: values.ADMIN_EMAIL, password: values.ADMIN_PASSWORD }
        : null,
  };
}
