import { useSyncExternalStore } from 'react';

export type TownKind = '3d' | 'flat';

const NAME = 'tomato.town';
const CHANGED = 'tomato:town';
const REDUCED = '(prefers-reduced-motion: reduce)';
/** Set when this device turned out to be too slow, or has no WebGL. Until the page is loaded again. */
let isWeak = false;
let isWithoutWebgl = false;

export const mayMove = () => !window.matchMedia(REDUCED).matches;

function saved(): TownKind | null {
  try {
    const kind = window.localStorage.getItem(NAME);
    return kind === '3d' || kind === 'flat' ? kind : null;
  } catch {
    return null; // Private windows may refuse. The device then decides.
  }
}

interface Device extends Navigator {
  deviceMemory?: number;
  connection?: { saveData?: boolean };
}

function best(): TownKind {
  if (isWithoutWebgl) return 'flat';
  const chosen = saved();
  if (chosen) return chosen;
  const { hardwareConcurrency, deviceMemory = 8, connection } = navigator as Device;
  const isSmall = hardwareConcurrency <= 2 || deviceMemory <= 2 || connection?.saveData === true;
  return isWeak || isSmall || !mayMove() ? 'flat' : '3d';
}

const tell = () => window.dispatchEvent(new Event(CHANGED));

export function chooseTown(kind: TownKind): void {
  try {
    window.localStorage.setItem(NAME, kind);
  } catch {
    // The choice then lasts as long as the page.
  }
  isWeak = kind === 'flat';
  tell();
}

/** The 3D town does not work here. A choice the visitor made is only overruled without WebGL. */
export function giveUp3d(reason: 'slow' | 'missing'): void {
  if (reason === 'missing') isWithoutWebgl = true;
  isWeak = true;
  tell();
}
export const isChosen = () => saved() !== null;
export const canChoose = () => !isWithoutWebgl;

function subscribe(onChange: () => void): () => void {
  const motion = window.matchMedia(REDUCED);
  motion.addEventListener('change', onChange);
  window.addEventListener(CHANGED, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    motion.removeEventListener('change', onChange);
    window.removeEventListener(CHANGED, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export const useTownKind = () => useSyncExternalStore(subscribe, best);
