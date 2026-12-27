import { type CSSProperties, useCallback, useEffect, useRef } from 'react';
import type { Point } from '../../../src/modules/demo/town.js';
import { canChoose, chooseTown, useTownKind } from './choice.js';
import type { Stage, TownView } from './Stage.js';
import { useStage } from './useStage.js';
import './town.css';

interface Name {
  id: string;
  text: string;
  note?: string | undefined;
  kind: 'rider' | 'restaurant' | 'home' | 'ring';
  colour?: string | undefined;
}

const GAP = 6;
/** How high above the ground a name hangs, in km. */
const HEIGHT = { rider: 0.17, restaurant: 0.36, home: 0.2, ring: 0 };

/**
 * The sample town with its riders. Every position comes from the caller, who has it from the
 * server. `label` says the same in words, for people who cannot see the picture.
 */
export function TownMap({ view, label, className = '' }: { view: TownView; label: string; className?: string }) {
  const kind = useTownKind();
  const picture = useRef<HTMLDivElement>(null);
  const names = useRef(new Map<string, HTMLElement>());

  const list: Name[] = [
    ...view.riders.flatMap(({ id, name, note, at }) =>
      at ? [{ id, text: name, note, kind: 'rider' as const }] : [],
    ),
    ...view.pins.map(({ id, name, kind: what, colour }) => ({ id, text: name, kind: what, colour })),
    ...view.rings.map(({ name, colour }, index) => ({
      id: `ring-${index}`,
      text: name,
      kind: 'ring' as const,
      colour,
    })),
  ];

  /** Puts every name at its place. One that would cover another moves, or steps back. */
  const placeNames = useCallback(
    (stage: Stage) => {
      const box = picture.current;
      if (!box) return;
      const taken: { x0: number; y0: number; x1: number; y1: number }[] = [];
      const block = (x: number, y: number, wide: number, tall: number) => {
        taken.push({ x0: x - wide / 2, y0: y - tall / 2, x1: x + wide / 2, y1: y + tall / 2 });
      };
      // No name lies on a rider, or on the button in the corner.
      for (const { id } of view.riders) {
        const at = stage.rideOf(id)?.point;
        if (!at) continue;
        const { x, y } = stage.place(at, 0.06 * stage.times);
        block(x, y, 34, 24);
      }
      block(box.clientWidth - 50, box.clientHeight - 26, 100, 48);
      const put = (id: string, at: Point | undefined, height: number) => {
        const element = names.current.get(id);
        if (!element) return;
        element.classList.toggle('town-name-off', !at);
        if (!at) return;
        const { x, y } = stage.place(at, height);
        const [wide, tall] = [element.offsetWidth, element.offsetHeight];
        const inside = (left: number, top: number) => ({
          x0: Math.min(box.clientWidth - wide - GAP, Math.max(GAP, left)),
          y0: Math.min(box.clientHeight - tall - GAP, Math.max(GAP, top)),
        });
        const options = [
          inside(x - wide / 2, y - tall - GAP),
          inside(x + 26, y - tall / 2 + 10),
          inside(x - wide - 26, y - tall / 2 + 10),
          inside(x - wide / 2, y + 44),
          inside(x - wide - 26, y - tall - 14),
          inside(x + 26, y - tall - 14),
          inside(x - wide / 2, y - 2 * tall - 2 * GAP),
          inside(x - wide / 2, y + 44 + tall + GAP),
        ].map((corner) => ({ ...corner, x1: corner.x0 + wide, y1: corner.y0 + tall }));
        const free = options.find((one) =>
          taken.every((other) => one.x1 + 3 < other.x0 || other.x1 + 3 < one.x0 || one.y1 + 3 < other.y0 || other.y1 + 3 < one.y0),
        );
        element.classList.toggle('town-name-off', !free);
        if (!free) return;
        taken.push(free);
        element.style.transform = `translate(${free.x0.toFixed(1)}px, ${free.y0.toFixed(1)}px)`;
      };
      const riders = () => {
        for (const { id } of view.riders) put(id, stage.rideOf(id)?.point, HEIGHT.rider * stage.times);
      };
      const pins = () => {
        for (const { id, at, kind: what } of view.pins) put(id, at, HEIGHT[what]);
      };
      // Whoever comes first gets the best place. From far above, houses are too small to be known
      // without their name right beside them.
      for (const step of view.look === 'above' ? [pins, riders] : [riders, pins]) step();
      for (const [index, { middle, km }] of view.rings.entries()) {
        put(`ring-${index}`, { x: middle.x, y: middle.y + km }, HEIGHT.ring);
      }
    },
    [view],
  );

  const stage = useStage(picture, kind, placeNames);
  useEffect(() => {
    stage?.show(view);
  }, [stage, view]);

  return (
    <div className={`town town-${view.look} ${className}`}>
      <div className="town-picture" ref={picture} data-kind={stage ? kind : 'opening'} />
      <div className="town-names" aria-hidden="true">
        {list.map(({ id, text, note, kind: what, colour }) => (
          <span
            key={id}
            ref={(element) => {
              if (element) names.current.set(id, element);
              else names.current.delete(id);
            }}
            className={`town-name town-name-${what} town-name-off`}
            style={colour === undefined ? undefined : ({ '--own': `var(--${colour})` } as CSSProperties)}
          >
            {text}
            {note !== undefined && <small>{note}</small>}
          </span>
        ))}
      </div>
      <p className="sr-only">{label}</p>
      {canChoose() && (
        <button
          type="button"
          className="town-choice"
          onClick={() => {
            chooseTown(kind === '3d' ? 'flat' : '3d');
          }}
        >
          {kind === '3d' ? 'Flat map' : '3D map'}
        </button>
      )}
    </div>
  );
}
