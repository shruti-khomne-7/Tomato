/** The people in every visit. The server only knows their IDs. */
export const RIDER_NAMES = ['Asha', 'Bilal', 'Chitra'] as const;
export const riderName = (index: number): string => RIDER_NAMES[index] ?? `Rider ${index + 1}`;
export const RESTAURANT_NAME = 'Sunny Side Tiffins';
/** How far north of the restaurant the sample customer lives. */
export const HOME_KM = 2.2;

const KM_PER_DEGREE = 111.195;
interface Place {
  lat: number;
  lng: number;
}
/** Everyone in a visit lives on one line through the restaurant. Negative is south of it. */
export const placeAt = (restaurant: Place, km: number): Place => ({
  lat: restaurant.lat + km / KM_PER_DEGREE,
  lng: restaurant.lng,
});
export const kmFrom = (restaurant: Place, place: Place): number =>
  (place.lat - restaurant.lat) * KM_PER_DEGREE;
