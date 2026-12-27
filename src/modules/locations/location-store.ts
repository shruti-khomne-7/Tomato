import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Location } from '../../shared/location.js';

/** A rider who has been silent for this long is offline. */
const ONLINE_MS = 60_000;
/** How long an offline rider's last position can still be read. */
const LAST_KNOWN_SECONDS = 24 * 3600;

/** Positions of online riders, indexed for "who is near here?". */
const POSITIONS = 'riders:positions';
/** The same riders, ordered by the time of their last ping. */
const LAST_SEEN = 'riders:last-seen';
/** One small record per rider, which outlives going offline. */
const lastKnownKey = (riderId: string) => `rider:${riderId}:last-known`;

/** Live tracking subscribes to this. Each message is a LocationPing as JSON. */
export const riderChannel = (riderId: string) => `rider:${riderId}:location`;

const pingSchema = z.object({
  rider_id: z.string(),
  lat: z.number(),
  lng: z.number(),
  at: z.number().describe('Server time in milliseconds'),
});
export type LocationPing = z.infer<typeof pingSchema>;

/** Far more riders than one city has. The search can return every rider in the radius. */
const EVERYONE = 100_000;

export interface RiderPresence {
  online: boolean;
  lastPing: LocationPing | null;
}

export interface NearbyRider {
  riderId: string;
  distanceKm: number;
}

/**
 * Takes silent riders out of the search index. Works in batches because Lua limits how many
 * arguments one call can have.
 * KEYS: positions, last-seen. ARGV[1]: riders last seen at or before this time are offline.
 */
const REMOVE_SILENT = `
  local removed = 0
  while true do
    local silent = redis.call('ZRANGE', KEYS[2], '-inf', ARGV[1], 'BYSCORE', 'LIMIT', 0, 1000)
    if #silent == 0 then break end
    redis.call('ZREM', KEYS[1], unpack(silent))
    redis.call('ZREM', KEYS[2], unpack(silent))
    removed = removed + #silent
  end
`;

/**
 * Removing and searching happen in one script, and nothing else runs in between. So the closest
 * N results are always N online riders. Filtering after the search could return none at all when
 * N silent riders happen to be closer.
 */
const FIND_NEAREST = `${REMOVE_SILENT}
  return redis.call('GEOSEARCH', KEYS[1], 'FROMLONLAT', ARGV[2], ARGV[3],
    'BYRADIUS', ARGV[4], 'km', 'ASC', 'COUNT', ARGV[5], 'WITHDIST')
`;

/** Rider positions, in Redis only. A ping never touches Postgres. */
export class LocationStore {
  constructor(
    private readonly redis: Redis,
    /** How far to look for riders, unless a search says otherwise. */
    readonly radiusKm: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** One round trip. MULTI makes the four writes appear together, or not at all. */
  async record(
    riderId: string,
    { lat, lng }: Location,
  ): Promise<{ ping: LocationPing; cameOnline: boolean }> {
    const ping: LocationPing = { rider_id: riderId, lat, lng, at: this.now() };
    const message = JSON.stringify(ping);

    const results = await this.redis
      .multi()
      .geoadd(POSITIONS, lng, lat, riderId)
      .zadd(LAST_SEEN, ping.at, riderId)
      .set(lastKnownKey(riderId), message, 'EX', LAST_KNOWN_SECONDS)
      .publish(riderChannel(riderId), message)
      .exec();

    const failure = results?.find(([error]) => error !== null)?.[0];
    if (!results || failure) throw failure ?? new Error('Redis did not save the ping');
    // ZADD answers 1 when the rider was not in the index, so was offline until now.
    return { ping, cameOnline: results[1]?.[1] === 1 };
  }

  async presence(riderId: string): Promise<RiderPresence> {
    return this.toPresence(await this.redis.get(lastKnownKey(riderId)));
  }

  /**
   * The same for several riders at once. Riders are simply missing from the answer when Redis is
   * down, because an order can still be described without a position.
   */
  async presenceOf(riderIds: string[]): Promise<Map<string, RiderPresence>> {
    if (riderIds.length === 0) return new Map();
    const saved = await this.redis.mget(riderIds.map(lastKnownKey)).catch(() => []);
    return new Map(
      saved.map((record, index) => [riderIds[index] ?? '', this.toPresence(record)] as const),
    );
  }

  private toPresence(saved: string | null): RiderPresence {
    if (saved === null) return { online: false, lastPing: null };
    const lastPing = pingSchema.parse(JSON.parse(saved));
    return { online: lastPing.at > this.offlineBefore(), lastPing };
  }

  /** Online riders within the radius, closest first. */
  async findNearest(
    { lat, lng }: Location,
    { limit = EVERYONE, radiusKm = this.radiusKm } = {},
  ): Promise<NearbyRider[]> {
    const found = (await this.redis.eval(
      FIND_NEAREST,
      2,
      POSITIONS,
      LAST_SEEN,
      this.offlineBefore(),
      lng,
      lat,
      radiusKm,
      limit,
    )) as [riderId: string, distanceKm: string][];
    return found.map(([riderId, distanceKm]) => ({ riderId, distanceKm: Number(distanceKm) }));
  }

  /** Run regularly, so the index stays small even when nobody searches. */
  async removeSilentRiders(): Promise<number> {
    const script = `${REMOVE_SILENT} return removed`;
    return (await this.redis.eval(
      script,
      2,
      POSITIONS,
      LAST_SEEN,
      this.offlineBefore(),
    )) as number;
  }

  /** Riders last seen at this moment or earlier are offline. */
  private offlineBefore(): number {
    return this.now() - ONLINE_MS;
  }
}
