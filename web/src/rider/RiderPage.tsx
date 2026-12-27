import { useEffect, useState } from 'react';
import type { Point } from '../../../src/modules/demo/town.js';
import type { VisitOrder } from '../../../src/modules/demo/visits.schema.js';
import { call } from '../api.js';
import type { Pin, TownRider, TownView } from '../town/Stage.js';
import { roadKm } from '../town/streets.js';
import { TownMap } from '../town/TownMap.js';
import { distance } from '../track/describeOrder.js';
import { House, Scooter, Shop } from '../ui/Drawings.js';
import { Ring } from '../ui/Ring.js';
import type { Spot } from '../visit/fleet.js';
import {
  isSamePlace,
  kitchenAt,
  kitchenIndex,
  pointOf,
  riderName,
  southOf,
  straightKm,
} from '../visit/names.js';
import { acceptOffer, setStatus } from '../visit/playOrder.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import './rider.css';

const OFFER_SECONDS = 30;
const SILENT_SECONDS = 60;
const CAPACITY = 2;
const RADIUS_KM = 5;
/** Places to stand, in km from the restaurant. Riders are only asked within 5 km. */
const PLACES = [
  { km: 0.3, label: '300 m' },
  { km: 1, label: '1 km' },
  { km: 2.5, label: '2.5 km' },
  { km: 8, label: '8 km' },
  { km: 60, label: '60 km, lost' },
];

