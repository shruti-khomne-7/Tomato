import { describe, expect, it } from 'vitest';
import { type Point, RESTAURANTS_AT, toLocation, toPoint } from '../src/modules/demo/town.js';
import { distanceKm } from '../src/modules/tracking/eta.js';
import { HOME, STREET_KM, townPlan } from '../web/src/town/plan.js';
import { COLUMNS, follow, lengthOf, onStreet, roadKm, route, ROWS } from '../web/src/town/streets.js';

/** The same places on every run, all over the town and also off the streets. */
const PLACES: Point[] = Array.from({ length: 60 }, (_, index) => ({
  x: ((index * 7.31) % 19) - 9.5,
  y: ((index * 4.77) % 19) - 9.5,
}));
const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
/** Every 20 metres of a path. */
const steps = (path: Point[]) =>
  Array.from({ length: Math.ceil(lengthOf(path) / 0.02) + 1 }, (_, index) => follow(path, index * 0.02).point);

describe('the streets of the sample town', () => {
  it('lead from anywhere to anywhere without touching a house or leaving the street', () => {
    const { buildings } = townPlan();
    for (const [index, from] of PLACES.entries()) {
      for (const to of [HOME, ...RESTAURANTS_AT, PLACES[(index + 17) % PLACES.length] ?? HOME]) {
        const path = route(from, to);
        expect(near(path.at(-1) ?? from, onStreet(to).point)).toBe(true);
        for (const { x, y } of steps(path)) {
          const isOnStreet =
            COLUMNS.some((line) => Math.abs(line - x) < 1e-6) || ROWS.some((line) => Math.abs(line - y) < 1e-6);
          expect(isOnStreet).toBe(true);
          const house = buildings.find(
            (one) =>
              x > one.x0 - STREET_KM / 2 && x < one.x1 + STREET_KM / 2 && y > one.y0 - STREET_KM / 2 && y < one.y1 + STREET_KM / 2,
          );
          expect(house).toBeUndefined();
        }
      }
    }
  });

  it('cross the river only on a bridge', () => {
    for (const from of PLACES) {
      const path = steps(route(from, HOME)).filter(({ y }) => y > 1.05 && y < 1.45);
      for (const { x } of path) expect([-8.3, -6, -4.2, -2.3, 0.6, 2.35, 4.3, 7.1, 9.6]).toContain(x);
    }
  });

  it('give the same way again from every point along it, so a drawn route never jumps', () => {
    for (const from of PLACES.slice(0, 25)) {
      const path = route(from, HOME);
      const whole = lengthOf(path);
      for (const share of [0.13, 0.4, 0.77]) {
        const { point, rest } = follow(path, whole * share);
        const again = route(point, HOME);
        expect(lengthOf(again)).toBeCloseTo(whole * (1 - share), 6);
        expect(again).toHaveLength(rest.length);
        again.forEach((corner, index) => {
          expect(near(corner, rest[index] ?? { x: NaN, y: NaN })).toBe(true);
        });
      }
    }
  });

  it('are never shorter than the straight line, and the same length both ways', () => {
    for (const place of PLACES) {
      const start = onStreet(place).point;
      expect(roadKm(start, HOME)).toBeGreaterThanOrEqual(Math.hypot(start.x - HOME.x, start.y - HOME.y) - 1e-6);
      expect(roadKm(start, HOME)).toBeCloseTo(roadKm(HOME, start), 6);
    }
  });
});

describe('the sample town on the globe', () => {
  it('has the same distances for the server as on the picture', () => {
    for (const origin of [{ lat: -30, lng: 66 }, { lat: -5.5, lng: 95.5 }, { lat: 18.52, lng: 73.86 }]) {
      for (const place of PLACES) {
        const there = toLocation(origin, place);
        const back = toPoint(origin, there);
        expect(near(back, place)).toBe(true);
        const km = Math.hypot(place.x, place.y);
        expect(Math.abs(distanceKm(origin, there) - km)).toBeLessThan(0.005 * km + 0.001);
      }
    }
  });

  it('looks the same for everybody, with no two houses in the same place', () => {
    const { buildings } = townPlan();
    expect(buildings.length).toBeGreaterThan(500);
    const landmarks = buildings.filter(({ landmark }) => landmark);
    expect(landmarks).toHaveLength(4);
    for (const one of landmarks) {
      const others = buildings.filter((other) => other !== one);
      expect(others.some((b) => one.x0 < b.x1 && b.x0 < one.x1 && one.y0 < b.y1 && b.y0 < one.y1)).toBe(false);
    }
  });
});
