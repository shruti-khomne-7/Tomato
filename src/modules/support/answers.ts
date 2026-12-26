import type { OrderStatus } from '../orders/orders.schema.js';
import type { DelayReason } from './delay.js';
import type { SupportFacts } from './support-facts.js';

/** The words for a status. The LLM is told to use them, and its answer must contain them. */
export function statusText({ status, hasRider }: SupportFacts): string {
  const texts: Record<OrderStatus, string> = {
    PLACED: 'placed and waiting for the restaurant',
    ACCEPTED: 'being prepared',
    READY: hasRider ? 'ready and about to be picked up' : 'ready and waiting for a rider',
    PICKED_UP: 'on the way',
    DELIVERED: 'delivered',
    CANCELLED: 'cancelled',
  };
  return texts[status];
}

const REASON_TEXT: Record<DelayReason, string> = {
  PAYMENT_PENDING: 'the payment has not arrived in time',
  RESTAURANT_SLOW_TO_ACCEPT: 'the restaurant took longer than usual to accept it',
  KITCHEN_SLOW: 'the kitchen needed longer than usual',
  NO_RIDER_FOUND: 'it took longer than usual to find a rider',
  RIDER_OFFLINE: 'we have lost contact with the rider',
  RIDER_SLOW: 'the ride is taking longer than usual',
  NOT_LATE: 'it is not late',
};
export const reasonText = (reason: DelayReason) => REASON_TEXT[reason];

const minutes = (count: number) => `${count} ${count === 1 ? 'minute' : 'minutes'}`;

export const NO_ORDERS = 'You have no orders yet.';

/** A correct answer without an LLM. */
export function templateAnswer(facts: SupportFacts): string {
  const parts = [
    facts.status === 'DELIVERED' || facts.status === 'CANCELLED'
      ? `Your order was ${statusText(facts)}.`
      : `Your order is ${statusText(facts)}.`,
  ];
  if (facts.etaMinutes !== null) {
    parts.push(
      facts.etaMinutes === 0
        ? 'It should arrive any moment.'
        : `It should arrive in about ${minutes(facts.etaMinutes)}.`,
    );
  }
  if (facts.delayReason !== 'NOT_LATE') {
    const late = `${minutes(facts.lateMinutes)} later than promised`;
    parts.push(
      facts.status === 'DELIVERED'
        ? `It arrived ${late}, because ${reasonText(facts.delayReason)}.`
        : `That is ${late}, because ${reasonText(facts.delayReason)}.`,
    );
  } else if (facts.status !== 'CANCELLED') {
    parts.push('It is not late.');
  }
  return parts.join(' ');
}

/** The answer must contain one of these for its status to count as stated. */
const STATES: Record<OrderStatus, RegExp> = {
  PLACED: /\bplaced\b|\bwaiting for the restaurant\b/i,
  ACCEPTED: /\bprepar(?:ed|ing)\b|\bcooking\b/i,
  READY: /\bready\b/i,
  PICKED_UP: /\bon (?:the|its|their) way\b|\bpicked up\b/i,
  DELIVERED: /\bdelivered\b/i,
  CANCELLED: /\bcancell?ed\b/i,
};

/** Ways of claiming that something has happened, or is happening now. */
const CLAIMS: Record<OrderStatus, RegExp> = {
  PLACED: /\bwaiting for the restaurant\b|\bnot (?:yet )?(?:been )?accepted\b/i,
  ACCEPTED: /\bbeing (?:prepared|cooked|made)\b|\b(?:is|are) (?:preparing|cooking)\b/i,
  READY: /\b(?:is|now) ready\b|\bwaiting for a rider\b|\bready and\b/i,
  PICKED_UP: /\bon (?:the|its|their) way\b|\bout for delivery\b|\bpicked up\b|\ben route\b/i,
  DELIVERED: /\bdelivered\b|\b(?:has|have) arrived\b|\bcompleted\b/i,
  CANCELLED: /\bcancell?(?:ed|ation)\b/i,
};
/** Turns a claim into a plan or a denial: "not yet delivered", "once it is picked up". */
const NOT_A_CLAIM =
  /(?:n't|\b(?:not|never|yet to|will|should|may|might|until|once|when|after|before|if|about to|to be|can|cannot))\b(?:(?!\b(?:was|were|has|have|already)\b)[^.!?,;]){0,25}$/i;

const REASON_WORDS: Partial<Record<DelayReason, RegExp>> = {
  PAYMENT_PENDING: /\bpayment\b|\bunpaid\b|\bnot (?:been )?paid\b/i,
  RESTAURANT_SLOW_TO_ACCEPT: /\bto accept\b|\bnot accepted\b/i,
  KITCHEN_SLOW: /\bkitchen\b/i,
  NO_RIDER_FOUND: /\b(?:find|finding|found|no|available|free)\b[^.!?]{0,20}\brider/i,
  RIDER_OFFLINE: /\blost contact\b|\boffline\b/i,
  RIDER_SLOW: /\bride is\b|\brider\b[^.!?]{0,20}\b(?:slow|longer)\b/i,
};
/** Causes and promises we have no facts about, whoever asks for them. */
const INVENTED =
  /\b(?:traffic|weather|rain|storm|accident|breakdown|strike|festival|technical|refund|compensat\w*|discount|voucher|coupon|credit|free (?:meal|order|delivery|food)|https?:|www\.)/i;

const LATE = /\b(?:is|are|was|be|running) (?:\w+ )?(?:late|delayed)\b|\blater than\b|\bdelay\b/i;
const NOT_LATE = /\bnot (?:\w+ )?(?:late|delayed)\b|\bon time\b|\bon schedule\b/i;

function claims(answer: string, pattern: RegExp): boolean {
  const everywhere = new RegExp(pattern.source, 'gi');
  return [...answer.matchAll(everywhere)].some(
    (match) => !NOT_A_CLAIM.test(answer.slice(0, match.index)),
  );
}

/**
 * Compares an LLM answer with the facts. Returns what is wrong, or null when it can be sent.
 * It is strict on purpose: refusing a good answer costs nothing, because the template is correct.
 */
export function problemWith(answer: string, facts: SupportFacts): string | null {
  if (answer.length === 0 || answer.length > 600) return 'empty or too long';
  // These checks read English, so nothing else can be trusted.
  if (/[^\p{Script=Latin}\p{Script=Common}]/u.test(answer)) return 'not in English';
  if (!STATES[facts.status].test(answer)) return 'does not state the real status';

  const statuses = Object.keys(CLAIMS) as OrderStatus[];
  for (const status of statuses) {
    if (status !== facts.status && claims(answer, CLAIMS[status])) return `claims ${status}`;
  }
  if (INVENTED.test(answer)) return 'mentions something we have no facts about';

  const known = [facts.etaMinutes, facts.lateMinutes === 0 ? null : facts.lateMinutes];
  const withoutId = answer.replaceAll(facts.orderId, '');
  for (const [number] of withoutId.matchAll(/\d+(?:[.:]\d+)?/g)) {
    if (!known.includes(Number(number))) return `mentions the number ${number}`;
  }

  const late = facts.delayReason !== 'NOT_LATE';
  if (late && NOT_LATE.test(answer)) return 'says a late order is on time';
  if (!late && LATE.test(answer) && !NOT_LATE.test(answer)) return 'says it is late';
  for (const [reason, words] of Object.entries(REASON_WORDS)) {
    if (late && reason !== facts.delayReason && words.test(answer)) return `blames ${reason}`;
  }
  return null;
}
