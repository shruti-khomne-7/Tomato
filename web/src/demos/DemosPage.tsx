import type { Point } from '../../../src/modules/demo/town.js';
import { type CSSProperties, useEffect, useState } from 'react';
import { distance } from '../track/describeOrder.js';
import { House, Scooter, Shop } from '../ui/Drawings.js';
import { Ring } from '../ui/Ring.js';
import { KITCHENS, riderName, straightKm } from '../visit/names.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import { askSupport, nearestRider, oneTrip } from './scripts.js';
import { type Director, type Line, type Stage, useDemo } from './useDemo.js';
import './demos.css';

interface Demo {
  id: string;
  title: string;
  about: string;
  takes: string;
  run: (director: Director) => Promise<void>;
  Picture: (props: { stage: Stage }) => React.ReactNode;
}

const DEMOS: Demo[] = [
  {
    id: 'nearest',
    title: 'Nearest rider first, then the next',
    about: 'One rider ignores the offer, one takes it, one is too far away.',
    takes: '45 seconds',
    run: nearestRider,
    Picture: RidersPicture,
  },
  {
    id: 'trip',
    title: 'Two orders, one trip',
    about: 'Two orders from one kitchen in the same direction go to one rider.',
    takes: '40 seconds',
    run: oneTrip,
    Picture: TripPicture,
  },
  {
    id: 'support',
    title: 'Where is my order, and why is it late?',
    about: 'Support answers from the database, with an order that really is late.',
    takes: '25 seconds',
    run: askSupport,
    Picture: TalkPicture,
  },
];

export function DemosPage() {
  const [running, setRunning] = useState<string | null>(null);
  useEffect(() => {
    document.title = 'Guided demos | Tomato';
  }, []);
  return (
    <div className="page demos">
      <header>
        <h1>Guided demos</h1>
        <p>
          Press a button and watch. Every step is a real request, and each line below it is checked
          against the server's answer.
        </p>
      </header>
      {DEMOS.map((demo) => (
        <DemoCard key={demo.id} demo={demo} running={running} setRunning={setRunning} />
      ))}
    </div>
  );
}

function DemoCard(props: {
  demo: Demo;
  running: string | null;
  setRunning: (id: string | null) => void;
}) {
  const { demo, running, setRunning } = props;
  const { phase, lines, stage, start } = useDemo(demo.run);
  const isBlocked = running !== null;
  const { Picture } = demo;

  const onStart = async () => {
    if (isBlocked) return;
    setRunning(demo.id);
    await start();
    setRunning(null);
  };

  return (
    <section className="card demo" aria-labelledby={`demo-${demo.id}`}>
      <div className="demo-head">
        <div>
          <h2 id={`demo-${demo.id}`}>{demo.title}</h2>
          <p className="soft">
            {demo.about} Takes about {demo.takes}.
          </p>
        </div>
        <button
          type="button"
          className="button button-main"
          aria-disabled={isBlocked}
          onClick={() => void onStart()}
        >
          {phase === 'running' ? 'Running' : phase === 'ready' ? 'Start' : 'Run it again'}
        </button>
      </div>
      {phase !== 'ready' && (
        <div className="demo-body">
          <Picture stage={stage} />
          <Lines lines={lines} />
          <p className="demo-verdict" role="status">
            {phase === 'done' && <strong className="tag tag-done">All of it worked</strong>}
            {phase === 'failed' && (
              <strong className="notice">Something was not as expected. See the line marked Wrong.</strong>
            )}
          </p>
        </div>
      )}
    </section>
  );
}

function Lines({ lines }: { lines: Line[] }) {
  return (
    <ol className="lines" aria-live="polite">
      {lines.length === 0 && <li className="soft">Creating sample users</li>}
      {lines.map(({ text, isRight }, index) => (
        <li key={index}>
          {isRight !== undefined && (
            <span className={isRight ? 'tag tag-done' : 'tag tag-late'}>
              {isRight ? 'Checked' : 'Wrong'}
            </span>
          )}
          <span>{text}</span>
        </li>
      ))}
    </ol>
  );
}

const far = (spot: Point) => straightKm(KITCHENS[0].at, spot);

/** One row for each rider. The offer slides to whoever is asked. */
function RidersPicture({ stage }: { stage: Stage }) {
  const { serverNow } = useOpenVisit();
  const { spots, offer, accepted } = stage;
  const at = offer?.rider ?? accepted;
  return (
    <div className="stage riders-stage">
      <ul>
        {spots.map((spot, index) => (
          <li key={index} className={far(spot) > 5 ? 'stage-outside' : ''}>
            <Scooter size={56} />
            <span>
              <strong>{riderName(index)}</strong>
              <br />
              {distance(far(spot))} away{far(spot) > 5 && ', outside'}
            </span>
          </li>
        ))}
      </ul>
      {at !== null && (
        <div className="stage-offer" style={{ '--row': at } as CSSProperties}>
          {offer ? (
            <>
              <Ring endsAt={offer.endsAt} totalSeconds={30} serverNow={serverNow} />
              <span>Offer</span>
            </>
          ) : (
            <span className="tag tag-done">Accepted</span>
          )}
        </div>
      )}
    </div>
  );
}

/** Two routes that become one when the server gives both orders to the same rider. */
function TripPicture({ stage }: { stage: Stage }) {
  return (
    <div className="stage">
      <div className={`trips ${stage.isBatched ? 'trips-joined' : ''}`}>
        {['Order 1', 'Order 2'].map((name, index) => (
          <div key={name} className="trip">
            <span className="trip-shop">
              <Shop size={36} />
            </span>
            <span className="trip-line" />
            <span className={`trip-home trip-home-${index}`}>
              <House size={36} />
              <span>{name}</span>
            </span>
          </div>
        ))}
      </div>
      <p className="trips-word">
        {stage.isBatched ? <span className="tag tag-batch">Batched, one trip</span> : 'Two trips'}
      </p>
      <RidersPicture stage={stage} />
    </div>
  );
}

function TalkPicture({ stage }: { stage: Stage }) {
  return (
    <ol className="stage talk-stage">
      {stage.talk.length === 0 && <li className="soft">The first question comes in a moment.</li>}
      {stage.talk.map(({ question, answer, facts }, index) => (
        <li key={index}>
          <p className="said said-you">{question}</p>
          <div className="said said-support">
            <p>{answer}</p>
            <p className="said-source">{facts}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
