import type { Cast } from '../../../src/modules/demo/visits.schema.js';
import type { Spot } from './fleet.js';

export interface SavedVisit {
  key: string;
  cast: Cast;
  spots: Spot[];
}

/** The number changes with the shape, so what an older version saved is never read. */
const NAME = 'tomato.visit.2';
/** Used alone when the browser does not allow storage. */
let inMemory: string | null = null;

/** Shared by all tabs, so the customer can be open in one and a rider in another. */
export function readVisit(): SavedVisit | null {
  let text = inMemory;
  try {
    text = window.localStorage.getItem(NAME);
  } catch {
    // Private windows may refuse. This tab then keeps its own copy.
  }
  return text === null ? null : (JSON.parse(text) as SavedVisit);
}

export function writeVisit(visit: SavedVisit | null): void {
  inMemory = visit && JSON.stringify(visit);
  try {
    if (inMemory === null) window.localStorage.removeItem(NAME);
    else window.localStorage.setItem(NAME, inMemory);
  } catch {
    // The copy in memory still works.
  }
}

export function onVisitChange(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === NAME || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
  };
}
