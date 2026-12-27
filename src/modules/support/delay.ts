import { STAGE_MINUTES } from '../orders/timing.js';
import { normalDeliveryMinutes } from '../tracking/eta.js';
import { describeLive, type OrderFacts } from '../tracking/order-facts.js';

export const DELAY_REASONS = [
  'PAYMENT_PENDING',
  'RESTAURANT_SLOW_TO_ACCEPT',
  'KITCHEN_SLOW',
  'NO_RIDER_FOUND',
  'RIDER_OFFLINE',
  'RIDER_SLOW',
  'NOT_LATE',
] as const;
export type DelayReason = (typeof DELAY_REASONS)[number];

export interface Delay {
  reason: DelayReason;
  /** How long after the promised time it arrived, or is expected to. 0 when not late. */
  lateMinutes: number;
}

const minutesBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 60_000;

/**
 * Plain rules, no guessing. An order is late when it arrived, or is expected to arrive, after its
 * promised time. The reason is the stage that went furthest over its normal time.
 */
export function classifyDelay(facts: OrderFacts, now = new Date()): Delay {
  const { eta_seconds } = describeLive(facts, now);
  const arrival =
    facts.deliveredAt ??
    (eta_seconds === null ? null : new Date(now.getTime() + eta_seconds * 1000));
  if (!arrival) return { reason: 'NOT_LATE', lateMinutes: 0 };
  const lateMinutes = Math.ceil(minutesBetween(facts.promisedAt, arrival));
  if (lateMinutes <= 0) return { reason: 'NOT_LATE', lateMinutes: 0 };

  // Each stage runs from the end of the one before it until its own end, or until now. Only the
  // delivery runs until the expected arrival, so a rider who is far away counts at once.
  const end = facts.deliveredAt ?? now;
  const { createdAt, paidAt, acceptedAt, readyAt, assignedAt } = facts;
  const stages: { reason: DelayReason; from: Date | null; to: Date | null; normal: number }[] = [
    { reason: 'PAYMENT_PENDING', from: createdAt, to: paidAt, normal: STAGE_MINUTES.payment },
    {
      reason: 'RESTAURANT_SLOW_TO_ACCEPT',
      from: paidAt,
      to: acceptedAt,
      normal: STAGE_MINUTES.acceptance,
    },
    { reason: 'KITCHEN_SLOW', from: acceptedAt, to: readyAt, normal: STAGE_MINUTES.kitchen },
    { reason: 'NO_RIDER_FOUND', from: readyAt, to: assignedAt, normal: STAGE_MINUTES.findingRider },
    {
      reason: facts.riderId !== null && !facts.presence.online ? 'RIDER_OFFLINE' : 'RIDER_SLOW',
      from: assignedAt,
      to: arrival,
      normal: normalDeliveryMinutes(facts.restaurant, facts.dropoff),
    },
  ];
  const worst = stages
    .filter((stage): stage is typeof stage & { from: Date } => stage.from !== null)
    .map((stage) => ({
      reason: stage.reason,
      over: minutesBetween(stage.from, stage.to ?? end) - stage.normal,
    }))
    // At a tie the later stage wins, because that is where the order is now.
    .reduce((most, stage) => (stage.over >= most.over ? stage : most));
  return { reason: worst.reason, lateMinutes };
}
