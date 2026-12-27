import { useCallback, useEffect, useRef, useState } from 'react';
import type { Point } from '../../../src/modules/demo/town.js';
import type { Cast } from '../../../src/modules/demo/visits.schema.js';
import { standingAt } from '../visit/fleet.js';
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
  cast: Cast | null;
  offer: { rider: number; endsAt: string } | null;
  /** The riders who said yes. */
  accepted: number[];
  /** The circle around the restaurant in which riders are asked, or null for a closer look. */
  radiusKm: number | null;
  homes: { at: Point; name: string }[];
  /** A rider's way over the stops still to come. */
  trail: { rider: number; goals: Point[] } | null;
  isBatched: boolean;
  talk: Talk[];
}

export interface Director {
  openScene: (riders: Point[], capacity: number) => Promise<Scene>;
  say: (text: string) => void;
  check: (text: string, isRight: boolean) => void;
  show: (changes: Partial<Stage>) => void;
}

const EMPTY: Stage = {
  cast: null,
  offer: null,
  accepted: [],
  radiusKm: null,
  homes: [],
  trail: null,
  isBatched: false,
  talk: [],
};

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
          onSpots: () => undefined,
        });
        scene.current = opened;
        setStage((now) => ({ ...now, cast: opened.cast }));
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
