import type { ReactNode } from 'react';
import './layout.css';

interface Props {
  page: 'track' | 'system';
  children: ReactNode;
}

/** The frame every page sits in. */
export function Layout({ page, children }: Props) {
  const current = (name: Props['page']) => (name === page ? 'page' : undefined);
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="masthead">
        <a className="masthead-name" href="/">
          Tomato Live
        </a>
        <nav aria-label="Main">
          <ul className="masthead-links">
            <li>
              <a href="/" aria-current={current('track')}>
                Track
              </a>
            </li>
            <li>
              <a href="/system" aria-current={current('system')}>
                System
              </a>
            </li>
            <li>
              <a href="/docs">API docs</a>
            </li>
          </ul>
        </nav>
      </header>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </>
  );
}
