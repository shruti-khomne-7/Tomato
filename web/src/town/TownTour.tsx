import { useEffect, useRef, useState } from 'react';
import type { Point } from '../../../src/modules/demo/town.js';
import { useTownKind } from './choice.js';
import { useStage } from './useStage.js';
import './town.css';

/** Round the river, over two bridges and past all three restaurants. */
const TOUR: Point[] = [
  { x: 0, y: 0 },
  { x: 0.6, y: 0 },
  { x: 0.6, y: 1.5 },
  { x: 2.35, y: 1.5 },
  { x: 2.35, y: -0.6 },
  { x: 1.2, y: -0.6 },
  { x: 1.2, y: -1.2 },
  { x: -0.55, y: -1.2 },
  { x: -0.55, y: 0 },
  { x: -1.7, y: 0 },
  { x: -1.7, y: 0.5 },
  { x: -2.3, y: 0.5 },
  { x: -2.3, y: 1.5 },
  { x: 0.6, y: 1.5 },
  { x: 0.6, y: 0.5 },
  { x: 0, y: 0.5 },
  { x: 0, y: 0 },
];
const nothing = () => undefined;

/** The town behind the first screen, with one rider on their way. Only for the eye. */
export function TownTour() {
  const kind = useTownKind();
  const picture = useRef<HTMLDivElement>(null);
  const stage = useStage(picture, kind, nothing);
  const [isWide, setIsWide] = useState(() => window.innerWidth > 900);
  useEffect(() => {
    const look = () => {
      setIsWide(window.innerWidth > 900);
    };
    window.addEventListener('resize', look);
    return () => {
      window.removeEventListener('resize', look);
    };
  }, []);
  useEffect(() => {
    // On a wide screen the words are on the left, so the rider is on the right.
    const shift = isWide ? { x: 0.38, y: 0.06 } : { x: 0.1, y: 0.6 };
    stage?.showTour({ path: TOUR, distance: isWide ? 3.1 : 4.4, shift });
  }, [stage, isWide]);
  return (
    <div className="town town-tour" aria-hidden="true">
      <div className="town-picture" ref={picture} data-kind={stage ? kind : 'opening'} />
    </div>
  );
}
