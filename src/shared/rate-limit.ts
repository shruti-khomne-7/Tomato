import type { Redis } from 'ioredis';
import { AppError } from './errors.js';
import type { Logger } from './logger.js';

export interface Limit {
  name: string;
  requests: number;
  seconds: number;
}

/**
 * Generous enough that only a broken or hostile client notices. Never limited: the payment
 * webhook (the provider would lose payments), the eval hook, and the users it creates.
 */
export const LIMITS = {
  /** All requests of one signed-in user. A rider's app needs about 80 a minute. */
  user: { name: 'user', requests: 600, seconds: 60 },
  /** Guesses at one account's password, wherever they come from. */
  loginPerEmail: { name: 'login-email', requests: 10, seconds: 60 },
  /** Each of these costs a slow password hash, so one address gets only so many. */
  passwordsPerAddress: { name: 'password-ip', requests: 60, seconds: 60 },
  /** Questions of one user. Gemini's free tier is shared by everyone. */
  support: { name: 'support', requests: 30, seconds: 60 },
  /** Demo orders started from one address. Each takes about a minute of pings. */
  demo: { name: 'demo', requests: 6, seconds: 60 },
  /** Showcase visits started from one address. A jury may share one. */
  visit: { name: 'visit', requests: 20, seconds: 600 },
} as const satisfies Record<string, Limit>;

/** Counts one request, and starts the clock with the first one. Both in one step. */
const COUNT = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
  return { count, redis.call('PTTL', KEYS[1]) }
`;

export class RateLimitError extends AppError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, 'RATE_LIMITED', `Too many requests. Try again in ${retryAfterSeconds} seconds`);
  }
}

export class RateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly log: Logger,
  ) {}

  /** Throws a 429 when this user, email or address has used up its share. */
  async check({ name, requests, seconds }: Limit, who: string): Promise<void> {
    let count: number;
    let leftMs: number;
    try {
      [count, leftMs] = (await this.redis.eval(
        COUNT,
        1,
        `limit:${name}:${who.toLowerCase()}`,
        seconds * 1000,
      )) as [number, number];
    } catch (error) {
      // Without Redis nobody can be counted. Serving everyone beats serving no one.
      this.log.warn({ err: error, limit: name }, 'rate limit skipped');
      return;
    }
    if (count > requests) throw new RateLimitError(Math.max(1, Math.ceil(leftMs / 1000)));
  }
}
