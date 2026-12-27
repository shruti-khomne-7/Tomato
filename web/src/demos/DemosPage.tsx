import { useEffect, useState } from 'react';
import type { VisitSurge } from '../../../src/modules/demo/visits.schema.js';
import { call } from '../api.js';
import type { TownRider, TownView } from '../town/Stage.js';
import { TownMap } from '../town/TownMap.js';
import { TownTour } from '../town/TownTour.js';
import { distance } from '../track/describeOrder.js';
import { KITCHENS, pointOf, riderName, straightKm } from '../visit/names.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import { askSupport, longQueue, nearestRider, oneTrip } from './scripts.js';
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
    takes: '75 seconds',
    run: nearestRider,
    Picture: TownPicture,
  },
  {
    id: 'trip',
    title: 'Two orders, one trip',
    about: 'Two orders from one kitchen in the same direction go to one rider.',
    takes: '55 seconds',
    run: oneTrip,
    Picture: TownPicture,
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

/** Only on a server that has surges. */
const SURGE: Demo = {
  id: 'surge',
  title: 'A long queue, and a wider circle',
  about: 'Six orders wait and nobody is near, so the server looks farther away, step by step.',
  takes: '45 seconds',
  run: longQueue,
  Picture: TownPicture,
};

export function DemosPage() {
  const { visit } = useOpenVisit();
  const [hasSurge, setHasSurge] = useState(false);
  useEffect(() => {
    let isActive = true;
    void call<VisitSurge>('GET', '/api/demo/visit/surge', { token: visit.key }).then(({ body }) => {
      if (isActive) setHasSurge(body?.available === true);
    });
    return () => {
      isActive = false;
    };
  }, [visit.key]);
  const [running, setRunning] = useState<string | null>(null);
  useEffect(() => {
    document.title = 'Guided demos | Tomato';
  }, []);
  return (
    <div className="page demos">
      <header className="card demos-hello">
        <TownTour frame="band" />
        <div className="demos-words">
        <h1>Guided demos</h1>
        <p>
          Press a button and watch. Every step is a real request, and each line below it is checked
          against the server's answer.
        </p>
        </div>
      </header>
      {[...DEMOS, ...(hasSurge ? [SURGE] : [])].map((demo) => (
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

/** Renders again every second while an offer runs, for the countdown. */
function useSecondsLeft(endsAt: string | undefined, serverNow: () => number): number {
  const [, setCount] = useState(0);
  useEffect(() => {
    if (endsAt === undefined) return;
    const timer = window.setInterval(() => {
      setCount((count) => count + 1);
    }, 500);
    return () => {
      window.clearInterval(timer);
    };
  }, [endsAt]);
  return endsAt === undefined ? 0 : Math.max(0, Math.ceil((Date.parse(endsAt) - serverNow()) / 1000));
}

const KITCHEN = KITCHENS[0];
/** Farther riders than this are left out of a close look. */
const NEAR_KM = 3.5;

/** The town with the riders of this demo, where the server last heard them. */
function TownPicture({ stage }: { stage: Stage }) {
  const { state, serverNow } = useOpenVisit();
  const { cast, offer, accepted, radiusKm, homes, trail, isBatched } = stage;
  const seconds = useSecondsLeft(offer?.endsAt, serverNow);
  const riders: TownRider[] = (cast?.riders ?? []).map(({ id }, index) => {
    const place = state?.riders.find((one) => one.id === id)?.location;
    const at = cast && place ? pointOf(cast, place) : null;
    const km = at ? straightKm(at, KITCHEN.at) : 0;
    const note =
      offer?.rider === index
        ? `asked, ${seconds} s left`
        : accepted.includes(index)
          ? 'accepted'
          : `${distance(km)} away${radiusKm !== null && km > radiusKm ? ', too far' : ''}`;
    return { id, name: riderName(index), at, note, isFaint: radiusKm === null && km > NEAR_KM };
  });
  const asked = offer ? cast?.riders[offer.rider]?.id : undefined;
  const riding = trail ? cast?.riders[trail.rider]?.id : undefined;
  const view: TownView = {
    look: radiusKm === null ? 'street' : 'above',
    riders,
    pins: [
      { id: 'kitchen', at: KITCHEN.at, name: KITCHEN.name, kind: 'restaurant', colour: KITCHEN.colour },
      ...homes.map(({ at, name }) => ({ id: name, at, name, kind: 'home' as const, colour: 'leaf' })),
    ],
    trails: [
      ...(riding !== undefined && trail
        ? [{ from: riding, goals: trail.goals, colour: isBatched ? 'plum' : 'tomato' }]
        : homes.map(({ at }) => ({ from: KITCHEN.at, goals: [at], colour: isBatched ? 'plum' : 'tomato' }))),
      ...(asked === undefined ? [] : [{ from: asked, goals: [KITCHEN.at], colour: 'tomato' }]),
    ],
    rings:
      radiusKm === null ? [] : [{ middle: KITCHEN.at, km: radiusKm, colour: radiusKm > 5 ? 'tomato' : 'plum', name: `${radiusKm} km` }],
  };
  const label = riders.map(({ name, note }) => `${name}: ${note ?? ''}`).join('. ');
  return (
    <div className="stage">
      <TownMap view={view} label={`Map of the town. ${label}.`} className="stage-map" />
      {isBatched && (
        <p>
          <span className="tag tag-batch">Batched, one trip</span>
        </p>
      )}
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
