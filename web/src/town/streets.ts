import type { Point } from '../../../src/modules/demo/town.js';

/** Our own town. Streets run along these lines, in km from the first restaurant. */
export const COLUMNS = [
  -9.6, -8.3, -7.1, -6, -5, -4.2, -3.5, -2.9, -2.3, -1.7, -1.1, -0.55, 0, 0.6, 1.2, 1.75, 2.35, 2.95,
  3.6, 4.3, 5.1, 6, 7.1, 8.3, 9.6,
] as const;
export const ROWS = [
  -9.6, -8.3, -7.1, -6, -5.1, -4.3, -3.6, -3, -2.4, -1.8, -1.2, -0.6, 0, 0.5, 1, 1.5, 1.95, 2.5, 3.1,
  3.8, 4.6, 5.5, 6.6, 8, 9.6,
] as const;
/** The river flows between these two rows. Only some streets cross it. */
export const RIVER = { south: 1, north: 1.5 } as const;
export const BRIDGES: readonly number[] = [-8.3, -6, -4.2, -2.3, 0.6, 2.35, 4.3, 7.1, 9.6];
export const EDGE_KM = 9.6;

/** A crossing, as an index into COLUMNS and ROWS. */
interface Crossing {
  column: number;
  row: number;
}
/** A point on a street, and the crossings at both ends of its block. */
interface OnStreet {
  point: Point;
  ends: [Crossing, Crossing];
}

const EPSILON = 1e-6;
const at = ({ column, row }: Crossing): Point => ({ x: COLUMNS[column] ?? 0, y: ROWS[row] ?? 0 });
const idOf = ({ column, row }: Crossing) => column * ROWS.length + row;
const between = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Which block of a line a value lies in: the index of its lower end. */
function blockOf(lines: readonly number[], value: number): number {
  const after = lines.findIndex((line) => line > value + EPSILON);
  return clamp((after === -1 ? lines.length : after) - 1, 0, lines.length - 2);
}

const RIVER_BLOCK = ROWS.indexOf(RIVER.south);
const isOpen = (column: number, row: number) =>
  row !== RIVER_BLOCK || BRIDGES.includes(COLUMNS[column] ?? NaN);

/** Up and down first, then across, so the same choice is made from everywhere along a route. */
function neighbours({ column, row }: Crossing): Crossing[] {
  const found: Crossing[] = [];
  if (row + 1 < ROWS.length && isOpen(column, row)) found.push({ column, row: row + 1 });
  if (row > 0 && isOpen(column, row - 1)) found.push({ column, row: row - 1 });
  if (column + 1 < COLUMNS.length) found.push({ column: column + 1, row });
  if (column > 0) found.push({ column: column - 1, row });
  return found;
}

/** The nearest point on a street. Riders are always drawn on one. */
export function onStreet(wanted: Point): OnStreet {
  const x = clamp(wanted.x, -EDGE_KM, EDGE_KM);
  const y = clamp(wanted.y, -EDGE_KM, EDGE_KM);
  const column = blockOf(COLUMNS, x);
  const row = blockOf(ROWS, y);
  const options: OnStreet[] = [];
  for (const c of [column, column + 1]) {
    if (!isOpen(c, row)) continue;
    const point = { x: COLUMNS[c] ?? 0, y };
    options.push({ point, ends: [{ column: c, row }, { column: c, row: row + 1 }] });
  }
  for (const r of [row, row + 1]) {
    const point = { x, y: ROWS[r] ?? 0 };
    options.push({ point, ends: [{ column, row: r }, { column: column + 1, row: r }] });
  }
  return options.reduce((best, one) =>
    between(one.point, { x, y }) < between(best.point, { x, y }) - EPSILON ? one : best,
  );
}

/** The way from every crossing to one goal, in km. Kept, because riders ask again all the time. */
const fields = new Map<string, Float64Array>();
const MAX_FIELDS = 64;

