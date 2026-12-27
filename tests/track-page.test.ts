import { describe, expect, it } from 'vitest';
import type { TrackedOrder } from '../src/modules/orders/orders.schema.js';
import {
  describeUpdate,
  etaFigure,
  headlineFor,
  lateMinutes,
  type LiveUpdate,
} from '../web/src/track/describeOrder.js';
import { type Following, receive } from '../web/src/track/following.js';
import { wayLeft } from '../web/src/track/wayLeft.js';

const north = (km: number) => ({ lat: 18.52 + km / 111.195, lng: 73.85 });
const plan = {
  restaurant_location: north(0),
  delivery: north(2),
  created_at: '2026-12-26T09:00:00.000Z',
  promised_at: '2026-12-26T09:40:00.000Z',
} as TrackedOrder;
const riderAt = (km: number, online = true) => ({
  ...north(km),
  online,
  last_seen_at: '2026-12-26T09:10:00.000Z',
});
const update = (changes: Partial<LiveUpdate>): LiveUpdate => ({
  type: 'status',
  status: 'PLACED',
  rider_id: null,
  rider_location: null,
  eta_seconds: 600,
  eta_minutes: 10,
  eta_at: '2026-12-26T09:20:00.000Z',
  ...changes,
});
const minutesIn = (minutes: number) => new Date(Date.parse(plan.created_at) + minutes * 60_000);

describe('Track page wording', () => {
  it.each([
    [{ status: 'PLACED' }, 'Waiting for the restaurant'],
    [{ status: 'READY' }, 'Food is ready, finding the nearest rider'],
    [{ status: 'READY', rider_id: 'r' }, 'Your rider is going to the restaurant'],
    [{ status: 'PICKED_UP', rider_location: riderAt(1) }, 'Your rider is coming to you'],
    [{ status: 'PICKED_UP', rider_location: riderAt(1, false) }, 'No signal from your rider'],
  ] satisfies [Partial<LiveUpdate>, string][])('%j', (changes, expected) => {
    expect(headlineFor(update(changes))).toBe(expected);
  });

  it('shows no figure once the order is finished, and "Now" at the door', () => {
    expect(etaFigure(update({ eta_minutes: null }))).toBeNull();
    expect(etaFigure(update({ eta_minutes: 0 }))?.figure).toBe('Now');
  });

  it('says how far the rider still has to go', () => {
    const move = (changes: Partial<LiveUpdate>) =>
      describeUpdate(plan, update({ type: 'location', ...changes }));
    expect(move({ status: 'READY', rider_location: riderAt(-0.6) })).toBe(
      'Rider is 600 m from the restaurant',
    );
    expect(move({ status: 'PICKED_UP', rider_location: riderAt(0.4) })).toBe(
      'Rider is 1.6 km from you',
    );
    expect(move({ status: 'PICKED_UP', rider_location: riderAt(2) })).toBe('Rider is at your door');
  });
});

describe('being late', () => {
  it('compares the expected arrival with the promise', () => {
    expect(lateMinutes(plan, update({ eta_at: minutesIn(39).toISOString() }), minutesIn(5))).toBe(0);
    expect(lateMinutes(plan, update({ eta_at: minutesIn(52).toISOString() }), minutesIn(5))).toBe(12);
  });

  it('counts until the moment of delivery, and never for a cancelled order', () => {
    const at = minutesIn(43);
    expect(lateMinutes(plan, update({ status: 'DELIVERED', eta_at: null }), at)).toBe(3);
    expect(lateMinutes(plan, update({ status: 'CANCELLED', eta_at: null }), at)).toBe(0);
  });
});

describe('the way that is left', () => {
  const kitchen = { x: 0, y: 0 };
  const home = { x: 1.2, y: 1.95 };

  it('is unknown without a rider, and over when the food is there', () => {
    expect(wayLeft('READY', null, kitchen, home)).toBeNull();
    expect(wayLeft('ACCEPTED', { x: 1, y: 0 }, kitchen, home)).toBeNull();
    expect(wayLeft('DELIVERED', home, kitchen, home)).toBeNull();
  });

  it('goes over the restaurant first, along the streets, and gets shorter to nothing', () => {
    const start = wayLeft('READY', { x: -0.55, y: 0 }, kitchen, home);
    expect(start?.goals).toEqual([kitchen, home]);
    expect(start?.km).toBeCloseTo(0.55 + 3.15); // up, across to the bridge, over it, and back east
    expect(wayLeft('PICKED_UP', kitchen, kitchen, home)?.km).toBeCloseTo(3.15);
    expect(wayLeft('PICKED_UP', { x: 0.6, y: 1.5 }, kitchen, home)?.km).toBeCloseTo(1.05);
    expect(wayLeft('PICKED_UP', home, kitchen, home)?.km).toBeCloseTo(0);
  });
});

describe('the timeline', () => {
  const play = (...updates: LiveUpdate[]) =>
    updates.reduce<Following | null>((now, next) => receive(now, plan, next, new Date()), null);

  it('keeps one line for a moving rider, ignores heartbeats and repeated snapshots', () => {
    const riding = { status: 'PICKED_UP', type: 'location' } as const;
    const result = play(
      update({ type: 'snapshot' }),
      update({ status: 'PICKED_UP' }),
      update({ ...riding, rider_location: riderAt(0.5) }),
      update({ ...riding, rider_location: riderAt(1) }),
      update({ type: 'heartbeat', status: 'PICKED_UP', rider_location: riderAt(1) }),
      update({ type: 'snapshot', status: 'PICKED_UP', rider_location: riderAt(1) }),
      update({ status: 'DELIVERED', eta_minutes: null }),
    );
    expect(result?.timeline.map(({ text }) => text)).toEqual([
      'Order placed',
      'Rider has the food',
      'Rider is 1.0 km from you',
      'Delivered',
    ]);
    expect(result?.received).toBe(7);
  });

  it('shows a status that changed while the connection was lost', () => {
    const result = play(
      update({ type: 'snapshot', status: 'ACCEPTED' }),
      update({ type: 'snapshot', status: 'READY' }),
    );
    expect(result?.timeline.at(-1)?.text).toBe('Food is ready');
  });
});
