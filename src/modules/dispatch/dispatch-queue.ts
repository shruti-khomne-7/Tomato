import { type ConnectionOptions, Queue } from 'bullmq';
import type { Logger } from '../../shared/logger.js';

export const DISPATCH_QUEUE = 'dispatch';

/** What the rest of the app tells dispatch. These never throw and never make a request wait. */
export interface DispatchSignals {
  orderReady: (orderId: string) => void;
  /** A slot opened up or a rider came online, so a waiting order may now fit. */
  riderAvailable: () => void;
}

/**
 * Jobs are only a nudge to look at Postgres sooner. If one cannot be queued, the regular sweep
 * finds the same work a few seconds later, so a failure here is logged and nothing more.
 */
export class DispatchQueue implements DispatchSignals {
  private readonly queue: Queue;

  constructor(
    connection: ConnectionOptions,
    private readonly log: Logger,
  ) {
    this.queue = new Queue(DISPATCH_QUEUE, {
      connection,
      defaultJobOptions: { removeOnComplete: true, removeOnFail: 50 },
    });
    this.queue.on('error', (error) => {
      log.error({ err: error }, 'dispatch queue error');
    });
  }

  orderReady(orderId: string): void {
    this.add(this.queue.add('dispatch', { orderId }));
  }

  /** Looks at the order again just after its offer has run out. */
  offerExpiresIn(orderId: string, delayMs: number): void {
    this.add(this.queue.add('dispatch', { orderId }, { delay: delayMs + 50 }));
  }

  riderAvailable(): void {
    // A burst of signals becomes one sweep. A signal that arrives during a sweep starts one more
    // when it ends, because the running one may already be past the order that now fits.
    this.add(
      this.queue.add('sweep', {}, { deduplication: { id: 'sweep', keepLastIfActive: true } }),
    );
  }

  close(): Promise<void> {
    return this.queue.close();
  }

  private add(queued: Promise<unknown>): void {
    queued.catch((error: unknown) => {
      this.log.error({ err: error }, 'could not queue a dispatch job, the sweep will cover it');
    });
  }
}
