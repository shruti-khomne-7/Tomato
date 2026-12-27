import { useEffect, useMemo, useRef, useState } from 'react';
import type { VisitOrder } from '../../../src/modules/demo/visits.schema.js';
import type { OrderStatus } from '../../../src/modules/orders/orders.schema.js';
import {
  distance,
  etaFigure,
  headlineFor,
  isFinished,
  kmToNextStop,
  lateMinutes,
  type LiveUpdate,
  progress,
} from '../track/describeOrder.js';
import type { Following } from '../track/following.js';
import { useOrder } from '../track/useOrder.js';
import { Scooter } from '../ui/Drawings.js';
import { Route } from '../ui/Route.js';
import { Tomato } from '../ui/Logo.js';
import { riderName } from '../visit/names.js';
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
      <div className="tracking-main">
        <section className="card arrival" aria-labelledby="arrival-title">
          <Arrival order={order} status={status} following={following} />
          {live.phase === 'unreachable' && (
            <p className="notice" role="status">
              The server is not answering. Trying again every 3 seconds.
            </p>
          )}
          <Actions order={order} status={status} onChanged={refresh} onDone={onDone} />
        </section>
        {following?.update.rider_id && !isFinished(status) && (
          <RiderCard following={following} />
        )}
        <Timeline order={order} status={status} />
      </div>
      <SupportChat
        orderId={order.id}
        status={status}
        minutesLeft={following?.update.eta_minutes ?? null}
        late={following ? lateMinutes(following.order, following.update, following.receivedAt) : 0}
      />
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
  const { update, receivedAt, isConnected, order: plan, approachKm } = following;
  const eta = etaFigure(update);
  const late = lateMinutes(plan, update, receivedAt);
  const isDelivered = status === 'DELIVERED';
  const title = !order.paid && status === 'PLACED' ? 'Pay to send it to the kitchen' : headlineFor(update);

  return (
    <>
      <div className="arrival-words">
        <h1 id="arrival-title" aria-live="polite">
          {title}
        </h1>
        {isDelivered && <Celebration />}
        {eta && (
          <p className="arrival-eta">
            <span className="arrival-figure">{eta.figure}</span> {eta.unit}
          </p>
        )}
        {status !== 'CANCELLED' && (
          <p>
            {update.eta_at && `Expected at ${clock(update.eta_at)}. `}
            {`Promised by ${clock(order.promised_at)}. `}
            {late > 0 && <span className="tag tag-late">Late by {late} min</span>}
            {late === 0 && isDelivered && <span className="tag tag-done">On time</span>}
          </p>
        )}
        {status === 'CANCELLED' && <p>Nothing will be delivered.</p>}
        <p className="notice" role="status">
          {!isConnected && !isFinished(status) && 'Connection lost. This is the last known state. Reconnecting.'}
        </p>
      </div>
      {status !== 'CANCELLED' && (
        <Route
          covered={isDelivered ? null : progress(plan, update, approachKm)}
          isDelivered={isDelivered}
          isLive={isConnected}
        />
      )}
    </>
  );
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
          The kitchen and the rider now act by themselves, through the same API. The rider is about 25
          times faster than a real one, so the minutes fall faster than a clock.
        </p>
      )}
    </div>
  );
}

function RiderCard({ following }: { following: Following }) {
  const { visit } = useOpenVisit();
  const { update, order } = following;
  const index = visit.cast.riders.findIndex(({ id }) => id === update.rider_id);
  const km = kmToNextStop(order, update);
  return (
    <section className="card rider-card" aria-label="Your rider">
      <Scooter size={64} />
      <div>
        <h2>{riderName(index)}</h2>
        <p>{whereabouts(update, km)}</p>
      </div>
    </section>
  );
}

function whereabouts({ status, rider_location }: LiveUpdate, km: number | null): string {
  if (!rider_location || km === null) return 'Has the order. No position yet';
  const last = rider_location.online ? '' : `. No signal since ${clock(rider_location.last_seen_at)}`;
  if (km < 0.05) return `${status === 'PICKED_UP' ? 'At your door' : 'At the restaurant'}${last}`;
  return `${distance(km)} from ${status === 'PICKED_UP' ? 'you' : 'the restaurant'}${last}`;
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
            <li key={step.status} className={isDone ? 'step-done' : ''}>
              <span className="step-mark" />
              <span>
                {isDone ? step.done : step.next}
                <span className="sr-only">{isDone ? ', done' : ', still to come'}</span>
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