function wayTo(goal: OnStreet): Float64Array {
  const key = `${goal.point.x.toFixed(4)},${goal.point.y.toFixed(4)}`;
  const known = fields.get(key);
  if (known) return known;
  const km = new Float64Array(COLUMNS.length * ROWS.length).fill(Infinity);
  const queue: Crossing[] = [];
  for (const end of goal.ends) {
    km[idOf(end)] = between(at(end), goal.point);
    queue.push(end);
  }
  for (let here = queue.shift(); here; here = queue.shift()) {
    for (const next of neighbours(here)) {
      const way = (km[idOf(here)] ?? Infinity) + between(at(here), at(next));
      if (way < (km[idOf(next)] ?? Infinity) - EPSILON) {
        km[idOf(next)] = way;
        queue.push(next);
      }
    }
  }
  if (fields.size >= MAX_FIELDS) fields.clear();
  fields.set(key, km);
  return km;
}

const shareBlock = (a: OnStreet, b: OnStreet) => {
  const ids = b.ends.map(idOf);
  return a.ends.every((end) => ids.includes(idOf(end)));
};
/** Two streets meet at a crossing, and a point there belongs to both. */
const touches = (point: Point, { ends }: OnStreet, goal: Point) => {
  const [a, b] = ends.map(at);
  if (!a || !b) return false;
  const isOn = (p: Point) => Math.abs(between(a, p) + between(p, b) - between(a, b)) < EPSILON;
  return isOn(point) && isOn(goal);
};

/**
 * The shortest way along the streets, as the corners to pass. From any point on it, the rest of
 * the way is the same, so a rider and their drawn route never disagree.
 */
export function route(from: Point, to: Point): Point[] {
  const start = onStreet(from);
  const goal = onStreet(to);
  if (shareBlock(start, goal) || touches(start.point, goal, goal.point)) {
    return tidy([start.point, goal.point]);
  }
  const km = wayTo(goal);
  const left = (crossing: Crossing) => km[idOf(crossing)] ?? Infinity;
  const [a, b] = start.ends;
  let here = between(at(b), start.point) + left(b) < between(at(a), start.point) + left(a) - EPSILON ? b : a;
  const points = [start.point, at(here)];
  while (Math.abs(left(here) - between(at(here), goal.point)) > EPSILON || !goal.ends.some((end) => idOf(end) === idOf(here))) {
    const next = neighbours(here).find(
      (one) => Math.abs(left(one) + between(at(one), at(here)) - left(here)) < EPSILON,
    );
    if (!next) break;
    here = next;
    points.push(at(here));
  }
  return tidy([...points, goal.point]);
}

/** Drops points that are not corners. */
function tidy(points: Point[]): Point[] {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept.at(-1);
    if (last && between(last, point) < EPSILON) continue;
    const before = kept.at(-2);
    const isStraight =
      before &&
      last &&
      ((Math.abs(before.x - last.x) < EPSILON && Math.abs(last.x - point.x) < EPSILON) ||
        (Math.abs(before.y - last.y) < EPSILON && Math.abs(last.y - point.y) < EPSILON));
    if (isStraight) kept.pop();
    kept.push(point);
  }
  return kept;
}

export function lengthOf(path: Point[]): number {
  return path.reduce((sum, point, index) => sum + between(point, path[index - 1] ?? point), 0);
}

export const roadKm = (from: Point, to: Point) => lengthOf(route(from, to));

/** The place this many km along a path, and the rest of the path from there. */
export function follow(path: Point[], km: number): { point: Point; rest: Point[] } {
  let left = km;
  for (const [index, corner] of path.entries()) {
    const next = path[index + 1];
    if (!next) break;
    const block = between(corner, next);
    if (left < block) {
      const share = left / block;
      const point = {
        x: corner.x + (next.x - corner.x) * share,
        y: corner.y + (next.y - corner.y) * share,
      };
      return { point, rest: [point, ...path.slice(index + 1)] };
    }
    left -= block;
  }
  const point = path.at(-1) ?? { x: 0, y: 0 };
  return { point, rest: [point] };
}
