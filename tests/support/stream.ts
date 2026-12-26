import http from 'node:http';
import { vi } from 'vitest';

export interface Update {
  type: 'snapshot' | 'status' | 'rider_assigned' | 'location' | 'heartbeat';
  order_id: string;
  status: string;
  rider_id: string | null;
  rider_location: { lat: number; lng: number; online: boolean; last_seen_at: string } | null;
  eta_seconds: number | null;
  eta_minutes: number | null;
  eta_at: string | null;
}

/** Reads a real stream over HTTP, the way a browser does. */
export class Viewer {
  readonly updates: Update[] = [];
  raw = '';
  ended = false;

  private constructor(
    readonly status: number,
    readonly headers: http.IncomingHttpHeaders,
    private readonly response: http.IncomingMessage,
  ) {
    response.setEncoding('utf8');
    let pending = '';
    response.on('data', (chunk: string) => {
      this.raw += chunk;
      pending += chunk;
      const events = pending.split('\n\n');
      pending = events.pop() ?? '';
      for (const event of events) {
        const data = event.split('\n').find((line) => line.startsWith('data: '));
        if (data) this.updates.push(JSON.parse(data.slice(6)) as Update);
      }
    });
    response.on('close', () => {
      this.ended = true;
    });
  }

  static open(url: string, headers: Record<string, string> = {}): Promise<Viewer> {
    return new Promise((resolve, reject) => {
      http
        .get(url, { headers, agent: false }, (response) => {
          resolve(new Viewer(response.statusCode ?? 0, response.headers, response));
        })
        .on('error', reject);
    });
  }

  /** The first update that matches, waiting for it if needed. */
  next(matches: (update: Update) => boolean, timeout = 5_000): Promise<Update> {
    return vi.waitFor(
      () => {
        const found = this.updates.find(matches);
        if (!found) throw new Error(`No such update among ${JSON.stringify(this.updates)}`);
        return found;
      },
      { timeout, interval: 10 },
    );
  }

  finished(timeout = 5_000): Promise<void> {
    return vi.waitFor(
      () => {
        if (!this.ended) throw new Error('The stream is still open');
      },
      { timeout, interval: 10 },
    );
  }

  leave(): void {
    this.response.destroy();
  }
}
