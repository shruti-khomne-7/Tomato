import { giveUp3d, isChosen, mayMove, type TownKind } from './choice.js';
import type { Colour } from './gl/mesh.js';
import { townPlan } from './plan.js';
import { type Painter, Stage } from './Stage.js';

/** Reads the design tokens once. The 3D town needs them as numbers. */
function paletteFrom(element: Element): (token: string) => Colour {
  const style = getComputedStyle(element);
  const known = new Map<string, Colour>();
  return (token) => {
    let colour = known.get(token);
    if (!colour) {
      const written = style.getPropertyValue(`--${token}`).trim();
      // The build shortens #ffffff to #fff.
      const hex = written.length === 4 ? written.replace(/[^#]/g, '$&$&') : written;
      const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
      colour = [r, g, b];
      known.set(token, colour);
    }
    return colour;
  };
}

const MOST_PIXELS = 2_600_000;
/** Slower than this for a while, and the flat town is the better one. */
const SLOW_MS = 70;

/** Puts a town into an element. The 3D code is only loaded when it is needed. */
export async function openStage(
  host: HTMLElement,
  kind: TownKind,
  onDrawn: (stage: Stage) => void,
): Promise<Stage | null> {
  const size = () => ({ width: host.clientWidth, height: host.clientHeight });
  if (kind === 'flat') {
    const { FlatPainter } = await import('./flat/FlatPainter.js');
    const painter: Painter = new FlatPainter(host, townPlan());
    return new Stage({ painter, isFlat: true, mayMove: mayMove(), size, onDrawn });
  }

  const { TownPainter } = await import('./gl/TownPainter.js');
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  try {
    const town = new TownPainter(canvas, townPlan(), paletteFrom(host));
    host.append(canvas);
    canvas.addEventListener('webglcontextlost', () => {
      if (canvas.isConnected) giveUp3d('missing');
    });
    const painter: Painter = {
      draw: (picture) => {
        const { width, height } = picture.size;
        const sharp = Math.min(2, window.devicePixelRatio, Math.sqrt(MOST_PIXELS / Math.max(1, width * height)));
        const [w, h] = [Math.max(1, Math.round(width * sharp)), Math.max(1, Math.round(height * sharp))];
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        town.draw(picture);
      },
      place: (point, height) => town.place(point, height),
      stop: () => {
        canvas.remove();
        town.stop();
      },
    };
    let isSlow = false;
    return new Stage({
      painter,
      isFlat: false,
      mayMove: mayMove(),
      size,
      onDrawn: (stage) => {
        onDrawn(stage);
        const { pauses } = stage;
        if (isSlow || isChosen() || pauses.length < 30) return;
        isSlow = ([...pauses].sort((a, b) => a - b)[15] ?? 0) > SLOW_MS;
        if (isSlow) giveUp3d('slow');
      },
    });
  } catch {
    giveUp3d('missing');
    return null;
  }
}
