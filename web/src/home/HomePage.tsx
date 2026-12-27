import { useEffect, useState } from 'react';
import { Link, navigate } from '../router.js';
import { TownTour } from '../town/TownTour.js';
import { ROLES } from '../visit/roles.js';
import { useVisit } from '../visit/VisitProvider.js';
import './home.css';

const ORDER = '/customer';

export function HomePage() {
  const { visit, enter, leave, hasEnded } = useVisit();
  const [opening, setOpening] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Tomato';
  }, []);

  /** `button` tells which one was pressed, because two of them lead to the customer. */
  const open = async (button: string, path: string) => {
    if (opening !== null) return;
    setOpening(button);
    setProblem(null);
    const result = await enter();
    setOpening(null);
    if (result === null) navigate(path);
    else setProblem(result);
  };

  return (
    <div className="home">
      <TownTour frame="screen" />
      <section className="home-hello">
        <h1>Hot food, and you can watch it come</h1>
        <p>
          Pick a kitchen, order, and follow your rider through the streets. It is a sample town with
          sample accounts, so there is nothing to sign up for.
        </p>
        <div className="home-start">
          <button
            type="button"
            className="button button-main home-order"
            aria-disabled={opening !== null}
            onClick={() => void open('order', ORDER)}
          >
            {opening === 'order' ? 'Opening' : 'Order food'}
          </button>
          <p>
            Short on time? <Link href="/demos">Watch the guided demos</Link> or{' '}
            <Link href="/proof">see the proof</Link>.
          </p>
        </div>
        <p className="notice" role="alert">
          {problem}
        </p>
        {hasEnded && !visit && (
          <p className="notice">Your last visit has ended and was cleared. The next one starts fresh.</p>
        )}
      </section>

      <section className="home-logins" aria-labelledby="logins">
        <div className="home-logins-head">
          <h2 id="logins">{visit ? 'Go on as' : 'Or log in as'}</h2>
          {visit && (
            <button type="button" className="button button-plain" onClick={() => void leave()}>
              End this visit and delete its orders
            </button>
          )}
        </div>
        <ul className="logins">
          {ROLES.map(({ path, name, does, drawing }) => (
            <li key={path}>
              <button
                type="button"
                className="login"
                aria-disabled={opening !== null}
                onClick={() => void open(path, path)}
              >
                {drawing}
                <span className="login-name">{opening === path ? 'Opening' : name}</span>
                <span className="login-does">{does}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
