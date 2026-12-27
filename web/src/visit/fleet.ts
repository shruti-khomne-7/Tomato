import type { Cast } from '../../../src/modules/demo/visits.schema.js';
import type { Point } from '../../../src/modules/demo/town.js';
import { call, wait } from '../api.js';
import { follow, lengthOf, route } from '../town/streets.js';
import { placeOf } from './names.js';

/** Where a rider is in the town, and whether their app is on. */
export interface Spot extends Point {
  online: boolean;
  riding: boolean;
}

export const standingAt = ({ x, y }: Point): Spot => ({ x, y, online: true, riding: false });
/** 300 m west of the first restaurant, 1 km south of it, and near the third one. */
export const START_SPOTS: Spot[] = [{ x: -0.3, y: 0 }, { x: 0, y: -1 }, { x: 2.35, y: 0 }].map(standingAt);

const PING_MS = 5_000;
/** One step a second. That is about 30 times faster than a real rider. */
const STEP_MS = 1_000;
const STEP_KM = 0.17;

interface SpotStore {
  read: () => Spot[];
  write: (spots: Spot[]) => void;
}

/** The riders' phones: they send their position to the real API every 5 seconds. */
export class Fleet {
  private timer: number | undefined;
  /** The latest ride of each rider. A newer one replaces it. */
  private readonly rides = new Map<number, symbol>();

  constructor(
    private readonly cast: Cast,
    private readonly spots: SpotStore,
  ) {}

  start(): void {
    this.pingAll();
    this.timer = window.setInterval(() => {
      this.pingAll();
    }, PING_MS);
  }

  stop(): void {
    window.clearInterval(this.timer);
    this.rides.clear();
  }

  async place(index: number, changes: Partial<Spot>): Promise<void> {
    this.rides.delete(index);
    this.change(index, { riding: false, ...changes });
    await this.ping(index);
  }

  /** Rides there along the streets. False when something else was decided on the way. */
  async ride(index: number, to: Point): Promise<boolean> {
    const ride = Symbol('ride');
    this.rides.set(index, ride);
    this.change(index, { online: true, riding: true });
    for (;;) {
      const way = route(this.spots.read()[index] ?? to, to);
      const left = lengthOf(way);
      if (left < 0.001) break;
      const { x, y } = follow(way, Math.min(left, STEP_KM)).point;
      this.change(index, { x, y });
      await Promise.all([this.ping(index), wait(STEP_MS)]);
      if (this.rides.get(index) !== ride) return false;
    }
    this.rides.delete(index);
    this.change(index, { riding: false });
    return true;
  }

  private change(index: number, changes: Partial<Spot>): void {
    this.spots.write(
      this.spots.read().map((spot, at) => (at === index ? { ...spot, ...changes } : spot)),
    );
  }

  private pingAll(): void {
    this.cast.riders.forEach((_rider, index) => {
      if (!this.rides.has(index)) void this.ping(index);
    });
  }

  private async ping(index: number): Promise<void> {
    const rider = this.cast.riders[index];
    const spot = this.spots.read()[index];
    if (!rider || !spot?.online) return;
    await call('POST', `/api/riders/${rider.id}/location`, {
      token: rider.token,
      body: placeOf(this.cast, spot),
    });
  }
}
