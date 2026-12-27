import { type RefObject, useEffect, useRef, useState } from 'react';
import type { TownKind } from './choice.js';
import { openStage } from './openStage.js';
import type { Stage } from './Stage.js';

/** Opens a stage in an element, keeps it at the right size, and rests while nobody sees it. */
export function useStage(
  host: RefObject<HTMLElement | null>,
  kind: TownKind,
  onDrawn: (stage: Stage) => void,
): Stage | null {
  const [stage, setStage] = useState<Stage | null>(null);
  const drawn = useRef(onDrawn);
  useEffect(() => {
    drawn.current = onDrawn;
  });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let isGone = false;
    let opened: Stage | null = null;
    void openStage(element, kind, (now) => {
      drawn.current(now);
    }).then((next) => {
      if (isGone) next?.stop();
      else {
        opened = next;
        setStage(next);
      }
    });
    const sizes = new ResizeObserver(() => opened?.resize());
    sizes.observe(element);
    const sight = new IntersectionObserver(([entry]) => {
      opened?.setVisible(entry?.isIntersecting ?? true);
    });
    sight.observe(element);
    return () => {
      isGone = true;
      sizes.disconnect();
      sight.disconnect();
      opened?.stop();
      setStage(null);
    };
  }, [host, kind]);

  useEffect(() => {
    if (!stage) return;
    const lean = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      stage.leanTowards((event.clientX / window.innerWidth) * 2 - 1, 1 - (event.clientY / window.innerHeight) * 2);
    };
    window.addEventListener('pointermove', lean, { passive: true });
    return () => {
      window.removeEventListener('pointermove', lean);
    };
  }, [stage]);
  return stage;
}
