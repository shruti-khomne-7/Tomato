import type { Redis } from 'ioredis';
import type { Logger } from '../../shared/logger.js';

type Listener = (message: string) => void;

/**
 * Shares one Redis subscriber connection between all viewers. A channel is subscribed to when its
 * first listener arrives and dropped when its last one leaves. After a lost connection, ioredis
 * subscribes to all of them again by itself.
 */
export class Channels {
  private readonly channels = new Map<string, { listeners: Set<Listener>; ready: Promise<void> }>();

  constructor(
    private readonly subscriber: Redis,
    private readonly log: Logger,
  ) {
    subscriber.on('message', (channel: string, message: string) => {
      for (const listener of this.channels.get(channel)?.listeners ?? []) listener(message);
    });
  }

  /** Resolves once messages are flowing. Returns the function that stops listening. */
  async listen(channel: string, listener: Listener): Promise<() => void> {
    let entry = this.channels.get(channel);
    if (!entry) {
      const ready = this.subscriber.subscribe(channel).then(() => undefined);
      entry = { listeners: new Set(), ready };
      this.channels.set(channel, entry);
    }
    const { listeners, ready } = entry;
    listeners.add(listener);

    const stop = (): void => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      this.channels.delete(channel);
      this.subscriber.unsubscribe(channel).catch((error: unknown) => {
        this.log.warn({ err: error, channel }, 'could not unsubscribe');
      });
    };
    try {
      await ready;
    } catch (error) {
      stop();
      throw error;
    }
    return stop;
  }

  get size(): number {
    return this.channels.size;
  }
}
