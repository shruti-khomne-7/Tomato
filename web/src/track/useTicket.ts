import { useEffect, useState } from 'react';
import { readTicket, type Ticket, writeTicket } from './ticket.js';

/** The ticket in the address bar, so reloading or sharing the page keeps the same order. */
export function useTicket(): [Ticket | null, (ticket: Ticket) => void] {
  const [ticket, setTicket] = useState(() => readTicket(window.location.hash));

  useEffect(() => {
    const onChange = () => {
      setTicket(readTicket(window.location.hash));
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  return [
    ticket,
    (next) => {
      window.history.replaceState(null, '', writeTicket(next));
      setTicket(next);
    },
  ];
}
