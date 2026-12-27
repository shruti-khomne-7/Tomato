import { useCallback, useEffect, useRef, useState } from 'react';
import { standingAt } from '../visit/fleet.js';
import { Scene, SceneStopped } from '../visit/scene.js';
import { useOpenVisit } from '../visit/VisitProvider.js';
import type { Exchange, Prover } from './proofs.js';

export interface Result {
  text: string;
  isRight: boolean;
}

/** Runs one proof and collects its requests, answers and results. */
export function useProof(run: (prover: Prover) => Promise<void>) {
  const { visit } = useOpenVisit();
  const { key } = visit;
  const [isRunning, setIsRunning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const scene = useRef<Scene | null>(null);
  const isGone = useRef(false);

  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
      scene.current?.stop();
    };
  }, []);

  const start = useCallback(async () => {
    setIsRunning(true);
    setNote('Creating sample users');
    setExchanges([]);
    setResults([]);
    const add = (result: Result) => {
      setResults((now) => [...now, result]);
    };
    try {
      await run({
        key,
        openScene: async (riders, capacity) => {
          const spots = riders.map(standingAt);
          const opened = await Scene.open(key, { spots, capacity, onSpots: () => undefined });
          scene.current = opened;
          if (isGone.current) opened.stop();
          return opened;
        },
        tell: setNote,
        show: (exchange) => {
          setExchanges((now) => [...now, exchange]);
        },
        check: (text, isRight) => {
          add({ text, isRight });
        },
      });
    } catch (error) {
      if (error instanceof SceneStopped) return;
      add({ text: error instanceof Error ? error.message : String(error), isRight: false });
    } finally {
      scene.current?.stop();
    }
    setNote(null);
    setIsRunning(false);
  }, [key, run]);

  return { isRunning, note, exchanges, results, start };
}
