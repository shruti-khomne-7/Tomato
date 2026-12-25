import { useEffect, useState } from 'react';
import type { HealthReport } from '../../../src/modules/health/health.schema.js';

const REFRESH_MS = 5_000;

export type HealthState =
  | { phase: 'checking' }
  | { phase: 'answered'; report: HealthReport; checkedAt: Date }
  | { phase: 'unreachable'; checkedAt: Date };

async function fetchHealth(signal: AbortSignal): Promise<HealthReport> {
  const response = await fetch('/health', { signal });
  // 503 still carries a full report: it says which part is down.
  if (!response.ok && response.status !== 503) {
    throw new Error(`Unexpected status ${response.status}`);
  }
  return (await response.json()) as HealthReport;
}

/** Asks again five seconds after each answer, so slow answers never pile up. */
export function useHealth(): HealthState {
  const [state, setState] = useState<HealthState>({ phase: 'checking' });

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;

    const refresh = async (): Promise<void> => {
      let next: HealthState;
      try {
        const report = await fetchHealth(controller.signal);
        next = { phase: 'answered', report, checkedAt: new Date() };
      } catch {
        // The page says so in words, which is all a visitor can use.
        next = { phase: 'unreachable', checkedAt: new Date() };
      }
      if (controller.signal.aborted) return;
      setState(next);
      timer = window.setTimeout(() => void refresh(), REFRESH_MS);
    };

    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  return state;
}
