import type { Location } from '../../shared/location.js';

/** A place in the sample town, in km east (x) and north (y) of its first restaurant. */
export interface Point {
  x: number;
  y: number;
}

/** Where the restaurants of every visit stand, each at a street corner. The web app draws them. */
export const RESTAURANTS_AT: readonly Point[] = [
  { x: 0, y: 0 },
  { x: -1.7, y: 0.5 },
  { x: 1.75, y: -0.6 },
];

const KM_PER_DEGREE = 111.195;
const eastPerDegree = (lat: number) => KM_PER_DEGREE * Math.cos((lat * Math.PI) / 180);

/** Every visit has the same town somewhere else on the globe. `origin` is its first restaurant. */
export const toLocation = (origin: Location, { x, y }: Point): Location => ({
  lat: origin.lat + y / KM_PER_DEGREE,
  lng: origin.lng + x / eastPerDegree(origin.lat),
});

export const toPoint = (origin: Location, { lat, lng }: Location): Point => ({
  x: (lng - origin.lng) * eastPerDegree(origin.lat),
  y: (lat - origin.lat) * KM_PER_DEGREE,
});
