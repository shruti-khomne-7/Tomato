import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { mayMove } from './town/choice.js';

const CHANGED = 'tomato:navigate';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

export const usePath = () => useSyncExternalStore(subscribe, () => window.location.pathname);

export function navigate(path: string): void {
  const change = () => {
    // The new page is there when this returns, so the browser can fade from the old one to it.
    flushSync(() => {
      window.history.pushState(null, '', path);
      window.dispatchEvent(new Event(CHANGED));
    });
    window.scrollTo(0, 0);
    // Keyboard and screen reader users continue from the new page, not from the old link.
    document.getElementById('main')?.focus({ preventScroll: true });
  };
  const isPlain = !('startViewTransition' in document) || !mayMove() || path === window.location.pathname;
  if (isPlain) change();
  else {
    // A second change right after the first cancels its fade, which is fine.
    document.startViewTransition(change).ready.catch(() => undefined);
  }
}

/** An ordinary link that changes the page without loading it again, so the visit keeps running. */
export function Link(props: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const onClick = (event: MouseEvent) => {
    const isPlain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (!isPlain) return;
    event.preventDefault();
    navigate(props.href);
  };
  return <a {...props} onClick={onClick} />;
}
