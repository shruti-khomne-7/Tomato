import { useCallback, useEffect, useRef, useState } from 'react';
import type { Point } from '../../../src/modules/demo/town.js';
import { type Spot, standingAt } from '../visit/fleet.js';
import { Scene, SceneStopped } from '../visit/scene.js';
import { useOpenVisit } from '../visit/VisitProvider.js';

export interface Line {
  text: string;
  /** A check that came true or not. Undefined for something that only happened. */
  isRight?: boolean;
}

export interface Talk {
  question: string;
  answer: string;
  facts: string;
}

/** What a demo shows. The stage draws it, the lines tell it. */
export interface Stage {
  spots: Spot[];
  offer: { rider: number; endsAt: string } | null;
  accepted: number | null;
  isBatched: boolean;
  talk: Talk[];
}

export interface Director {
  openScene: (riders: Point[], capacity: number) => Promise<Scene>;
  say: (text: string) => void;
  check: (text: string, isRight: boolean) => void;
  show: (changes: Partial<Stage>) => void;
}

const EMPTY: Stage = { spots: [], offer: null, accepted: null, isBatched: false, talk: [] };

export type Phase = 'ready' | 'running' | 'done' | 'failed';

/** Runs one guided demo and collects what it says and shows. */
export function useDemo(run: (director: Director) => Promise<void>) {
  const { visit } = useOpenVisit();
  const { key } = visit;
  const [phase, setPhase] = useState<Phase>('ready');
  const [lines, setLines] = useState<Line[]>([]);
  const [stage, setStage] = useState<Stage>(EMPTY);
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
    setPhase('running');
    setLines([]);
    setStage(EMPTY);
    const checks: boolean[] = [];
    const director: Director = {
      openScene: async (riders, capacity) => {
        const spots = riders.map(standingAt);
        const opened = await Scene.open(key, {
          spots,
          capacity,
          onSpots: (next) => {
            setStage((now) => ({ ...now, spots: next }));
          },
        });
        scene.current = opened;
        if (isGone.current) opened.stop();
        return opened;
      },
      say: (text) => {
        setLines((now) => [...now, { text }]);
      },
      check: (text, isRight) => {
        checks.push(isRight);
        setLines((now) => [...now, { text, isRight }]);
      },
      show: (changes) => {
        setStage((now) => ({ ...now, ...changes }));
      },
    };
    try {
      await run(director);
      setPhase(checks.every(Boolean) ? 'done' : 'failed');
    } catch (error) {
      if (error instanceof SceneStopped) return;
      const text = error instanceof Error ? error.message : String(error);
      setLines((now) => [...now, { text, isRight: false }]);
      setPhase('failed');
    } finally {
      scene.current?.stop();
    }
  }, [key, run]);

  return { phase, lines, stage, start };
}
