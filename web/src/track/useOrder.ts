import { useEffect, useState } from 'react';
import type { TrackedOrder } from '../../../src/modules/orders/orders.schema.js';
import { isFinished, type LiveUpdate } from './describeOrder.js';
import { type Following, receive } from './following.js';

/** What it takes to follow an order. */
export interface Ticket {
  orderId: string;
  token: string;
}

const RETRY_MS = 3_000;
/** The server sends something at least every 15 seconds. This much silence means a dead line. */
const SILENCE_MS = 40_000;

export type OrderState =
  { phase: 'loading' } | { phase: 'unreachable' } | { phase: 'not-found' } | Following;

/** Loads the order once, then follows its stream until it is finished. */
export function useOrder(ticket: Ticket | null): OrderState {
  const [state, setState] = useState<OrderState>({ phase: 'loading' });

  useEffect(() => {
    if (!ticket) return;
    const { orderId, token } = ticket;
    const leaving = new AbortController();
    let stream: EventSource | null = null;
    let timer: number | undefined;

    const again = (after: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        stream?.close();
        void open();
      }, after);
    };
    const lost = () => {
      setState((now) =>
        now.phase === 'following' ? { ...now, isConnected: false } : { phase: 'unreachable' },
      );
    };

    const open = async (): Promise<void> => {
      let response: Response;
      let order: TrackedOrder;
      try {
        response = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: leaving.signal,
        });
        if ([400, 401, 403, 404].includes(response.status)) {
          setState({ phase: 'not-found' });
          return;
        }
        if (!response.ok) throw new Error(`Unexpected status ${response.status}`);
        order = (await response.json()) as TrackedOrder;
      } catch {
        // The page says so in words, and keeps trying.
        if (leaving.signal.aborted) return;
        lost();
        again(RETRY_MS);
        return;
      }

      const source = new EventSource(
        `/api/orders/${encodeURIComponent(orderId)}/track?token=${encodeURIComponent(token)}`,
      );
      stream = source;
      again(SILENCE_MS);
      source.onmessage = ({ data }: MessageEvent<string>) => {
        const update = JSON.parse(data) as LiveUpdate;
        setState((now) =>
          receive(now.phase === 'following' ? now : null, order, update, new Date()),
        );
        if (isFinished(update.status)) {
          window.clearTimeout(timer);
          source.close();
        } else {
          again(SILENCE_MS);
        }
      };
      source.onerror = () => {
        lost();
        // The browser reconnects by itself after a break, but gives up after an error page.
        if (source.readyState === EventSource.CLOSED) again(RETRY_MS);
      };
    };

    setState({ phase: 'loading' });
    void open();
    return () => {
      leaving.abort();
      window.clearTimeout(timer);
      stream?.close();
    };
  }, [ticket]);

  return state;
}
