import { describe, expect, it } from 'vitest';
import type { HealthReport } from '../src/modules/health/health.schema.js';
import { describeHealth } from '../web/src/system/describeHealth.js';

const now = new Date('2026-12-25T09:00:08Z');
const healthy: HealthReport = {
  status: 'ok',
  checks: {
    postgres: { status: 'up', latency_ms: 2.4 },
    redis: { status: 'up', latency_ms: 0.3 },
  },
  worker: { status: 'up', last_heartbeat_at: '2026-12-25T09:00:00.000Z' },
};

describe('System page wording', () => {
  it('shows real readings when all is well', () => {
    const { headline, parts } = describeHealth(healthy, now);
    expect(headline).toBe('Everything is running');
    expect(parts.map((part) => `${part.figure} ${part.unit}`)).toEqual(['2 ms', '<1 ms', '8 s ago']);
  });

  it('names what is down', () => {
    const { headline, parts } = describeHealth(
      {
        status: 'unavailable',
        checks: { ...healthy.checks, redis: { status: 'down', latency_ms: null } },
        worker: { status: 'down', last_heartbeat_at: null },
      },
      now,
    );
    expect(headline).toBe('Not answering: live store and dispatch worker');
    expect(parts.map((part) => part.figure)).toEqual(['2', 'Down', 'Down']);
  });

  it('never shows a negative age when the server clock is ahead', () => {
    const early = new Date('2026-12-25T08:59:58Z');
    expect(describeHealth(healthy, early).parts[2]?.figure).toBe('0');
  });
});
