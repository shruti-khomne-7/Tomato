import type { ReactNode } from 'react';
import './layout.css';

/** The frame every page sits in. Links are added here as their pages are built. */
export function Layout({ children }: { children: ReactNode }) {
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
              <a href="/" aria-current="page">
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
