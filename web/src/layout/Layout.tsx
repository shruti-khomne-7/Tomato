import { type ReactNode, useEffect, useRef } from 'react';
import { Link } from '../router.js';
import { Tomato } from '../ui/Logo.js';
import { NextStep } from '../visit/NextStep.js';
import { ROLES } from '../visit/roles.js';
import { useVisit } from '../visit/VisitProvider.js';
import './layout.css';

const MORE: { path: string; name: string }[] = [
  { path: '/demos', name: 'Demos' },
  { path: '/proof', name: 'Proof' },
  { path: '/system', name: 'System' },
];

/** The frame every page sits in. The roles appear once a visit is open. */
export function Layout({ path, children }: { path: string; children: ReactNode }) {
  const { visit, isConnected } = useVisit();
  const roles = useRef<HTMLElement>(null);
  // On a phone the tabs scroll sideways. The current one is always in view.
  useEffect(() => {
    roles.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [path]);
  const current = (to: string) => (to === path ? 'page' : undefined);
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="top">
        <div className="top-row">
          <Link className="brand" href="/">
            <Tomato size={36} />
            Tomato
          </Link>
          <nav aria-label="More">
            <ul className="top-more">
              {MORE.map(({ path: to, name }) => (
                <li key={to}>
                  <Link href={to} aria-current={current(to)}>
                    {name}
                  </Link>
                </li>
              ))}
              <li>
                <a href="/docs">API docs</a>
              </li>
            </ul>
          </nav>
        </div>
        {visit && (
          <nav aria-label="Logged in as" className="roles" ref={roles}>
            <ul>
              {ROLES.map(({ path: to, tab }) => (
                <li key={to}>
                  <Link href={to} aria-current={current(to)}>
                    {tab}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </header>
      <p className="offline" role="status">
        {visit && !isConnected && 'Connection lost. This is the last known state. Trying again.'}
      </p>
      <main id="main" tabIndex={-1}>
        <NextStep />
        {children}
      </main>
    </>
  );
}
