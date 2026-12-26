import { useEffect } from 'react';
import { describeHealth } from './describeHealth.js';
import './system.css';
import { type HealthState, useHealth } from './useHealth.js';

const clock = new Intl.DateTimeFormat('en-IN', { timeStyle: 'medium' });

function headlineFor(state: HealthState): string {
  if (state.phase === 'checking') return 'Checking the system';
  if (state.phase === 'unreachable') return 'The server is not answering';
  return describeHealth(state.report, state.checkedAt).headline;
}

export function SystemPage() {
  const state = useHealth();
  useEffect(() => {
    document.title = 'System | Tomato Live';
  }, []);

  return (
    <div className="system">
      <div className="system-summary">
        <h1 aria-live="polite">{headlineFor(state)}</h1>
        {state.phase !== 'checking' && (
          <p className="system-checked">Last checked at {clock.format(state.checkedAt)}</p>
        )}
        {state.phase === 'unreachable' && (
          <p>Check your connection. This page tries again every 5 seconds.</p>
        )}
      </div>

      {state.phase === 'answered' && (
        <ul className="system-parts">
          {describeHealth(state.report, state.checkedAt).parts.map((part) => (
            <li key={part.name} className={part.isUp ? 'part' : 'part part-down'}>
              <p className="part-reading">
                <span className="part-figure">{part.figure}</span> <span>{part.unit}</span>
              </p>
              <div>
                <h2>{part.name}</h2>
                <p className="part-purpose">{part.purpose}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
