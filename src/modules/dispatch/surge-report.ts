import type { Database } from '../../shared/db.js';
import type { LocationStore } from '../locations/location-store.js';
import type { SurgeReport } from './dispatch.schema.js';
import { ridersWithRoom, waitingOrders } from './offers.service.js';
import { countWithin, type Surges } from './surge.js';

/** What ops sees: where a surge is going on, and how it is doing right now. */
export async function reportSurges(
  db: Database,
  locations: LocationStore,
  surges: Surges | null,
): Promise<SurgeReport> {
  if (!surges) return { enabled: false, active: false, surges: [] };
  const active = await surges.active();
  if (active.length === 0) return { enabled: true, active: false, surges: [] };

  const orders = await waitingOrders(db);
  const details = active.map(async ({ place, startedAt, radiusKm }) => {
    const nearby = await locations.findNearest(place);
    const room = await ridersWithRoom(
      db,
      nearby.map((rider) => rider.riderId),
    );
    return {
      restaurant_location: place,
      started_at: new Date(startedAt).toISOString(),
      radius_km: radiusKm,
      waiting_orders: countWithin(locations.radiusKm, place, orders),
      free_places_nearby: [...room.values()].reduce((sum, places) => sum + places, 0),
    };
  });
  return { enabled: true, active: true, surges: await Promise.all(details) };
}
