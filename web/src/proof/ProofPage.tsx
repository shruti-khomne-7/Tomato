import { useEffect, useState } from 'react';
import type { RushState } from '../../../src/modules/demo/visits.schema.js';
import { call } from '../api.js';
import { Link } from '../router.js';
import { hasRush, rememberRush } from '../visit/storage.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import {
  badPayments,
  type Exchange,
  fullRider,
  illegalChange,
  type Prover,
  sameOrderTwice,
  silentRider,
  twoAcceptAtOnce,
  wrongLogins,
  wrongPeople,
} from './proofs.js';
import { type Result, useProof } from './useProof.js';
import './proof.css';

interface Proof {
  title: string;
  about: string;
  run: (prover: Prover) => Promise<void>;
}

const PROOFS: Proof[] = [
  {
    title: 'The same order twice creates one order',
    about: 'Two identical requests with one Idempotency-Key.',
    run: sameOrderTwice,
  },
  {
    title: 'An illegal status change is refused',
    about: 'The restaurant tries to skip a step.',
    run: illegalChange,
  },
  {
    title: 'Forged, old and repeated payments',
    about: 'Refused, refused, and no change. The secret stays on the server.',
    run: badPayments,
  },
  {
    title: 'Wrong role, missing token',
    about: 'Both are refused, in the same error format.',
    run: wrongPeople,
  },
  {
    title: 'Two riders accept one order at the same moment',
    about: 'Only one wins. Takes 35 seconds, until both hold an offer.',
    run: twoAcceptAtOnce,
  },
  {
    title: 'A full rider gets no third order',
    about: 'This rider can carry two. Takes 15 seconds.',
    run: fullRider,
  },
  {
    title: 'A silent rider goes offline',
    about: 'No ping for 60 seconds means no offers. Takes 70 seconds.',
    run: silentRider,
  },
  {
    title: 'Too many wrong logins',
    about: 'Eleven guesses at one password.',
    run: wrongLogins,
  },
];

export function ProofPage() {
  useEffect(() => {
    document.title = 'Proof | Tomato';
  }, []);
  return (
    <div className="page proof">
      <header>
        <h1>Proof</h1>
        <p>
          Each button sends real requests to this server and shows what came back, word for word. You can
          run several at once.
        </p>
      </header>
      <RushCard />
      <div className="proofs">
        {PROOFS.map((proof) => (
          <ProofCard key={proof.title} proof={proof} />
        ))}
      </div>
      <Coverage />
    </div>
  );
}

