import type { Point } from '../../../../src/modules/demo/town.js';
import { FIELD } from '../gl/matrix.js';
import type { Painter, Picture } from '../Stage.js';
import { type Area, COUNTRY_KM, type Plan, RIVER_KM, RIVER_Y, STREET_KM } from '../plan.js';
import { BRIDGES, EDGE_KM } from '../streets.js';

const SVG = 'http://www.w3.org/2000/svg';
/** The drawing is in units of 10 metres, so its numbers stay short. North is up. */
const UNIT = 100;
const n = (km: number) => (km * UNIT).toFixed(2);
const boxPath = ({ x0, y0, x1, y1 }: Area) => `M${n(x0)} ${n(-y1)}H${n(x1)}V${n(-y0)}H${n(x0)}Z`;
const roundPath = ({ x, y }: Point, r: number) =>
  `M${n(x - r)} ${n(-y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0 ${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0Z`;

function add(parent: Element, name: string, attributes: Record<string, string>): SVGElement {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  parent.append(element);
  return element;
}
const paint = (token: string) => `var(--${token})`;

/** One path for each colour, so a thousand houses are only a handful of elements. */
class Sheets {
  private readonly paths = new Map<string, string[]>();
  put(colour: string, path: string): void {
    const paths = this.paths.get(colour) ?? [];
    paths.push(path);
    this.paths.set(colour, paths);
  }
  into(parent: Element, attributes: Record<string, string> = {}): void {
    for (const [colour, paths] of this.paths) {
      add(parent, 'path', { fill: paint(colour), d: paths.join(''), ...attributes });
    }
  }
}

/** The same town from straight above, as an ordinary drawing that every browser can show. */
export class FlatPainter implements Painter {
  private readonly svg: SVGElement;
  private readonly moving: SVGElement;
  private middle: Point = { x: 0, y: 0 };
  /** Pixels for one km. */
  private scale = 1;
  private size = { width: 1, height: 1 };
  private shift = { x: 0, y: 0 };

  constructor(host: HTMLElement, plan: Plan) {
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.setAttribute('aria-hidden', 'true');
    host.append(this.svg);
    this.town(plan);
    this.moving = add(this.svg, 'g', {});
  }

  draw({ camera, scooters, ribbons, circles, size }: Picture): void {
    const { width, height } = size;
    this.size = size;
    this.middle = camera.target;
    this.shift = camera.shift;
    this.scale = height / (2 * camera.distance * FIELD);
    const units = UNIT / this.scale;
    const left = camera.target.x * UNIT - (width / 2) * (1 + camera.shift.x) * units;
    const top = -camera.target.y * UNIT - (height / 2) * (1 - camera.shift.y) * units;
    this.svg.setAttribute('viewBox', [left, top, width * units, height * units].map((v) => v.toFixed(2)).join(' '));

    this.moving.replaceChildren();
    for (const { middle, km, colour, lineKm } of circles) {
      add(this.moving, 'circle', {
        cx: n(middle.x),
        cy: n(-middle.y),
        r: n(km),
        fill: paint(colour),
        'fill-opacity': '0.1',
        stroke: paint(colour),
        'stroke-width': n(lineKm),
      });
    }
    for (const { points, colour, km, alpha } of ribbons) {
      add(this.moving, 'polyline', {
        points: points.map(({ x, y }) => `${n(x)},${n(-y)}`).join(' '),
        fill: 'none',
        stroke: paint(colour),
        'stroke-opacity': String(alpha),
        'stroke-width': n(km),
        'stroke-linejoin': 'round',
      });
    }
    for (const { point, heading, size: times, alpha } of scooters) {
      const turn = (-heading * 180) / Math.PI;
      const group = add(this.moving, 'g', {
        transform: `translate(${n(point.x)} ${n(-point.y)}) rotate(${turn.toFixed(1)}) scale(${(times * 0.1).toFixed(3)})`,
        opacity: String(alpha),
      });
      add(group, 'ellipse', { rx: '104', ry: '46', fill: paint('white'), 'fill-opacity': '0.75' });
      add(group, 'rect', { x: '-84', y: '-17', width: '166', height: '34', rx: '15', fill: paint('tomato') });
      add(group, 'rect', { x: '52', y: '-30', width: '9', height: '60', rx: '4', fill: paint('ink') });
      add(group, 'rect', { x: '-98', y: '-29', width: '54', height: '58', rx: '5', fill: paint('tomato-deep') });
      add(group, 'ellipse', { cx: '-12', rx: '17', ry: '25', fill: paint('plum') });
      add(group, 'circle', { cx: '-6', r: '17', fill: paint('card'), stroke: paint('ink'), 'stroke-width': '4' });
    }
  }

