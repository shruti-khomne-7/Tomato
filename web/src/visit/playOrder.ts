import type { Cast, VisitOrder, VisitState } from '../../../src/modules/demo/visits.schema.js';
import { call, type Reply, wait } from '../api.js';
import type { Fleet } from './fleet.js';
import { kitchenAt, kitchenIndex, pointOf } from './names.js';

/** One step of an order through the real API, by whoever may take it. */
export const setStatus = (orderId: string, status: string, token: string): Promise<Reply<unknown>> =>
  call('POST', `/api/orders/${orderId}/status`, { token, body: { status } });

export const pay = (key: string, orderId: string) =>
  call<unknown>('POST', '/api/demo/visit/payments', { token: key, body: { order_id: orderId } });

export const acceptOffer = (rider: { id: string; token: string }, offerId: string) =>
  call<unknown>('POST', `/api/riders/${rider.id}/offers/${offerId}/accept`, { token: rider.token });

interface Play {
  key: string;
  cast: Cast;
  fleet: Fleet;
  orderId: string;
  /** Asked before every step, so a visitor can take over at any time. */
  isStopped: () => boolean;
}

/**
 * Plays everyone who is still needed until the order is delivered. It looks at the real state
 * before every step, so it can start anywhere and does no harm when the visitor acts as well.
 */
export async function playOrder({ key, cast, fleet, orderId, isStopped }: Play): Promise<void> {
  const step = async (order: VisitOrder): Promise<void> => {
    const rider = cast.riders.findIndex(({ id }) => id === order.rider_id);
    const riderToken = cast.riders[rider]?.token ?? '';
    const kitchen = kitchenIndex(cast, order.restaurant_id);
    const cook = cast.restaurants[kitchen]?.token ?? '';
    if (!order.paid) {
      await pay(key, order.id);
    } else if (order.status === 'PLACED') {
      await wait(2_000);
      await setStatus(order.id, 'ACCEPTED', cook);
    } else if (order.status === 'ACCEPTED') {
      await wait(4_000);
      await setStatus(order.id, 'READY', cook);
    } else if (order.status === 'READY' && rider === -1) {
      const offer = order.offers.find(({ status }) => status === 'PENDING');
      const asked = cast.riders.find(({ id }) => id === offer?.rider_id);
      await wait(offer ? 2_500 : 700);
      if (offer && asked && !isStopped()) await acceptOffer(asked, offer.offer_id);
    } else if (order.status === 'READY') {
      if (await fleet.ride(rider, kitchenAt(kitchen).at)) await setStatus(order.id, 'PICKED_UP', riderToken);
    } else if (order.status === 'PICKED_UP') {
      const home = pointOf(cast, order.delivery);
      if (await fleet.ride(rider, home)) await setStatus(order.id, 'DELIVERED', riderToken);
    }
  };

  while (!isStopped()) {
    const { status, body } = await call<VisitState>('GET', '/api/demo/visit', { token: key });
    if (status === 404) return;
    const order = body?.orders.find(({ id }) => id === orderId);
    if (order?.status === 'DELIVERED' || order?.status === 'CANCELLED') return;
    if (order) await step(order);
    else await wait(1_500);
  }
}
