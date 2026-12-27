import { useEffect, useState } from 'react';
import { Link, navigate } from '../router.js';
import { Scooter } from '../ui/Drawings.js';
import { ROLES } from '../visit/roles.js';
import { useVisit } from '../visit/VisitProvider.js';
import './home.css';

export function HomePage() {
  const { visit, enter, leave, hasEnded } = useVisit();
  const [opening, setOpening] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Tomato';
  }, []);

  const open = async (path: string) => {
    if (opening !== null) return;
    setOpening(path);
    setProblem(null);
    const result = await enter();
    setOpening(null);
    if (result === null) navigate(path);
    else setProblem(result);
  };

  return (
    <div className="page home">
      <section className="home-hello">
        <div>
          <h1>Hot food, the nearest rider, and you can watch it come</h1>
          <p>
            Tomato takes an order from the kitchen to the door. Pick someone to be. No sign-up, no
            password: you get your own sample accounts, and everything you press uses the real API.
          </p>
        </div>
        <div className="home-road" aria-hidden="true">
          <span className="home-scooter">
            <Scooter size={150} />
          </span>
        </div>
      </section>

      <section aria-labelledby="logins">
        <h2 id="logins">{visit ? 'Your order is the same for everyone. Go on as' : 'Log in as'}</h2>
        {hasEnded && !visit && (
          <p className="notice">Your last visit has ended and was cleared. Log in to start a new one.</p>
        )}
        <ul className="logins">
          {ROLES.map(({ path, name, does, drawing }) => (
            <li key={path}>
              <button
                type="button"
                className="login card"
                aria-disabled={opening !== null}
                onClick={() => void open(path)}
              >
                {drawing}
                <span className="login-name">{opening === path ? 'Opening' : name}</span>
                <span className="login-does">{does}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="notice" role="alert">
          {problem}
        </p>
        <div className="home-short">
          <p>Short on time?</p>
          <Link className="button" href="/demos">
            Watch the guided demos
          </Link>
          <Link className="button" href="/proof">
            See the proof
          </Link>
        </div>
        {visit && (
          <button type="button" className="button button-plain" onClick={() => void leave()}>
            End this visit and delete its orders
          </button>
        )}
      </section>
    </div>
  );
}