  place({ x, y }: Point): { x: number; y: number } {
    const { width, height } = this.size;
    return {
      x: (1 + this.shift.x) / 2 + ((x - this.middle.x) * this.scale) / width,
      y: (1 - this.shift.y) / 2 - ((y - this.middle.y) * this.scale) / height,
    };
  }

  stop(): void {
    this.svg.remove();
  }

  private town(plan: Plan): void {
    const far = COUNTRY_KM + 4;
    const ground = new Sheets();
    ground.put('town-field', boxPath({ x0: -far, y0: -far, x1: far, y1: far }));
    ground.into(this.svg);
    const streets = new Sheets();
    const end = EDGE_KM + STREET_KM;
    streets.put('town-street', boxPath({ x0: -end, y0: -end, x1: end, y1: end }));
    streets.into(this.svg);
    const water = new Sheets();
    water.put('town-water', boxPath({ x0: -far, y0: RIVER_Y - RIVER_KM, x1: far, y1: RIVER_Y + RIVER_KM }));
    water.into(this.svg);
    const land = new Sheets();
    for (const x of BRIDGES) {
      const across = { y0: RIVER_Y - RIVER_KM - 0.01, y1: RIVER_Y + RIVER_KM + 0.01 };
      land.put('town-wall-1', boxPath({ x0: x - STREET_KM - 0.015, x1: x + STREET_KM + 0.015, ...across }));
    }
    for (const block of plan.blocks) land.put(block.colour, boxPath(block));
    land.into(this.svg);
    const decks = new Sheets();
    for (const x of BRIDGES) {
      decks.put('town-street', boxPath({ x0: x - STREET_KM, x1: x + STREET_KM, y0: RIVER_Y - RIVER_KM - 0.01, y1: RIVER_Y + RIVER_KM + 0.01 }));
    }
    decks.into(this.svg);
    const roofs = new Sheets();
    const shades = new Sheets();
    for (const house of plan.buildings) {
      const colour = house.landmark || house.roof !== 'flat' ? house.top : house.wall;
      roofs.put(colour, boxPath(house));
      if (house.roof === 'flat') continue;
      // The side of the roof away from the sun.
      const isLong = house.x1 - house.x0 >= house.y1 - house.y0;
      shades.put(
        'ink',
        boxPath(isLong ? { ...house, y0: (house.y0 + house.y1) / 2 } : { ...house, x0: (house.x0 + house.x1) / 2 }),
      );
    }
    roofs.into(this.svg, { stroke: paint('town-roof-2'), 'stroke-width': '0.8' });
    shades.into(this.svg, { 'fill-opacity': '0.1' });
    const trees = new Sheets();
    for (const tree of plan.trees) trees.put(tree.colour, roundPath(tree, tree.size));
    trees.into(this.svg);
    for (const { landmark, x0, y0, x1, y1 } of plan.buildings) {
      if (landmark?.kind !== 'restaurant') continue;
      const middle = { cx: n((x0 + x1) / 2), cy: n(-(y0 + y1) / 2) };
      add(this.svg, 'circle', { ...middle, r: n(0.095), fill: paint('white') });
      add(this.svg, 'circle', { ...middle, r: n(0.07), fill: paint('town-food') });
    }
  }
}
