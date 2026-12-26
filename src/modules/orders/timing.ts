/**
 * How long each stage of an order normally takes, in minutes. The ETA adds up what is left of
 * these, and the delay rules (Step 7) compare them with what really happened. Together they fill
 * the 40 minutes a customer is promised.
 */
export const STAGE_MINUTES = {
  payment: 3,
  acceptance: 3,
  kitchen: 15,
  /** From READY until a rider has accepted. */
  findingRider: 4,
  /** From accepting until the food is handed over. */
  delivery: 15,
} as const;

/** What a customer is promised at least. Far deliveries get longer. */
export const MINIMUM_PROMISE_MINUTES = 40;
/** Room between the first estimate and the promise. */
export const PROMISE_MARGIN_MINUTES = 10;
