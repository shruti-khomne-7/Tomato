import type { Cast } from '../../../src/modules/demo/visits.schema.js';
import { call, wait } from '../api.js';
import { placeAt } from './names.js';

/** Where a rider is, in km north of the restaurant, and whether their app is on. */
export interface Spot {
  km: number;
  online: boolean;
  riding: boolean;
}

export const START_SPOTS: Spot[] = [-0.3, -1, -2.5].map((km) => ({
  km,
  online: true,
  riding: false,
}));

const PING_MS = 5_000;
/** One step a second. That is about 25 times faster than a real rider. */
const STEP_MS = 1_000;
const STEP_KM = 0.15;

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

  /** Rides there step by step. False when something else was decided on the way. */
  async ride(index: number, toKm: number): Promise<boolean> {
    const ride = Symbol('ride');
    this.rides.set(index, ride);
    this.change(index, { online: true, riding: true });
    for (;;) {
      const { km } = this.spots.read()[index] ?? { km: toKm };
      const left = toKm - km;
      if (Math.abs(left) < 0.001) break;
      const next = Math.abs(left) <= STEP_KM ? toKm : km + Math.sign(left) * STEP_KM;
      this.change(index, { km: next });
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
      body: placeAt(this.cast.restaurant_location, spot.km),
    });
  }
}
