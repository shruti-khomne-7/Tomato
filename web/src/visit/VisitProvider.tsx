import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Cast, VisitOrder, VisitState } from '../../../src/modules/demo/visits.schema.js';
import { call } from '../api.js';
import { Fleet, type Spot, START_SPOTS } from './fleet.js';
import { playOrder } from './playOrder.js';
import { onVisitChange, readVisit, type SavedVisit, writeVisit } from './storage.js';

const POLL_MS = 1_500;

interface VisitValue {
  visit: SavedVisit | null;
  /** The orders of the sample customer, newest first. Null until the first answer. */
  orders: VisitOrder[] | null;
  state: VisitState | null;
  isConnected: boolean;
  /** Set when the server ended the visit while this page was open. */
  hasEnded: boolean;
  fleet: Fleet | null;
  /** The order that is being played by itself, if any. */
  playing: string | null;
  play: (orderId: string) => void;
  stopPlaying: () => void;
  /** Starts a visit when there is none. Resolves to a problem, or null. */
  enter: () => Promise<string | null>;
  leave: () => Promise<void>;
  refresh: () => Promise<void>;
  /** The server's clock, for countdowns. */
  serverNow: () => number;
}

const VisitContext = createContext<VisitValue | null>(null);

export function useVisit(): VisitValue {
  const value = useContext(VisitContext);
  if (!value) throw new Error('useVisit needs a VisitProvider around it');
  return value;
}

/** For screens that are only shown while a visit is open. */
export function useOpenVisit() {
  const value = useVisit();
  if (!value.visit || !value.fleet) throw new Error('This screen needs an open visit');
  return { ...value, visit: value.visit, fleet: value.fleet };
}

export function VisitProvider({ children }: { children: ReactNode }) {
  const [visit, setVisit] = useState(readVisit);
  const [state, setState] = useState<VisitState | null>(null);
  const [isConnected, setIsConnected] = useState(true);
  const [hasEnded, setHasEnded] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const clockOffset = useRef(0);
  const playingNow = useRef<string | null>(null);
  const key = visit?.key ?? null;

  const save = useCallback((next: SavedVisit | null) => {
    writeVisit(next);
    setVisit(next);
  }, []);
  useEffect(
    () =>
      onVisitChange(() => {
        const now = readVisit();
        setVisit(now);
        // Ended in another tab. This one goes back to the logins instead of starting a new visit.
        if (!now) setHasEnded(true);
      }),
    [],
  );

  const stopPlaying = useCallback(() => {
    playingNow.current = null;
    setPlaying(null);
  }, []);

  const refresh = useCallback(async () => {
    if (key === null) return;
    const reply = await call<VisitState>('GET', '/api/demo/visit', { token: key });
    if (readVisit()?.key !== key) return; // another visit started meanwhile
    if (reply.status === 404) {
      stopPlaying();
      setState(null);
      setHasEnded(true);
      save(null);
      return;
    }
    setIsConnected(reply.ok);
    if (reply.ok && reply.body) {
      clockOffset.current = Date.parse(reply.body.now) - Date.now();
      setState(reply.body);
    }
  }, [key, save, stopPlaying]);

  useEffect(() => {
    if (key === null) return;
    let timer: number | undefined;
    let isActive = true;
    const loop = async () => {
      if (!document.hidden) await refresh();
      if (isActive) timer = window.setTimeout(() => void loop(), POLL_MS);
    };
    void loop();
    return () => {
      isActive = false;
      window.clearTimeout(timer);
    };
  }, [key, refresh]);

  // One fleet per visit. The spots are shared with other tabs through storage.
  const cast: Cast | null = visit?.cast ?? null;
  const castId = cast?.customer.id;
  const fleet = useMemo(() => {
    const saved = readVisit();
    if (castId === undefined || !saved) return null;
    return new Fleet(saved.cast, {
      read: () => readVisit()?.spots ?? [],
      write: (spots: Spot[]) => {
        const now = readVisit();
        if (now?.cast.customer.id === castId) save({ ...now, spots });
      },
    });
  }, [castId, save]);
  useEffect(() => {
    fleet?.start();
    return () => {
      fleet?.stop();
    };
  }, [fleet]);

  const startVisit = useCallback(async () => {
    if (readVisit()) return null;
    const reply = await call<{ key: string; cast: Cast }>('POST', '/api/demo/visits');
    if (!reply.ok || !reply.body) {
      if (reply.status === 404) return 'Sample logins are switched off on this server.';
      if (reply.status === 429) return `Many people are visiting right now. ${reply.problem ?? ''}`;
      return reply.problem;
    }
    setState(null);
    setHasEnded(false);
    setIsConnected(true);
    save({ ...reply.body, spots: START_SPOTS });
    return null;
  }, [save]);

  /** Pressing twice, or on two pages at once, still starts one visit. */
  const entering = useRef<Promise<string | null> | null>(null);
  const enter = useCallback(() => {
    entering.current ??= startVisit().finally(() => {
      entering.current = null;
    });
    return entering.current;
  }, [startVisit]);

  const leave = useCallback(async () => {
    stopPlaying();
    save(null);
    setState(null);
    if (key !== null) await call('DELETE', '/api/demo/visit', { token: key });
  }, [key, save, stopPlaying]);

  const play = useCallback(
    (orderId: string) => {
      const saved = readVisit();
      if (!saved || !fleet) return;
      playingNow.current = orderId;
      setPlaying(orderId);
      const isStopped = () => playingNow.current !== orderId;
      void playOrder({ key: saved.key, cast: saved.cast, fleet, orderId, isStopped }).then(() => {
        if (!isStopped()) stopPlaying();
      });
    },
    [fleet, stopPlaying],
  );

  const orders =
    state && cast ? state.orders.filter((order) => order.customer_id === cast.customer.id) : null;
  const value: VisitValue = {
    visit,
    orders,
    state,
    isConnected,
    hasEnded,
    fleet,
    playing,
    play,
    stopPlaying,
    enter,
    leave,
    refresh,
    serverNow: () => Date.now() + clockOffset.current,
  };
  return <VisitContext value={value}>{children}</VisitContext>;
}
