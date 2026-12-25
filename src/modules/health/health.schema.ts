import { z } from 'zod';

const status = z.enum(['up', 'down']);
const dependency = z.object({
  status,
  latency_ms: z.number().nullable().describe('Null when the check failed'),
});

export const healthReportSchema = z.object({
  status: z.enum(['ok', 'unavailable']).describe('ok when Postgres and Redis both answer'),
  checks: z.object({ postgres: dependency, redis: dependency }),
  worker: z
    .object({ status, last_heartbeat_at: z.string().nullable() })
    .describe('For information only. It does not change the overall status'),
});

export type HealthReport = z.infer<typeof healthReportSchema>;
