import { useState } from 'react';
import type { Ticket } from './ticket.js';

export type DemoState = { phase: 'ready' } | { phase: 'starting' } | { phase: 'failed'; problem: string };

async function startDemo(): Promise<Ticket | string> {
  let response: Response;
  try {
    response = await fetch('/api/demo/orders', { method: 'POST' });
  } catch {
    return 'The server is not answering. Check your connection, then try again.';
  }
  if (response.ok) {
    const { order_id, token } = (await response.json()) as { order_id: string; token: string };
    return { orderId: order_id, token, isDemo: true };
  }
  if (response.status === 429) {
    const seconds = response.headers.get('retry-after') ?? '60';
    return `Enough demo orders are on the road right now. Try again in ${seconds} seconds.`;
  }
  if (response.status === 404) return 'Demo orders are switched off on this server.';
  return 'The server could not start a demo order. Try again in a moment.';
}

export function useDemo(onStarted: (ticket: Ticket) => void) {
  const [state, setState] = useState<DemoState>({ phase: 'ready' });

  const start = async (): Promise<void> => {
    if (state.phase === 'starting') return;
    setState({ phase: 'starting' });
    const result = await startDemo();
    if (typeof result === 'string') {
      setState({ phase: 'failed', problem: result });
    } else {
      setState({ phase: 'ready' });
      onStarted(result);
    }
  };
  return { state, start };
}