function ProofCard({ proof }: { proof: Proof }) {
  const { isRunning, note, exchanges, results, start } = useProof(proof.run);
  const hasRun = results.length > 0 && !isRunning;
  return (
    <section className="card proof-card" aria-label={proof.title}>
      <h2>{proof.title}</h2>
      <p className="soft">{proof.about}</p>
      <button
        type="button"
        className="button"
        aria-disabled={isRunning}
        onClick={() => {
          if (!isRunning) void start();
        }}
      >
        {isRunning ? 'Running' : hasRun ? 'Run it again' : 'Prove it'}
      </button>
      <p className="soft proof-note" role="status">
        {note}
      </p>
      <Results results={results} />
      {exchanges.length > 0 && (
        <ol className="exchanges" aria-label="Requests and answers">
          {exchanges.map((exchange, index) => (
            <li key={index}>
              <ExchangeView exchange={exchange} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function Results({ results }: { results: Result[] }) {
  return (
    <ul className="results" aria-live="polite">
      {results.map(({ text, isRight }) => (
        <li key={text}>
          <span className={isRight ? 'tag tag-done' : 'tag tag-late'}>{isRight ? 'Checked' : 'Wrong'}</span>
          <span>{text}</span>
        </li>
      ))}
    </ul>
  );
}

function ExchangeView({ exchange }: { exchange: Exchange }) {
  const { method, path, who, headers, body, status, answer } = exchange;
  return (
    <details>
      <summary>
        <span className="exchange-status">{status}</span> {who}: {method}{' '}
        {path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => `${id.slice(0, 4)}…`)}
      </summary>
      <h3>Request</h3>
      <pre tabIndex={0}>
        {`${method} ${path}\n`}
        {Object.entries(headers ?? {}).map(([name, value]) => `${name}: ${value}\n`)}
        {body !== undefined && JSON.stringify(body, null, 2)}
      </pre>
      <h3>Answer, {status}</h3>
      <pre tabIndex={0}>{JSON.stringify(answer, null, 2)}</pre>
    </details>
  );
}

const RUSH_POLL_MS = 700;

function RushCard() {
  const { visit } = useOpenVisit();
  const token = visit.key;
  const [rush, setRush] = useState<RushState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const isRunning = rush?.phase === 'running';

  // Also picks up a rush that was started before the page was opened.
  useEffect(() => {
    let isActive = true;
    const look = async () => {
      const reply = await call<RushState>('GET', '/api/demo/visit/rush', { token });
      if (isActive && reply.ok) setRush(reply.body);
    };
    if (hasRush(token)) void look();
    if (!isRunning) return () => void (isActive = false);
    const timer = window.setInterval(() => void look(), RUSH_POLL_MS);
    return () => {
      isActive = false;
      window.clearInterval(timer);
    };
  }, [token, isRunning]);

  const start = async () => {
    if (isRunning) return;
    setProblem(null);
    const reply = await call<RushState>('POST', '/api/demo/visit/rush', { token });
    if (reply.ok) {
      rememberRush(token);
      setRush(reply.body);
    } else
      setProblem(
        reply.status === 429 ? 'Other visitors run a rush right now. Try again in a minute.' : reply.problem,
      );
  };

  return (
    <section className="card rush" aria-labelledby="rush-title">
      <div className="demo-head">
        <div>
          <h2 id="rush-title">A small rush: 10 riders, 30 orders</h2>
          <p className="soft">Counted in the database while it happens. Takes about 20 seconds.</p>
        </div>
        <button
          type="button"
          className="button button-main"
          aria-disabled={isRunning}
          onClick={() => void start()}
        >
          {isRunning ? 'Running' : rush ? 'Run it again' : 'Start the rush'}
        </button>
      </div>
      <p className="notice" role="alert">
        {problem}
      </p>
      {rush && (
        <>
          <div className="rush-dots" aria-hidden="true">
            {Array.from({ length: rush.orders }, (_, index) => (
              <span
                key={index}
                data-is={index < rush.delivered ? 'delivered' : index < rush.placed ? 'placed' : 'none'}
              />
            ))}
          </div>
          <dl className="rush-counts">
            <Count name="Delivered" value={`${rush.delivered} of ${rush.orders}`} />
            <Count name="Double assignments" value={rush.double_assignments} />
            <Count name="Riders over capacity" value={rush.riders_over_capacity} />
            <Count name="Seconds" value={rush.seconds} />
          </dl>
          <p role="status">
            {rush.phase === 'done' && (
              <span className="tag tag-done">Everything delivered, by one rider each</span>
            )}
            {rush.phase === 'failed' && <span className="tag tag-late">Not everything was delivered</span>}
          </p>
        </>
      )}
    </section>
  );
}

function Count({ name, value }: { name: string; value: string | number }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
}

const COVERAGE: { id: string; what: string; where: { text: string; path: string }[] }[] = [
  { id: 'M1', what: 'Logins, roles, one error format', where: [{ text: 'Wrong role, missing token, on this page', path: '/proof' }] },
  {
    id: 'M2',
    what: 'Order steps, and no duplicate orders',
    where: [
      { text: 'Restaurant', path: '/restaurant' },
      { text: 'Same order twice, on this page', path: '/proof' },
    ],
  },
  {
    id: 'M3',
    what: 'Rider positions, offline after 60 seconds',
    where: [
      { text: 'Rider 1', path: '/rider/1' },
      { text: 'Silent rider, on this page', path: '/proof' },
    ],
  },
  {
    id: 'M4',
    what: 'Nearest rider, 30 seconds, never two riders',
    where: [
      { text: 'Guided demo', path: '/demos' },
      { text: 'The rush, on this page', path: '/proof' },
    ],
  },
  { id: 'M5', what: 'Live tracking with an ETA', where: [{ text: 'Customer', path: '/customer' }] },
  {
    id: 'M6',
    what: 'Signed payments',
    where: [
      { text: 'Pay as the customer', path: '/customer' },
      { text: 'Forged payments, on this page', path: '/proof' },
    ],
  },
  {
    id: 'M7',
    what: 'Support from real data, reasons for delays',
    where: [
      { text: 'Guided demo', path: '/demos' },
      { text: 'Ask support, as the customer', path: '/customer' },
      { text: 'Operations', path: '/operations' },
    ],
  },
  { id: 'Bonus', what: 'Two orders on one trip', where: [{ text: 'Guided demo', path: '/demos' }] },
  { id: 'Bonus', what: 'Rate limits', where: [{ text: 'Too many wrong logins, on this page', path: '/proof' }] },
];

function Coverage() {
  return (
    <section className="card coverage" aria-labelledby="coverage-title">
      <h2 id="coverage-title">What the brief asks for, and where to see it</h2>
      <ul>
        {COVERAGE.map(({ id, what, where }) => (
          <li key={what}>
            <strong>{id}</strong>
            <span>{what}</span>
            <span>
              {where.map(({ text, path }, index) => (
                <span key={text}>
                  {index > 0 && ', '}
                  <Link href={path}>{text}</Link>
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
      <p>
        Every endpoint is described in the <a href="/docs">API docs</a>.
      </p>
    </section>
  );
}