/** Renders again every second, for countdowns. */
function useSeconds(isOn: boolean): void {
  const [, setCount] = useState(0);
  useEffect(() => {
    if (!isOn) return;
    const timer = window.setInterval(() => {
      setCount((count) => count + 1);
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isOn]);
}

/** The rider's own offers, from the endpoint a rider's app would ask. */
function useOffers(index: number): string[] {
  const { visit, refresh } = useOpenVisit();
  const rider = visit.cast.riders[index];
  const [offers, setOffers] = useState<string[]>([]);
  useEffect(() => {
    if (!rider) return;
    let isActive = true;
    const look = async () => {
      const reply = await call<{ offers: { offer_id: string }[] }>(
        'GET',
        `/api/riders/${rider.id}/offers`,
        { token: rider.token },
      );
      if (!isActive || !reply.ok || !reply.body) return;
      const ids = reply.body.offers.map(({ offer_id }) => offer_id);
      setOffers((before) => {
        if (before.join() === ids.join()) return before;
        void refresh(); // the list of orders knows what is in the offer
        return ids;
      });
    };
    void look();
    const timer = window.setInterval(() => void look(), 1_000);
    return () => {
      isActive = false;
      window.clearInterval(timer);
    };
  }, [rider, refresh]);
  return offers;
}

export function RiderPage({ index }: { index: number }) {
  const { visit, orders, state, isConnected } = useOpenVisit();
  const name = riderName(index);
  const rider = visit.cast.riders[index];
  const offers = useOffers(index);
  const spot = visit.spots[index];
  useEffect(() => {
    document.title = `${name}, rider | Tomato`;
  }, [name]);
  if (!rider || !spot) return null;

  const jobs = (orders ?? []).filter(
    ({ rider_id, status }) => rider_id === rider.id && (status === 'READY' || status === 'PICKED_UP'),
  );
  const pending = (orders ?? []).flatMap((order) =>
    order.offers
      .filter(({ offer_id }) => offers.includes(offer_id))
      .map((offer) => ({ order, offer })),
  );
  const missed = missedOffer(orders ?? [], rider.id);
  // The restaurant everybody rides to: the one with the newest open order.
  const newest = orders?.find(({ status }) => status !== 'DELIVERED' && status !== 'CANCELLED');
  const kitchen = newest ? kitchenIndex(visit.cast, newest.restaurant_id) : 0;

  return (
    <div className="page rider-page">
      <div className="phone">
        <Shift index={index} spot={spot} presence={state?.riders.find(({ id }) => id === rider.id)} />
        {!orders && (
          <p className="soft" role="status">
            {isConnected ? 'Reading your orders.' : 'The server is not answering. Trying again.'}
          </p>
        )}
        <div aria-live="polite" className="phone-offers">
          {pending.map(({ order, offer }) => (
            <OfferCard key={offer.offer_id} index={index} order={order} offer={offer} spot={spot} />
          ))}
          {pending.length === 0 && missed && (
            <MissedCard key={missed.offer.offer_id} index={index} {...missed} />
          )}
          {orders && pending.length === 0 && !missed && jobs.length === 0 && (
            <div className="card waiting">
              <h2>No offers right now</h2>
              <p className="soft">
                {spot.online
                  ? 'When food is ready, the nearest free rider is asked first.'
                  : 'Go online to get offers.'}
              </p>
            </div>
          )}
        </div>
        <Jobs index={index} jobs={jobs} spot={spot} />
      </div>
      <Around index={index} kitchen={kitchen} jobs={jobs} pending={pending.map(({ order }) => order)} />
    </div>
  );
}

type Offer = VisitOrder['offers'][number];

/** The newest offer this rider let run out, while its order is still open. */
function missedOffer(
  orders: VisitOrder[],
  riderId: string,
): { order: VisitOrder; offer: Offer } | null {
  const order = orders.find(
    ({ status, offers }) =>
      (status === 'READY' || status === 'PICKED_UP') &&
      offers.some((offer) => offer.rider_id === riderId && offer.status === 'EXPIRED'),
  );
  const offer = order?.offers.findLast(
    ({ rider_id, status }) => rider_id === riderId && status === 'EXPIRED',
  );
  return order && offer && order.rider_id !== riderId ? { order, offer } : null;
}

function Shift(props: {
  index: number;
  spot: Spot;
  presence: { online: boolean; last_seen_at: string | null } | undefined;
}) {
  const { index, spot, presence } = props;
  const { fleet, serverNow } = useOpenVisit();
  const isFading = !spot.online && presence?.online === true;
  useSeconds(isFading);
  const silence = presence?.last_seen_at
    ? Math.floor((serverNow() - Date.parse(presence.last_seen_at)) / 1000)
    : 0;
  const left = Math.max(0, SILENT_SECONDS - silence);

  return (
    <header className="shift">
      <Scooter size={72} />
      <div>
        <h1>{riderName(index)}</h1>
        <p role="status">
          {spot.online && 'Online, sending my position every 5 seconds'}
          {isFading && `My app is silent. The server counts me as offline in ${left} s`}
          {!spot.online && !isFading && 'Offline. The server no longer offers me orders'}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={spot.online}
        aria-label="Online"
        className="switch"
        onClick={() => void fleet.place(index, { online: !spot.online })}
      >
        <span />
      </button>
    </header>
  );
}

function OfferCard(props: { index: number; order: VisitOrder; offer: Offer; spot: Spot }) {
  const { index, order, offer, spot } = props;
  const { visit, refresh, serverNow } = useOpenVisit();
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const kitchen = kitchenAt(kitchenIndex(visit.cast, order.restaurant_id));
  const trip = roadKm(kitchen.at, pointOf(visit.cast, order.delivery));

  const accept = async () => {
    const rider = visit.cast.riders[index];
    if (isBusy || !rider) return;
    setIsBusy(true);
    const reply = await acceptOffer(rider, offer.offer_id);
    if (!reply.ok) setProblem(`Refused, ${reply.status}. ${reply.problem ?? ''}`);
    await refresh();
    setIsBusy(false);
  };

  return (
    <section className="card offer" aria-label="New offer">
      <div className="offer-top">
        <div>
          <h2>New order for you</h2>
          <p>
            {order.items.map(({ name, quantity }) => `${quantity} × ${name}`).join(', ')}, ₹
            {order.total}
          </p>
        </div>
        <Ring endsAt={offer.expires_at} totalSeconds={OFFER_SECONDS} serverNow={serverNow} />
      </div>
      <dl className="offer-way">
        <dt>
          <Shop size={32} /> To {kitchen.name}
        </dt>
        <dd>{distance(roadKm(spot, kitchen.at))}</dd>
        <dt>
          <House size={32} /> Then to the customer
        </dt>
        <dd>{distance(trip)}</dd>
      </dl>
      <button
        type="button"
        className="button button-main offer-accept"
        aria-disabled={isBusy}
        onClick={() => void accept()}
      >
        {isBusy ? 'Accepting' : 'Accept'}
      </button>
      <p className="soft">Do nothing, and the next rider is asked after 30 seconds.</p>
      <p className="notice" role="alert">
        {problem}
      </p>
    </section>
  );
}

/** Time ran out. The visitor may still try, and sees what the server says. */
function MissedCard(props: { index: number; order: VisitOrder; offer: Offer }) {
  const { index, order, offer } = props;
  const { visit, refresh } = useOpenVisit();
  const [answer, setAnswer] = useState<string | null>(null);
  const now = order.offers.findLast(({ status }) => status === 'PENDING' || status === 'ACCEPTED');
  const next = visit.cast.riders.findIndex(({ id }) => id === (now?.rider_id ?? ''));

  const tryAnyway = async () => {
    const rider = visit.cast.riders[index];
    if (!rider) return;
    const reply = await acceptOffer(rider, offer.offer_id);
    setAnswer(reply.ok ? 'Accepted' : `Refused, ${reply.status}. ${reply.problem ?? ''}`);
    await refresh();
  };

  return (
    <section className="card missed" aria-label="Missed offer">
      <h2>Time is up</h2>
      <p>
        {next === -1
          ? 'The server looks for the next rider.'
          : `The server ${now?.status === 'ACCEPTED' ? 'gave the order to' : 'asks'} ${riderName(next)} now.`}
      </p>
      <button type="button" className="button" onClick={() => void tryAnyway()}>
        Accept it anyway
      </button>
      <p className="notice" role="alert">
        {answer}
      </p>
    </section>
  );
}

function Jobs({ index, jobs, spot }: { index: number; jobs: VisitOrder[]; spot: Spot }) {
  const { visit, fleet, refresh } = useOpenVisit();
  const [problem, setProblem] = useState<string | null>(null);
  const token = visit.cast.riders[index]?.token ?? '';
  const move = async (order: VisitOrder, status: 'PICKED_UP' | 'DELIVERED') => {
    setProblem(null);
    const reply = await setStatus(order.id, status, token);
    if (!reply.ok) setProblem(`Refused, ${reply.status}. ${reply.problem ?? ''}`);
    await refresh();
  };
  const isBatched = jobs.filter(({ status }) => status === 'READY').length > 1;

  if (jobs.length === 0) return null;
  return (
    <section aria-labelledby="jobs-title" className="jobs">
      <h2 id="jobs-title">
        My orders, {jobs.length} of {CAPACITY}{' '}
        {isBatched && <span className="tag tag-batch">Batched, one trip</span>}
      </h2>
      <ul>
        {jobs.map((order) => {
          const isCollected = order.status === 'PICKED_UP';
          const kitchen = kitchenAt(kitchenIndex(visit.cast, order.restaurant_id));
          const goal = isCollected ? pointOf(visit.cast, order.delivery) : kitchen.at;
          const isThere = isSamePlace(spot, goal);
          return (
            <li key={order.id} className="card job">
              <p>
                <strong>#{order.id.slice(0, 4)}</strong>{' '}
                {order.items.map(({ name, quantity }) => `${quantity} × ${name}`).join(', ')}
              </p>
              <p>
                {isThere
                  ? `At ${isCollected ? "the customer's door" : kitchen.name}`
                  : `${distance(roadKm(spot, goal))} to ${isCollected ? 'the customer' : kitchen.name}`}
              </p>
              <div className="job-buttons">
                <button
                  type="button"
                  className={`button ${isThere ? '' : 'button-main'}`}
                  aria-disabled={spot.riding || isThere}
                  onClick={() => {
                    if (!spot.riding && !isThere) void fleet.ride(index, goal);
                  }}
                >
                  {spot.riding ? 'Riding' : `Ride to the ${isCollected ? 'customer' : 'restaurant'}`}
                </button>
                <button
                  type="button"
                  className={`button ${isThere ? 'button-main' : ''}`}
                  onClick={() => void move(order, isCollected ? 'DELIVERED' : 'PICKED_UP')}
                >
                  {isCollected ? 'Delivered' : 'Picked up'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="notice" role="alert">
        {problem}
      </p>
    </section>
  );
}

/** The town with all three riders where the server last heard them, and a way to stand elsewhere. */
function Around(props: { index: number; kitchen: number; jobs: VisitOrder[]; pending: VisitOrder[] }) {
  const { index, kitchen, jobs, pending } = props;
  const { visit, state, fleet } = useOpenVisit();
  const { cast } = visit;
  const { at: shop, name } = kitchenAt(kitchen);
  const here = visit.spots[index];
  const mine = cast.riders[index]?.id ?? '';
  const work = jobs.length > 0 ? jobs : pending;
  const far = (point: Point) => distance(straightKm(point, shop));

  const everybody: TownRider[] = cast.riders.map(({ id }, at) => {
    const known = state?.riders.find((one) => one.id === id);
    const point = known?.location ? pointOf(cast, known.location) : null;
    return {
      id,
      name: at === index ? `${riderName(at)}, me` : riderName(at),
      at: point,
      ...(point && { note: known?.online === true ? `${far(point)} away` : 'offline' }),
      isFaint: at !== index,
    };
  });
  // With something to do, only this rider and their way.
  const riders = work.length > 0 ? everybody.filter(({ id }) => id === mine).map(({ id, name: who, at }) => ({ id, name: who, at })) : everybody;
  // Collect everything first, then bring it, the nearest home first.
  const collect = [...new Set(work.filter(({ status }) => status === 'READY').map(({ restaurant_id }) => kitchenIndex(cast, restaurant_id)))];
  const homes = work.map(({ delivery }) => pointOf(cast, delivery));
  const goals = [...collect.map((one) => kitchenAt(one).at), ...homes];
  const pins: Pin[] = [
    ...(work.length > 0 ? collect : [kitchen]).map((one) => ({
      id: `kitchen-${one}`,
      at: kitchenAt(one).at,
      name: kitchenAt(one).name,
      kind: 'restaurant' as const,
      colour: kitchenAt(one).colour,
    })),
    ...homes.map((at, one) => ({ id: `home-${one}`, at, name: homes.length > 1 ? `Customer ${one + 1}` : 'Customer', kind: 'home' as const, colour: 'leaf' })),
  ];
  const isBatched = jobs.length > 1;
  const view: TownView = {
    look: work.length > 0 ? 'street' : 'above',
    riders,
    pins,
    trails: work.length > 0 ? [{ from: mine, goals, colour: isBatched ? 'plum' : 'tomato' }] : [],
    rings: work.length > 0 ? [] : [{ middle: shop, km: RADIUS_KM, colour: 'plum', name: '5 km' }],
  };
  const label = everybody
    .map(({ name: who, note }) => `${who}: ${note ?? 'no position yet'}`)
    .join('. ');

  return (
    <section className="card around" aria-labelledby="around-title">
      <TownMap view={view} label={`Map of the town. ${label}.`} className="around-map" />
      <div className="around-words">
        <h2 id="around-title">Where I am</h2>
        <p className="soft">
          Riders within 5 km of {name} are asked, the nearest first. Put me somewhere else to try it:
        </p>
        <div role="group" aria-label={`Put me this far from ${name}`} className="places">
          {PLACES.map(({ km, label: words }) => {
            const place = southOf(shop, km);
            return (
              <button
                key={km}
                type="button"
                aria-pressed={here !== undefined && isSamePlace(here, place)}
                onClick={() => void fleet.place(index, place)}
              >
                {words}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
