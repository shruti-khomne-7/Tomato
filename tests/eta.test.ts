import { describe, expect, it } from 'vitest';
import {
  distanceKm,
  type EtaInput,
  estimateSeconds,
  type Stop,
} from '../src/modules/tracking/eta.js';

const RESTAURANT = { lat: 18.52, lng: 73.85 };
const northBy = (km: number) => ({ lat: RESTAURANT.lat + km / 111.195, lng: RESTAURANT.lng });
const now = new Date('2026-12-26T09:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000);

/** 1 km of straight line is 1.3 km of road, which takes 3.9 minutes at 20 km/h. */
const RIDE = 3.9;
const CUSTOMER = northBy(2);
const base: EtaInput = {
  orderId: 'mine',
  status: 'PLACED',
  restaurant: RESTAURANT,
  dropoff: CUSTOMER,
  acceptedAt: null,
  rider: null,
};
const minutes = (changes: Partial<EtaInput>) =>
  (estimateSeconds({ ...base, ...changes }, now) ?? NaN) / 60;
const mine: Stop = { orderId: 'mine', pickup: null, dropoff: CUSTOMER };

describe('ETA', () => {
  it('measures distance on the globe', () => {
    // Pune to Mumbai is about 120 km in a straight line.
    expect(distanceKm({ lat: 18.5204, lng: 73.8567 }, { lat: 19.076, lng: 72.8777 })).toBeCloseTo(120, -1);
    expect(distanceKm(RESTAURANT, RESTAURANT)).toBe(0);
  });

  it('gets shorter as the order moves from stage to stage', () => {
    const picked: Partial<EtaInput> = {
      status: 'PICKED_UP',
      rider: { position: RESTAURANT, stops: [mine] },
    };
    const stages = [
      minutes({ status: 'PLACED' }),
      minutes({ status: 'ACCEPTED', acceptedAt: now }),
      minutes({ status: 'READY' }),
      minutes(picked),
    ];
    expect(stages[0]).toBeCloseTo(3 + 15 + 5 + 2 + 2 * RIDE, 1);
    expect(stages[3]).toBeCloseTo(2 * RIDE, 1);
    expect(stages).toEqual([...stages].sort((a, b) => b - a));
  });

  it('counts down the preparation time, and never below zero when the kitchen is late', () => {
    const after = (elapsed: number) => minutes({ status: 'ACCEPTED', acceptedAt: ago(elapsed) });
    expect(after(0) - after(5)).toBeCloseTo(5, 1);
    expect(after(15)).toBeCloseTo(after(90), 5);
    expect(after(90)).toBeGreaterThan(0);
  });

  it('falls all the way to zero as the rider approaches', () => {
    const at = (km: number) =>
      minutes({ status: 'PICKED_UP', rider: { position: northBy(km), stops: [mine] } });
    const trip = [0, 0.5, 1, 1.5, 1.9, 2].map(at);
    for (let step = 1; step < trip.length; step += 1) {
      expect(trip[step]).toBeLessThan(trip[step - 1] ?? 0);
    }
    expect(trip.at(-1)).toBe(0);
  });

  it('before pickup, goes through the restaurant', () => {
    const stops = [{ ...mine, pickup: RESTAURANT }];
    const estimate = minutes({ status: 'READY', rider: { position: northBy(-1), stops } });
    expect(estimate).toBeCloseTo(RIDE + 2 + 2 * RIDE, 1);
  });

  it('adds the detour of a second order only when it is on the way', () => {
    const other = (km: number): Stop => ({ orderId: 'other', pickup: null, dropoff: northBy(km) });
    const withOther = (km: number) =>
      minutes({
        status: 'PICKED_UP',
        rider: { position: RESTAURANT, stops: [mine, other(km)] },
      });
    expect(withOther(1)).toBeCloseTo(2 * RIDE + 2, 1); // delivered first, then on to this one
    expect(withOther(4)).toBeCloseTo(2 * RIDE, 1); // comes after this one
  });

  it('collects both orders before delivering either', () => {
    const stops: Stop[] = [
      { ...mine, pickup: RESTAURANT },
      { orderId: 'other', pickup: RESTAURANT, dropoff: northBy(5) },
    ];
    const estimate = minutes({ status: 'READY', rider: { position: RESTAURANT, stops } });
    expect(estimate).toBeCloseTo(2 + 2 + 2 * RIDE, 1);
  });

  it('still answers for a rider without a known position', () => {
    const estimate = minutes({ status: 'PICKED_UP', rider: { position: null, stops: [mine] } });
    expect(estimate).toBeCloseTo(2 * RIDE, 1);
  });

  it.each(['DELIVERED', 'CANCELLED'] as const)('is null once the order is %s', (status) => {
    expect(estimateSeconds({ ...base, status }, now)).toBeNull();
  });
});
