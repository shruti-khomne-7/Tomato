import type { Location } from '../../shared/location.js';
import { distanceKm } from '../tracking/eta.js';

/** The two customers live near each other. */
const MAX_BETWEEN_DROPOFFS_KM = 1.5;
/** Extra distance compared with serving only the farther customer. */
const MAX_DETOUR_KM = 1;

/** A rider with room for the order. Candidates are sorted: whose turn it is, then nearest. */
export interface Candidate {
  id: string;
  /** How often this rider has been offered this order before. */
  timesAsked: number;
  /** Accepted and pending orders. */
  load: number;
  /**
   * Where the rider's orders go, when all of them still have to be collected from this same
   * restaurant. Null when the rider has other work, so is not simply waiting there.
   */
  collectingFor: Location[] | null;
}

/** True when one rider can bring both orders without a real detour for either customer. */
export function goTogether(restaurant: Location, first: Location, second: Location): boolean {
  const between = distanceKm(first, second);
  if (between > MAX_BETWEEN_DROPOFFS_KM) return false;
  const toFirst = distanceKm(restaurant, first);
  const toSecond = distanceKm(restaurant, second);
  const shortestTrip = Math.min(toFirst, toSecond) + between;
  return shortestTrip - Math.max(toFirst, toSecond) <= MAX_DETOUR_KM;
}

/**
 * Picks who to ask. Normally the first candidate. A rider who is collecting here anyway may go
 * before riders who are busy elsewhere, but never before an idle rider who is nearer, and nobody
 * is asked twice before everyone has been asked once.
 */
export function chooseRider(
  candidates: Candidate[],
  restaurant: Location,
  dropoff: Location,
): { id: string; batched: boolean } | null {
  const [first] = candidates;
  if (!first) return null;

  for (const { id, timesAsked, load, collectingFor } of candidates) {
    if (load === 0 || timesAsked !== first.timesAsked) break;
    const onlyCollectsHere = collectingFor?.length === load;
    if (onlyCollectsHere && collectingFor.every((other) => goTogether(restaurant, other, dropoff))) {
      return { id, batched: true };
    }
  }
  return { id: first.id, batched: false };
}
