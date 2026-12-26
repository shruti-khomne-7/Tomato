import type { ServerResponse } from 'node:http';
import type { Redis } from 'ioredis';
import type { Database } from '../../shared/db.js';
import type { Logger } from '../../shared/logger.js';
import { type LocationPing, type LocationStore, riderChannel } from '../locations/location-store.js';
import { Channels } from './channels.js';
import { describeLive, loadFacts, type OrderFacts } from './order-facts.js';

const HEARTBEAT_MS = 15_000;
/** A viewer this far behind is not reading. Dropping it protects everyone else's memory. */
const MAX_UNREAD_BYTES = 64 * 1024;
/** With Redis down, start anyway: the heartbeat still brings fresh state from Postgres. */
const SUBSCRIBE_WAIT_MS = 2_000;

export type OrderChange = 'status' | 'rider_assigned';
type UpdateType = 'snapshot' | OrderChange | 'location' | 'heartbeat';

const orderChannel = (orderId: string) => `order:${orderId}:changed`;

/** What the rest of the app tells viewers of an order. Never throws and never waits. */
export interface TrackingSignals {
  orderChanged: (orderId: string, change: OrderChange) => void;
}

export interface TrackingDependencies {
  db: Database;
  redis: Redis;
  subscriber: Redis;
  locations: LocationStore;
  log: Logger;
  heartbeatMs?: number;
}

export class Tracking implements TrackingSignals {
  readonly channels: Channels;
  private readonly streams = new Set<OrderStream>();

  constructor(private readonly deps: TrackingDependencies) {
    this.channels = new Channels(deps.subscriber, deps.log);
  }

  /** Call after the change is committed, so viewers read the new state. */
  orderChanged(orderId: string, change: OrderChange): void {
    this.deps.redis.publish(orderChannel(orderId), change).catch((error: unknown) => {
      this.deps.log.warn({ err: error, orderId }, 'viewers will see this at the next heartbeat');
    });
  }

  open(orderId: string, response: ServerResponse): void {
    const stream = new OrderStream(orderId, response, this.channels, this.deps, () => {
      this.streams.delete(stream);
    });
    this.streams.add(stream);
    stream.start();
  }

  get viewers(): number {
    return this.streams.size;
  }

  /** Ends every stream, so the server can stop without waiting for viewers to leave. */
  closeAll(): void {
    for (const stream of [...this.streams]) stream.end();
  }
}

class OrderStream {
  private facts: OrderFacts | null = null;
  private stopOrder: (() => void) | null = null;
  private stopRider: (() => void) | null = null;
  private listeningToRider: string | null = null;
  private heartbeat: NodeJS.Timeout | undefined;
  private closed = false;
  private eventId = 0;
  /** Work is done one piece at a time, so updates go out in the order they happened. */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly orderId: string,
    private readonly response: ServerResponse,
    private readonly channels: Channels,
    private readonly deps: TrackingDependencies,
    private readonly onClose: () => void,
  ) {}

  start(): void {
    this.response.on('close', () => {
      this.cleanUp();
    });
    // How long a browser waits before it reconnects after a break.
    this.response.write('retry: 3000\n\n');

    // Listen first, then read. A change in between is waiting in the queue behind the snapshot.
    this.run(async () => {
      const listening = this.channels
        .listen(orderChannel(this.orderId), (change) => {
          this.run(() => this.refresh(change === 'rider_assigned' ? 'rider_assigned' : 'status'));
        })
        .then((stop) => {
          if (this.closed) stop();
          else this.stopOrder = stop;
        });
      await this.atMost(listening);
      await this.refresh('snapshot');
    });
    this.heartbeat = setInterval(() => {
      this.run(() => this.refresh('heartbeat'));
    }, this.deps.heartbeatMs ?? HEARTBEAT_MS);
  }

  end(): void {
    if (this.closed) return;
    this.response.end();
    this.cleanUp();
  }

  /** Reads the truth from Postgres and sends it. */
  private async refresh(type: UpdateType): Promise<void> {
    let facts = await this.load();
    if (facts.riderId !== this.listeningToRider) {
      await this.followRider(facts.riderId);
      // Again, because a ping may have arrived before we were listening.
      if (facts.riderId !== null) facts = await this.load();
    }
    this.facts = facts;
    this.send(type);
    if (facts.status === 'DELIVERED' || facts.status === 'CANCELLED') this.end();
  }

  private async load(): Promise<OrderFacts> {
    const [facts] = await loadFacts(this.deps.db, this.deps.locations, [this.orderId]);
    if (!facts) throw new Error('The tracked order disappeared');
    return facts;
  }

  private async followRider(riderId: string | null): Promise<void> {
    this.stopRider?.();
    this.stopRider = null;
    this.listeningToRider = riderId;
    if (riderId === null) return;

    const listening = this.channels
      .listen(riderChannel(riderId), (message) => {
        this.run(() => {
          this.moveRider(JSON.parse(message) as LocationPing);
          return Promise.resolve();
        });
      })
      .then((stop) => {
        if (this.closed || this.listeningToRider !== riderId) stop();
        else this.stopRider = stop;
      });
    await this.atMost(listening);
  }

  /** A ping only changes the position, so the rest is reused and Postgres is left alone. */
  private moveRider(ping: LocationPing): void {
    if (this.facts?.riderId !== ping.rider_id) return;
    if (ping.at < (this.facts.presence.lastPing?.at ?? 0)) return;
    this.facts = { ...this.facts, presence: { online: true, lastPing: ping } };
    this.send('location');
  }

  private send(type: UpdateType): void {
    if (this.closed || !this.facts) return;
    const update = {
      type,
      order_id: this.orderId,
      status: this.facts.status,
      rider_id: this.facts.riderId,
      ...describeLive(this.facts),
    };
    this.eventId += 1;
    this.response.write(`id: ${this.eventId}\ndata: ${JSON.stringify(update)}\n\n`);
    if (this.response.writableLength > MAX_UNREAD_BYTES) {
      this.deps.log.info({ orderId: this.orderId }, 'dropped a viewer that stopped reading');
      this.response.destroy();
    }
  }

  private run(work: () => Promise<void>): void {
    this.queue = this.queue
      .then(() => (this.closed ? undefined : work()))
      .catch((error: unknown) => {
        // The stream stays open: the next heartbeat tries again.
        this.deps.log.warn({ err: error, orderId: this.orderId }, 'could not update a viewer');
      });
  }

  private async atMost(listening: Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SUBSCRIBE_WAIT_MS);
    });
    await Promise.race([listening, limit]).finally(() => {
      clearTimeout(timer);
    });
  }

  private cleanUp(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    this.stopOrder?.();
    this.stopRider?.();
    this.onClose();
  }
}
