import type { Redis } from 'ioredis';
import type { Location } from '../../shared/location.js';
import { distanceKm } from '../tracking/eta.js';

/** A surge starts when this many orders wait without an offer. */
const MIN_WAITING = 5;
/** Riders farther away than this are never asked. */
const MAX_RADIUS_KM = 8;
/** The radius grows by this much at once, and again after every further WIDEN_EVERY_MS. */
const STEP_KM = 1;
const WIDEN_EVERY_MS = 10_000;

/** One entry per restaurant in a surge: its location, and the time the surge started. */
const SURGES = 'dispatch:surges';

/** True when many orders wait and the riders nearby cannot take them all. */
export function isSurge(waitingOrders: number, freePlaces: number): boolean {
  return waitingOrders >= MIN_WAITING && waitingOrders > freePlaces;
}

/** 5, then 6, 7 and at most 8 km. Farther riders are only asked when waiting did not help. */
export function surgeRadiusKm(normalKm: number, startedAt: number, now: number): number {
  const steps = 1 + Math.max(0, Math.floor((now - startedAt) / WIDEN_EVERY_MS));
  return Math.max(normalKm, Math.min(MAX_RADIUS_KM, normalKm + steps * STEP_KM));
}

/** How many of these orders wait near this restaurant. */
export const countWithin = (radiusKm: number, place: Location, orders: Location[]) =>
  orders.filter((order) => distanceKm(place, order) <= radiusKm).length;

export interface Surge {
  place: Location;
  startedAt: number;
  radiusKm: number;
}

/**
 * Where a surge is going on right now. It lives in Redis, so every server sees the same surges.
 * If Redis loses it, the next sweep finds the same queue and starts the surge again.
 */
export class Surges {
  constructor(
    private readonly redis: Redis,
    private readonly normalRadiusKm: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** True for the one caller who started it, false when it was already going on. */
  async start(place: Location): Promise<boolean> {
    return (await this.redis.hsetnx(SURGES, keyOf(place), this.now())) === 1;
  }

  /** True for the one caller who ended it. */
  async end(place: Location): Promise<boolean> {
    return (await this.redis.hdel(SURGES, keyOf(place))) === 1;
  }

  async isActive(place: Location): Promise<boolean> {
    return (await this.redis.hexists(SURGES, keyOf(place))) === 1;
  }

  async active(): Promise<Surge[]> {
    return Object.entries(await this.redis.hgetall(SURGES)).map(([key, time]) => {
      const [lat = NaN, lng = NaN] = key.split(',').map(Number);
      const startedAt = Number(time);
      const radiusKm = surgeRadiusKm(this.normalRadiusKm, startedAt, this.now());
      return { place: { lat, lng }, startedAt, radiusKm };
    });
  }

  /** The farthest any surge can reach. */
  get widestKm(): number {
    return Math.max(this.normalRadiusKm, MAX_RADIUS_KM);
  }
}

/** JavaScript writes a number so that reading it gives exactly the same number back. */
export const keyOf = ({ lat, lng }: Location) => `${lat},${lng}`;
