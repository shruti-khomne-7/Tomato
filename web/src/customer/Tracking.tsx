import { useEffect, useMemo, useRef, useState } from 'react';
import type { VisitOrder } from '../../../src/modules/demo/visits.schema.js';
import type { OrderStatus } from '../../../src/modules/orders/orders.schema.js';
import {
  distance,
  etaFigure,
  headlineFor,
  isFinished,
  lateMinutes,
} from '../track/describeOrder.js';
import type { Following } from '../track/following.js';
import { useOrder } from '../track/useOrder.js';
import type { TownView } from '../town/Stage.js';
import { roadKm } from '../town/streets.js';
import { TownMap } from '../town/TownMap.js';
import { wayLeft } from '../track/wayLeft.js';
import { Scooter } from '../ui/Drawings.js';
import { Tomato } from '../ui/Logo.js';
import { kitchenAt, kitchenIndex, pointOf, riderName } from '../visit/names.js';
import { pay, setStatus } from '../visit/playOrder.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import { SupportChat } from './SupportChat.js';

const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short' });
const clock = (iso: string) => time.format(new Date(iso));

/** One order on the customer's phone, followed through the real live stream. */
export function Tracking({ order, onDone }: { order: VisitOrder; onDone: () => void }) {
  const { visit, refresh } = useOpenVisit();
  const { token } = visit.cast.customer;
  const live = useOrder(useMemo(() => ({ orderId: order.id, token }), [order.id, token]));
  const following = live.phase === 'following' ? live : null;
  // The stream is ahead of the list, which is read every 1.5 seconds.
  const status = following?.update.status ?? order.status;
  const top = useRef<HTMLDivElement>(null);

  // The menu was scrolled down, and its button is gone.
  useEffect(() => {
    window.scrollTo(0, 0);
    top.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="page tracking" ref={top} tabIndex={-1}>
        <section className="card arrival" aria-labelledby="arrival-title">
          <Arrival order={order} status={status} following={following} />
          {status !== 'CANCELLED' && <Way order={order} status={status} following={following} />}
          <div className="arrival-actions">
          {live.phase === 'unreachable' && (
            <p className="notice" role="status">
              The server is not answering. Trying again every 3 seconds.
            </p>
          )}
          <Actions order={order} status={status} onChanged={refresh} onDone={onDone} />
          </div>
        </section>
      <div className="tracking-side">
      <Timeline order={order} status={status} />
      <SupportChat
        orderId={order.id}
        status={status}
        minutesLeft={following?.update.eta_minutes ?? null}
        late={following ? lateMinutes(following.order, following.update, following.receivedAt) : 0}
      />
      </div>
    </div>
  );
}

function Arrival(props: { order: VisitOrder; status: OrderStatus; following: Following | null }) {
  const { order, status, following } = props;
  if (!following) {
    return (
      <div className="arrival-words">
        <h1 id="arrival-title">Opening your order</h1>
        <p className="soft">Connecting to the live stream.</p>
      </div>
    );
  }
  const { update, receivedAt, isConnected, order: plan } = following;
  const eta = etaFigure(update);
  const late = lateMinutes(plan, update, receivedAt);
  const isDelivered = status === 'DELIVERED';
  const title = !order.paid && status === 'PLACED' ? 'Pay to send it to the kitchen' : headlineFor(update);

  return (
      <div className="arrival-words">
        {isDelivered && <Celebration />}
        {eta && (
          <p className="arrival-eta">
            <span className="arrival-figure">{eta.figure}</span> {eta.unit}
          </p>
        )}
        <div>
        <h1 id="arrival-title" aria-live="polite">
          {title}
        </h1>
        {status !== 'CANCELLED' && (
          <p>
            {isDelivered && minutesTaken(order)}
            {update.eta_at && `Expected at ${clock(update.eta_at)}. `}
            {`Promised by ${clock(order.promised_at)}. `}
            {late > 0 && <span className="tag tag-late">Late by {late} min</span>}
            {late === 0 && isDelivered && <span className="tag tag-done">On time</span>}
          </p>
        )}
        {status === 'CANCELLED' && <p>Nothing will be delivered.</p>}
        </div>
        <p className="notice" role="status">
          {!isConnected && !isFinished(status) && 'Connection lost. This is the last known state. Reconnecting.'}
        </p>
      </div>
  );
}

/** "Ordered at 6:12, at your door at 6:14." Both times are the server's. */
function minutesTaken({ created_at, history }: VisitOrder): string {
  const at = history.find(({ status }) => status === 'DELIVERED')?.at;
  return at === undefined ? '' : `Ordered at ${clock(created_at)}, at your door at ${clock(at)}. `;
}

/** Eight tomato seeds and a stamp, once. */
function Celebration() {
  return (
    <div className="celebration" aria-hidden="true">
      <Tomato size={84} />
      {Array.from({ length: 8 }, (_, index) => (
        <span key={index} className={`seed seed-${index}`} />
      ))}
    </div>
  );
}

function Actions(props: {
  order: VisitOrder;
  status: OrderStatus;
  onChanged: () => Promise<void>;
  onDone: () => void;
}) {
  const { order, status, onChanged, onDone } = props;
  const { visit, playing, play, stopPlaying } = useOpenVisit();
  const [busy, setBusy] = useState<'pay' | 'cancel' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const isPlaying = playing === order.id;

  const run = async (name: 'pay' | 'cancel') => {
    if (busy) return;
    setBusy(name);
    setProblem(null);
    const reply =
      name === 'pay'
        ? await pay(visit.key, order.id)
        : await setStatus(order.id, 'CANCELLED', visit.cast.customer.token);
    if (!reply.ok) setProblem(reply.problem);
    await onChanged();
    setBusy(null);
  };

  return (
    <div className="actions">
      {status === 'PLACED' && !order.paid && (
        <button
          type="button"
          className="button button-main"
          aria-disabled={busy !== null}
          onClick={() => void run('pay')}
        >
          {busy === 'pay' ? 'Paying' : `Pay ₹${order.total}`}
        </button>
      )}
      {!isFinished(status) && order.paid && (
        <button
          type="button"
          className={`button ${isPlaying ? '' : 'button-main'}`}
          onClick={() => {
            if (isPlaying) stopPlaying();
            else play(order.id);
          }}
        >
          {isPlaying ? 'Stop playing it for me' : 'Play the rest for me'}
        </button>
      )}
      {status === 'PLACED' && (
        <button
          type="button"
          className="button"
          aria-disabled={busy !== null}
          onClick={() => void run('cancel')}
        >
          {busy === 'cancel' ? 'Cancelling' : 'Cancel order'}
        </button>
      )}
      {isFinished(status) && (
        <button type="button" className="button button-main" onClick={onDone}>
          Order something else
        </button>
      )}
      <p className="notice" role="alert">
        {problem}
      </p>
      {status === 'PLACED' && !order.paid && (
        <p className="soft actions-note">
          A sample payment. A signed message from the payment provider confirms it, no money moves.
        </p>
      )}
      {isPlaying && !isFinished(status) && (
        <p className="soft actions-note">
          The kitchen and the rider now act by themselves, through the same API. The rider is about 30
          times faster than a real one, so the minutes fall faster than a clock.
        </p>
      )}
    </div>
  );
}

/** The town with the rider in it. Their place comes from the live stream, which has it from their pings. */
function Way(props: { order: VisitOrder; status: OrderStatus; following: Following | null }) {
  const { order, status, following } = props;
  const { visit } = useOpenVisit();
  const { cast } = visit;
  const kitchen = kitchenAt(kitchenIndex(cast, order.restaurant_id));
  const home = pointOf(cast, order.delivery);
  const place = following?.update.rider_location ?? null;
  const riderId = following?.update.rider_id ?? order.rider_id;
  const name = riderName(cast.riders.findIndex(({ id }) => id === riderId));
  const isDelivered = status === 'DELIVERED';
  // The last message has no rider any more. They have just been at the door.
  const rider = isDelivered && riderId !== null ? home : place && pointOf(cast, place);
  const way = wayLeft(status, rider, kitchen.at, home);

  const view: TownView = {
    look: 'street',
    riders: rider && riderId !== null ? [{ id: riderId, name, at: rider, isFaint: place?.online === false }] : [],
    pins: [
      { id: 'kitchen', at: kitchen.at, name: kitchen.name, kind: 'restaurant', colour: kitchen.colour },
      { id: 'home', at: home, name: 'You', kind: 'home', colour: 'leaf' },
    ],
    trails: isDelivered
      ? []
      : way && riderId !== null
        ? [{ from: riderId, goals: way.goals, colour: 'tomato' }]
        : [{ from: kitchen.at, goals: [home], colour: 'tomato' }],
    rings: [],
  };
  const says = !way
    ? isDelivered
      ? 'At your door'
      : `${kitchen.name} is ${distance(roadKm(kitchen.at, home))} from you by road. No rider yet`
    : status === 'PICKED_UP'
      ? `${distance(way.km)} left to your door`
      : `${distance(roadKm(rider ?? kitchen.at, kitchen.at))} to ${kitchen.name}, then ${distance(roadKm(kitchen.at, home))} to you`;
  const silent = place?.online === false ? `. No signal since ${clock(place.last_seen_at)}` : '';

  return (
    <div className="way">
      <TownMap view={view} label={`Map of the town. ${says}${silent}.`} className="way-map" />
      <div className="way-facts">
        <Scooter size={56} />
        <p>
          {riderId !== null && (
            <>
              <strong>{name}</strong>
              <br />
            </>
          )}
          {says}
          {silent}
        </p>
      </div>
    </div>
  );
}

const STEPS: { status: OrderStatus; done: string; next: string }[] = [
  { status: 'PLACED', done: 'Order placed', next: 'Place the order' },
  { status: 'ACCEPTED', done: 'Restaurant accepted', next: 'Restaurant accepts' },
  { status: 'READY', done: 'Food is ready', next: 'Food is cooked' },
  { status: 'PICKED_UP', done: 'Rider has the food', next: 'Rider collects it' },
  { status: 'DELIVERED', done: 'Delivered', next: 'At your door' },
];

function Timeline({ order, status }: { order: VisitOrder; status: OrderStatus }) {
  const reached = STEPS.findIndex((step) => step.status === status);
  const cancelled = order.history.find((entry) => entry.status === 'CANCELLED');
  const steps = cancelled
    ? STEPS.filter((step) => order.history.some((entry) => entry.status === step.status))
    : STEPS;
  return (
    <section className="card timeline" aria-labelledby="timeline-title">
      <h2 id="timeline-title">Your order</h2>
      <p className="soft">
        {order.items.map(({ name, quantity }) => `${quantity} × ${name}`).join(', ')}. ₹{order.total}
        {order.paid ? ', paid' : ', not paid yet'}
      </p>
      <ol>
        {steps.map((step, index) => {
          const at = order.history.find((entry) => entry.status === step.status)?.at;
          const isDone = cancelled !== undefined || index <= reached;
          return (
            <li
              key={step.status}
              className={isDone ? 'step-done' : index === reached + 1 ? 'step-now' : ''}
            >
              <span className="step-mark" />
              <span>
                {isDone ? step.done : step.next}
                <span className="sr-only">{isDone ? ', done' : index === reached + 1 ? ', now' : ', still to come'}</span>
              </span>
              <span className="soft">{at && clock(at)}</span>
            </li>
          );
        })}
        {cancelled && (
          <li className="step-cancelled">
            <span className="step-mark" />
            <span>Cancelled</span>
            <span className="soft">{clock(cancelled.at)}</span>
          </li>
        )}
      </ol>
    </section>
  );
}
