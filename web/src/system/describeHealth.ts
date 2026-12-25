import type { HealthReport } from '../../../src/modules/health/health.schema.js';

export interface SystemPart {
  name: string;
  purpose: string;
  isUp: boolean;
  /** The large figure, with the unit it is counted in. Just "Down" when there is no reading. */
  figure: string;
  unit: string;
}

export interface SystemSummary {
  headline: string;
  parts: SystemPart[];
}

type Reading = Pick<SystemPart, 'figure' | 'unit'>;

const DOWN: Reading = { figure: 'Down', unit: '' };

function latency(check: HealthReport['checks']['postgres']): Reading {
  if (check.latency_ms === null) return DOWN;
  return { figure: check.latency_ms < 1 ? '<1' : String(Math.round(check.latency_ms)), unit: 'ms' };
}

function sinceHeartbeat(report: HealthReport, now: Date): Reading {
  const { last_heartbeat_at: last } = report.worker;
  if (last === null) return DOWN;
  // The server clock may run slightly ahead of this one.
  const seconds = Math.max(0, Math.round((now.getTime() - Date.parse(last)) / 1000));
  return { figure: String(seconds), unit: 's ago' };
}

/** Turns the API report into the words and figures on the System page. */
export function describeHealth(report: HealthReport, now: Date): SystemSummary {
  const parts: SystemPart[] = [
    {
      name: 'Database',
      purpose: 'Keeps orders, offers and payments',
      isUp: report.checks.postgres.status === 'up',
      ...latency(report.checks.postgres),
    },
    {
      name: 'Live store',
      purpose: 'Keeps rider positions and the job queue',
      isUp: report.checks.redis.status === 'up',
      ...latency(report.checks.redis),
    },
    {
      name: 'Dispatch worker',
      purpose: 'Runs jobs in the background and signals every 10 seconds',
      isUp: report.worker.status === 'up',
      ...sinceHeartbeat(report, now),
    },
  ];

  const down = parts.filter((part) => !part.isUp).map((part) => part.name.toLowerCase());
  return {
    headline:
      down.length === 0
        ? 'Everything is running'
        : `Not answering: ${new Intl.ListFormat('en').format(down)}`,
    parts,
  };
}
