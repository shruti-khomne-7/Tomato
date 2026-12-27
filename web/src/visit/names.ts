import type { Cast } from '../../../src/modules/demo/visits.schema.js';
import { type Point, RESTAURANTS_AT, toLocation, toPoint } from '../../../src/modules/demo/town.js';
import type { Location } from '../../../src/shared/location.js';

/** The people and kitchens in every visit. The server only knows their IDs. */
export const RIDER_NAMES = ['Asha', 'Bilal', 'Chitra'] as const;
export const riderName = (index: number): string => RIDER_NAMES[index] ?? `Rider ${index + 1}`;

export interface Kitchen {
  name: string;
  area: string;
  cooks: string;
  /** A design token. */
  colour: string;
  at: Point;
}
const [MARKET, MILL, FERRY] = RESTAURANTS_AT;
if (!MARKET || !MILL || !FERRY) throw new Error('The town needs three restaurants');

export const KITCHENS = [
  { name: 'Sunny Side Tiffins', area: 'Market Cross', cooks: 'South Indian breakfast, all day', colour: 'shop-1', at: MARKET },
  { name: 'Clove & Coal', area: 'Mill Quarter', cooks: 'Slow curries and a hot charcoal grill', colour: 'shop-2', at: MILL },
  { name: 'Low Tide Kitchen', area: 'Ferry Lane', cooks: 'Coastal curries with coconut and lime', colour: 'shop-3', at: FERRY },
] as const satisfies Kitchen[];
/** For the style of anything in the colours of a restaurant. */
export const inColours = (colour: string) => ({
  '--own': `var(--${colour})`,
  '--front': `var(--${colour}-front)`,
  '--on': `var(--${colour}-on)`,
});
export const kitchenAt = (index: number): Kitchen => KITCHENS[index] ?? KITCHENS[0];

/** Which of the visit's restaurants an ID belongs to. */
export const kitchenIndex = (cast: Cast, restaurantId: string): number =>
  Math.max(0, cast.restaurants.findIndex(({ id }) => id === restaurantId));

/** Points in the town, seen from the first restaurant, are places on the globe for the server. */
export const placeOf = (cast: Cast, point: Point): Location => toLocation(cast.restaurant_location, point);
export const pointOf = (cast: Cast, place: Location): Point => toPoint(cast.restaurant_location, place);

/** Straight through the air, the way the server compares riders. */
export const straightKm = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export const isSamePlace = (a: Point, b: Point) => straightKm(a, b) < 0.03;
/** This many km down the street from a restaurant, or up. */
export const southOf = ({ x, y }: Point, km: number): Point => ({ x, y: y - km });
export const northOf = ({ x, y }: Point, km: number): Point => ({ x, y: y + km });
