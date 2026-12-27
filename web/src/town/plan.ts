import { type Point, RESTAURANTS_AT } from '../../../src/modules/demo/town.js';
import { BRIDGES, COLUMNS, EDGE_KM, RIVER, ROWS } from './streets.js';

/** Where the sample customer lives, at a street corner north of the river. */
export const HOME: Point = { x: 1.2, y: 1.95 };

export const STREET_KM = 0.085; // half the width
export const RIVER_KM = 0.115; // half the width
export const RIVER_Y = (RIVER.south + RIVER.north) / 2;
const PAVEMENT_KM = 0.025;
/** Fields and trees reach this far, for wide screens that see past the last street. */
export const COUNTRY_KM = 22;

export interface Area {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** Colours are the names of design tokens, so both the 3D and the flat town use the same ones. */
export interface Building extends Area {
  height: number;
  roof: 'flat' | 'gable' | 'hip';
  wall: string;
  top: string;
  /** Set for the restaurants and the home, which are drawn with more care. */
  landmark?: { kind: 'restaurant' | 'home'; index: number };
}
export interface Tree extends Point {
  size: number;
  colour: string;
}
export interface Plan {
  blocks: (Area & { colour: string })[];
  buildings: Building[];
  trees: Tree[];
}

const WALLS = ['town-wall-1', 'town-wall-2', 'town-wall-3', 'town-wall-4'];
const ROOFS = ['town-roof-1', 'town-roof-1', 'town-roof-2', 'town-roof-3', 'town-roof-3', 'town-roof-4'];
const TREES = ['town-tree-1', 'town-tree-2', 'town-tree-3'];
/** The south-west corners of the blocks without houses. */
const PARKS: Point[] = [
  { x: -1.1, y: -0.6 },
  { x: 0.6, y: 0.5 },
  { x: 1.75, y: 1.95 },
  { x: -2.9, y: 1.5 },
  { x: 2.95, y: -1.8 },
  { x: -3.5, y: -1.8 },
];

/** The same numbers every time, so everybody sees the same town. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Restaurants and the home stand right at their corner, on the block to the south-east. */
function landmarkAt({ x, y }: Point, size: number): Area {
  const gap = STREET_KM + PAVEMENT_KM;
  return { x0: x + gap, y0: y - gap - size, x1: x + gap + size, y1: y - gap };
}
const RESTAURANT_KM = 0.27;
const HOME_KM = 0.22;

const overlaps = (a: Area, b: Area, gap = 0.015) =>
  a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;

function draw(): Plan {
  const next = numbers(20261227);
  const pick = (from: string[]) => from[Math.floor(next() * from.length)] ?? '';
  const landmarks: Building[] = [
    ...RESTAURANTS_AT.map(
      (point, index): Building => ({
        ...landmarkAt(point, RESTAURANT_KM),
        height: 0.17,
        roof: 'flat',
        wall: 'town-wall-1',
        top: `town-shop-${index + 1}`,
        landmark: { kind: 'restaurant', index },
      }),
    ),
    {
      ...landmarkAt(HOME, HOME_KM),
      height: 0.11,
      roof: 'gable',
      wall: 'white',
      top: 'leaf',
      landmark: { kind: 'home', index: 0 },
    },
  ];
  const plan: Plan = { blocks: [], buildings: [...landmarks], trees: [] };

  for (const [column, west] of COLUMNS.entries()) {
    for (const [row, south] of ROWS.entries()) {
      const east = COLUMNS[column + 1];
      const north = ROWS[row + 1];
      if (east === undefined || north === undefined || south === RIVER.south) continue;
      const block: Area = {
        x0: west + STREET_KM,
        y0: south + STREET_KM,
        x1: east - STREET_KM,
        y1: north - STREET_KM,
      };
      const fromCentre = Math.hypot((west + east) / 2, (south + north) / 2);
      const isPark = PARKS.some(({ x, y }) => x === west && y === south);
      const isField = fromCentre > 5.6 && next() < 0.75;
      plan.blocks.push({
        ...block,
        colour: isPark ? 'town-park' : isField ? 'town-field' : 'town-block',
      });

      const width = block.x1 - block.x0;
      const depth = block.y1 - block.y0;
      if (isPark || isField) {
        const count = Math.round(width * depth * (isPark ? 130 : 6));
        for (let index = 0; index < count; index += 1) {
          plan.trees.push({
            x: block.x0 + 0.04 + next() * (width - 0.08),
            y: block.y0 + 0.04 + next() * (depth - 0.08),
            size: 0.035 + next() * 0.03,
            colour: pick(TREES),
          });
        }
        continue;
      }

      const across = Math.max(1, Math.round(width / 0.21));
      const along = Math.max(1, Math.round(depth / 0.21));
      const isTall = Math.max(0, 1 - fromCentre / 3.6);
      for (let i = 0; i < across; i += 1) {
        for (let j = 0; j < along; j += 1) {
          const lot: Area = {
            x0: block.x0 + PAVEMENT_KM + ((width - 2 * PAVEMENT_KM) * i) / across,
            x1: block.x0 + PAVEMENT_KM + ((width - 2 * PAVEMENT_KM) * (i + 1)) / across,
            y0: block.y0 + PAVEMENT_KM + ((depth - 2 * PAVEMENT_KM) * j) / along,
            y1: block.y0 + PAVEMENT_KM + ((depth - 2 * PAVEMENT_KM) * (j + 1)) / along,
          };
          const [cut, more, tallness, shape] = [next(), next(), next(), next()];
          const house: Building = {
            x0: lot.x0 + 0.012 + cut * 0.02,
            x1: lot.x1 - 0.012 - more * 0.02,
            y0: lot.y0 + 0.012 + more * 0.02,
            y1: lot.y1 - 0.012 - cut * 0.02,
            height: 0.07 + tallness * 0.07 + isTall * tallness ** 3 * 0.2,
            roof: 'flat',
            wall: pick(WALLS),
            top: pick(ROOFS),
          };
          if (house.height < 0.15) house.roof = shape < 0.45 ? 'gable' : shape < 0.7 ? 'hip' : 'flat';
          const isInside = i > 0 && j > 0 && i < across - 1 && j < along - 1;
          const isTaken = landmarks.some((one) => overlaps(house, one));
          if (isTaken) continue;
          if (isInside || next() < 0.08 + fromCentre * 0.05) {
            plan.trees.push({
              x: (lot.x0 + lot.x1) / 2,
              y: (lot.y0 + lot.y1) / 2,
              size: 0.04 + cut * 0.03,
              colour: pick(TREES),
            });
          } else plan.buildings.push(house);
        }
      }
    }
  }
  // Trees along the river, between the bridges.
  for (let x = -EDGE_KM; x < EDGE_KM; x += 0.17) {
    if (BRIDGES.some((bridge) => Math.abs(bridge - x) < 0.13)) continue;
    for (const side of [-1, 1]) {
      if (next() < 0.25) continue;
      plan.trees.push({
        x: x + next() * 0.05,
        y: RIVER_Y + side * (RIVER_KM + 0.025),
        size: 0.032 + next() * 0.016,
        colour: pick(TREES),
      });
    }
  }
  // The country around the town.
  for (let index = 0; index < 900; index += 1) {
    const [x, y] = [(next() * 2 - 1) * COUNTRY_KM, (next() * 2 - 1) * COUNTRY_KM];
    if (Math.max(Math.abs(x), Math.abs(y)) < EDGE_KM + 0.3 || Math.abs(y - RIVER_Y) < 0.3) continue;
    plan.trees.push({ x, y, size: 0.05 + next() * 0.05, colour: pick(TREES) });
  }
  return plan;
}

let drawn: Plan | null = null;
export const townPlan = (): Plan => (drawn ??= draw());
