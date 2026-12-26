import type { TrackedOrder } from '../../../src/modules/orders/orders.schema.js';
import { describeUpdate, kmToNextStop, type LiveUpdate } from './describeOrder.js';

export interface TimelineEntry {
  id: number;
  at: Date;
  text: string;
  etaMinutes: number | null;
  isMove: boolean;
}

export interface Following {
  phase: 'following';
  order: TrackedOrder;
  update: LiveUpdate;
  receivedAt: Date;
  /** How many messages the stream has sent. */
  received: number;
  approachKm: number;
  timeline: TimelineEntry[];
  isConnected: boolean;
}

/** The rider's many pings update one line of the timeline. Everything else adds a line. */
function addToTimeline(
  before: Following | null,
  order: TrackedOrder,
  update: LiveUpdate,
  at: Date,
  id: number,
): TimelineEntry[] {
  const timeline = before?.timeline ?? [];
  const text = describeUpdate(order, update);
  if (text === null) return timeline;
  const last = timeline.at(-1);
  const isMove = update.type === 'location';
  // A stream that opens again starts with the current state. Only a new status is news.
  if (update.type === 'snapshot' && before?.update.status === update.status) return timeline;

  const entry = { id, at, text, etaMinutes: update.eta_minutes, isMove };
  if (isMove && last?.isMove) return [...timeline.slice(0, -1), { ...entry, id: last.id }];
  return [...timeline, entry];
}

export function receive(
  before: Following | null,
  order: TrackedOrder,
  update: LiveUpdate,
  at: Date,
): Following {
  const received = (before?.received ?? 0) + 1;
  const isApproaching = update.status === 'READY';
  return {
    phase: 'following',
    order,
    update,
    receivedAt: at,
    received,
    approachKm: Math.max(
      before?.approachKm ?? 0,
      isApproaching ? (kmToNextStop(order, update) ?? 0) : 0,
    ),
    timeline: addToTimeline(before, order, update, at, received),
    isConnected: true,
  };
}
