import { useEffect, useRef } from 'react';
import { etaFigure, headlineFor, isFinished, progress, ripeness } from './describeOrder.js';
import { RouteLine } from './RouteLine.js';
import type { Following, TimelineEntry } from './following.js';
import type { Ticket } from './ticket.js';
import { type DemoState, useDemo } from './useDemo.js';
import { type OrderState, useOrder } from './useOrder.js';
import { useTicket } from './useTicket.js';
import './track.css';

const shortTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short' });
const exactTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'medium' });

function headline(ticket: Ticket | null, state: OrderState): string {
  if (!ticket) return 'Watch an order being delivered';
  switch (state.phase) {
    case 'loading':
      return 'Opening the order';
    case 'unreachable':
      return 'The server is not answering';
    case 'not-found':
      return 'This link does not open an order';
    case 'following':
      return headlineFor(state.update);
  }
}

export function TrackPage() {
  const [ticket, setTicket] = useTicket();
  const state = useOrder(ticket);
  const demo = useDemo(setTicket);
  const heading = useRef<HTMLHeadingElement>(null);
  const following = ticket && state.phase === 'following' ? state : null;

  const canStart =
    !ticket ||
    state.phase === 'not-found' ||
    (following !== null && isFinished(following.update.status));
  const title = headline(ticket, state);

  useEffect(() => {
    document.title = `${title} | Tomato Live`;
  }, [title]);

  // The button that was pressed goes away, so keyboard users continue from the heading.
  const startedHere = useRef(false);
  useEffect(() => {
    if (startedHere.current) heading.current?.focus();
    startedHere.current = false;
  }, [ticket]);

  return (
    <div className="track">
      <div className="track-summary">
        <h1 ref={heading} tabIndex={-1} aria-live="polite">
          {title}
        </h1>
        {!ticket && (
          <p>
            A demo order is placed, paid, cooked, given to the nearest rider and delivered through the
            real API. It takes about a minute, and you need no account.
          </p>
        )}
        {ticket && state.phase === 'unreachable' && (
          <p>Check your connection. This page tries again every 3 seconds.</p>
        )}
        {ticket && state.phase === 'not-found' && (
          <p>The link may be incomplete, or older than 24 hours.</p>
        )}
        {following && <Arrival following={following} />}
        {canStart && (
          <StartDemo
            state={demo.state}
            isFirst={!following}
            onStart={() => {
              startedHere.current = true;
              void demo.start();
            }}
          />
        )}
        {ticket?.isDemo && following && !canStart && (
          <p className="track-note">
            The demo skips the cooking time, and its rider is about 20 times faster than a real one. So
            the minutes fall faster than a clock.
          </p>
        )}
      </div>

      <div className="track-live">
        <RouteLine
          covered={
            following && progress(following.order, following.update, following.approachKm)
          }
          ripeness={following ? ripeness(following.order, following.receivedAt) : 'green'}
          isLive={following?.isConnected ?? true}
        />
        <Timeline
          entries={following?.timeline ?? []}
          received={following?.received ?? 0}
          isWaiting={ticket !== null && state.phase !== 'not-found'}
        />
      </div>
    </div>
  );
}

function Arrival({ following }: { following: Following }) {
  const { order, update, receivedAt, isConnected } = following;
  const eta = etaFigure(update);
  const colour = ripeness(order, receivedAt);
  const promised = shortTime.format(new Date(order.promised_at));

  return (
    <div className="arrival">
      {eta && (
        <p className={`arrival-eta arrival-${isConnected ? colour : 'stale'}`}>
          <span className="arrival-figure">{eta.figure}</span> {eta.unit}
        </p>
      )}
      {update.eta_at && (
        <p>
          Expected at {shortTime.format(new Date(update.eta_at))}, promised by {promised}
          {colour === 'ripe' && '. It is late'}
        </p>
      )}
      {update.status === 'DELIVERED' && (
        <p>{colour === 'ripe' ? `Late, it was promised by ${promised}` : 'On time'}</p>
      )}
      <p className="arrival-connection" role="status">
        {!isConnected && 'Connection lost. This is the last known state. Reconnecting.'}
      </p>
    </div>
  );
}

function StartDemo(props: { state: DemoState; isFirst: boolean; onStart: () => void }) {
  const { state, isFirst, onStart } = props;
  const isStarting = state.phase === 'starting';
  const label = isFirst ? 'Watch a demo order' : 'Watch another demo order';
  return (
    <div className="start">
      {/* aria-disabled instead of disabled, so the button keeps the keyboard's focus. */}
      <button type="button" className="start-button" aria-disabled={isStarting} onClick={onStart}>
        {isStarting ? 'Placing the order' : label}
      </button>
      <p role="alert">{state.phase === 'failed' && state.problem}</p>
    </div>
  );
}

function Timeline(props: { entries: TimelineEntry[]; received: number; isWaiting: boolean }) {
  const { entries, received, isWaiting } = props;
  return (
    <section className="timeline" aria-labelledby="timeline-title">
      <div className="timeline-head">
        <h2 id="timeline-title">Live from the server</h2>
        {received > 0 && (
          <p>
            {received} {received === 1 ? 'message' : 'messages'}
          </p>
        )}
      </div>
      {entries.length === 0 ? (
        <p className="timeline-empty">
          {isWaiting ? 'Waiting for the first message.' : 'Each step appears here the moment it happens.'}
        </p>
      ) : (
        <ol>
          {entries.map((entry) => (
            <li key={entry.id}>
              <time dateTime={entry.at.toISOString()}>{exactTime.format(entry.at)}</time>
              <span>{entry.text}</span>
              <span className="timeline-eta">
                {entry.etaMinutes !== null &&
                  (entry.etaMinutes === 0 ? 'arriving' : `${entry.etaMinutes} min left`)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
