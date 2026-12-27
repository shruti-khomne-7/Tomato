import type { Point } from '../../../../src/modules/demo/town.js';
import {
  type Area,
  type Building,
  COUNTRY_KM,
  HOME,
  type Plan,
  RIVER_KM,
  RIVER_Y,
  STREET_KM,
  type Tree,
} from '../plan.js';
import { BRIDGES, COLUMNS, EDGE_KM, RIVER, ROWS } from '../streets.js';
import type { Vector } from './matrix.js';

export type Colour = readonly [number, number, number];
/** Reads a design token. */
export type Palette = (token: string) => Colour;

/** Numbers for each corner: place, direction of the face, colour, and whether it has windows. */
export const STRIDE = 10;

/** Collects triangles. x is east, y is up, z is south, as WebGL likes it. */
export class Mesh {
  private readonly numbers: number[] = [];

  get data(): Float32Array {
    return new Float32Array(this.numbers);
  }

  triangle(a: Vector, b: Vector, c: Vector, colour: Colour, windows = 0): void {
    const u: Vector = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v: Vector = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const face = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const size = Math.hypot(...face) || 1;
    for (const corner of [a, b, c]) {
      this.numbers.push(...corner, ...face.map((part) => part / size), ...colour, windows);
    }
  }

  quad(a: Vector, b: Vector, c: Vector, d: Vector, colour: Colour, windows = 0): void {
    this.triangle(a, b, c, colour, windows);
    this.triangle(a, c, d, colour, windows);
  }

  /** A flat piece of ground. */
  ground({ x0, y0, x1, y1 }: Area, height: number, colour: Colour): void {
    this.quad([x0, height, -y0], [x1, height, -y0], [x1, height, -y1], [x0, height, -y1], colour);
  }

  /** A box between two heights. The top may be smaller than the bottom. */
  box(area: Area, low: number, high: number, wall: Colour, top: Colour, taper = 0, windows = 0): void {
    const { x0, y0, x1, y1 } = area;
    const [tx, ty] = [((x1 - x0) * taper) / 2, ((y1 - y0) * taper) / 2];
    const base: Vector[] = [[x0, low, -y0], [x1, low, -y0], [x1, low, -y1], [x0, low, -y1]];
    const lid: Vector[] = [
      [x0 + tx, high, -(y0 + ty)],
      [x1 - tx, high, -(y0 + ty)],
      [x1 - tx, high, -(y1 - ty)],
      [x0 + tx, high, -(y1 - ty)],
    ];
    for (let side = 0; side < 4; side += 1) {
      const [a, b, c, d] = [base[side], base[(side + 1) % 4], lid[(side + 1) % 4], lid[side]];
      if (a && b && c && d) this.quad(a, b, c, d, wall, windows);
    }
    const [a, b, c, d] = lid;
    if (a && b && c && d) this.quad(a, b, c, d, top);
  }

  /** A roof with its ridge along the longer side. A hip roof also slopes at the ends. */
  roof({ x0, y0, x1, y1 }: Area, low: number, high: number, isHip: boolean, wall: Colour, colour: Colour): void {
    const over = 0.008;
    const [w, e, s, n] = [x0 - over, x1 + over, -(y0 - over), -(y1 + over)];
    const isLong = x1 - x0 >= y1 - y0;
    const inset = isHip ? Math.min(x1 - x0, y1 - y0) * 0.45 : 0;
    const [mx, mz] = [(w + e) / 2, (s + n) / 2];
    const a: Vector = isLong ? [w + inset, high, mz] : [mx, high, s - inset];
    const b: Vector = isLong ? [e - inset, high, mz] : [mx, high, n + inset];
    const [sw, se, ne, nw]: Vector[] = [[w, low, s], [e, low, s], [e, low, n], [w, low, n]];
    if (!sw || !se || !ne || !nw) return;
    const end = isHip ? colour : wall;
    if (isLong) {
      this.quad(sw, se, b, a, colour);
      this.quad(ne, nw, a, b, colour);
      this.triangle(nw, sw, a, end);
      this.triangle(se, ne, b, end);
    } else {
      this.quad(se, ne, b, a, colour);
      this.quad(nw, sw, a, b, colour);
      this.triangle(sw, se, a, end);
      this.triangle(ne, nw, b, end);
    }
  }

  /** A round thing between two circles. The axis is a line from one end to the other. */
  tube(from: Vector, to: Vector, r0: number, r1: number, colour: Colour, sides = 8, caps = true): void {
    const axis: Vector = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const size = Math.hypot(...axis);
    const n: Vector = [axis[0] / size, axis[1] / size, axis[2] / size];
    const helper: Vector = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u: Vector = [n[1] * helper[2] - n[2] * helper[1], n[2] * helper[0] - n[0] * helper[2], n[0] * helper[1] - n[1] * helper[0]];
    const length = Math.hypot(...u);
    const p: Vector = [u[0] / length, u[1] / length, u[2] / length];
    const q: Vector = [n[1] * p[2] - n[2] * p[1], n[2] * p[0] - n[0] * p[2], n[0] * p[1] - n[1] * p[0]];
    const rim = (centre: Vector, radius: number, index: number): Vector => {
      const angle = (index / sides) * 2 * Math.PI;
      const [c, s] = [Math.cos(angle) * radius, Math.sin(angle) * radius];
      return [centre[0] + p[0] * c + q[0] * s, centre[1] + p[1] * c + q[1] * s, centre[2] + p[2] * c + q[2] * s];
    };
    for (let index = 0; index < sides; index += 1) {
      const [a, b, c, d] = [rim(from, r0, index), rim(from, r0, index + 1), rim(to, r1, index + 1), rim(to, r1, index)];
      if (r1 > 0) this.quad(a, b, c, d, colour);
      else this.triangle(a, b, to, colour);
      if (caps && r1 > 0) this.triangle(to, d, c, colour);
      if (caps) this.triangle(from, b, a, colour);
    }
  }

  ball(centre: Vector, radius: number, colour: Colour, rings = 4, sides = 8, squash = 1): void {
    const spot = (ring: number, side: number): Vector => {
      const [up, round] = [(ring / rings) * Math.PI, (side / sides) * 2 * Math.PI];
      return [
        centre[0] + Math.sin(up) * Math.cos(round) * radius,
        centre[1] + Math.cos(up) * radius * squash,
        centre[2] + Math.sin(up) * Math.sin(round) * radius,
      ];
    };
    for (let ring = 0; ring < rings; ring += 1) {
      for (let side = 0; side < sides; side += 1) {
        const [a, b, c, d] = [spot(ring, side), spot(ring, side + 1), spot(ring + 1, side + 1), spot(ring + 1, side)];
        if (ring > 0) this.triangle(a, b, c, colour);
        if (ring < rings - 1) this.triangle(a, c, d, colour);
      }
    }
  }
}

const darker = ([r, g, b]: Colour, by: number): Colour => [r * by, g * by, b * by];

export function townMesh(plan: Plan, palette: Palette): Float32Array {
  const mesh = new Mesh();
  const street = palette('town-street');
  const edge = COUNTRY_KM + 4;
  const bank = (y0: number, y1: number) => {
    mesh.ground({ x0: -edge, y0, x1: edge, y1 }, 0, street);
  };
  bank(-edge, RIVER_Y - RIVER_KM);
  bank(RIVER_Y + RIVER_KM, edge);
  mesh.ground({ x0: -edge, y0: RIVER_Y - RIVER_KM, x1: edge, y1: RIVER_Y + RIVER_KM }, -0.03, palette('town-water'));
  for (const x of BRIDGES) {
    const deck = { x0: x - STREET_KM, x1: x + STREET_KM, y0: RIVER_Y - RIVER_KM - 0.01, y1: RIVER_Y + RIVER_KM + 0.01 };
    mesh.box(deck, -0.02, 0.004, palette('town-roof-3'), street);
    for (const [x0, x1] of [[deck.x0 - 0.012, deck.x0 + 0.004], [deck.x1 - 0.004, deck.x1 + 0.012]] as const) {
      mesh.box({ ...deck, x0, x1 }, 0, 0.035, palette('town-wall-1'), palette('town-wall-1'));
    }
  }
  // Fields all around, so the town has no hard edge.
  for (const [x0, y0, x1, y1] of [
    [-edge, -edge, -EDGE_KM - STREET_KM, RIVER_Y - RIVER_KM],
    [EDGE_KM + STREET_KM, -edge, edge, RIVER_Y - RIVER_KM],
    [-edge, RIVER_Y + RIVER_KM, -EDGE_KM - STREET_KM, edge],
    [EDGE_KM + STREET_KM, RIVER_Y + RIVER_KM, edge, edge],
    [-EDGE_KM, -edge, EDGE_KM, -EDGE_KM - STREET_KM],
    [-EDGE_KM, EDGE_KM + STREET_KM, EDGE_KM, edge],
  ] as const) {
    mesh.ground({ x0, y0, x1, y1 }, 0.008, palette('town-field'));
  }
  dashes(mesh, palette('town-line'));
  for (const block of plan.blocks) {
    const colour = palette(block.colour);
    mesh.box(block, 0, 0.012, darker(colour, 0.9), colour);
  }
  for (const building of plan.buildings) {
    if (building.landmark?.kind === 'restaurant') restaurant(mesh, building, palette);
    else house(mesh, building, palette);
  }
  for (const one of plan.trees) tree(mesh, one, palette);
  homeGarden(mesh, palette);
  return mesh.data;
}

const FLOOR = 0.012;

/** The broken line in the middle of the inner streets, with a gap at every crossing. */
function dashes(mesh: Mesh, colour: Colour): void {
  const [long, apart, half, gap] = [0.05, 0.1, 0.004, 0.12];
  const inTown = (km: number) => Math.abs(km) < 5.5;
  const line = (lines: readonly number[], paintAt: (from: number, to: number) => void) => {
    for (const [index, start] of lines.entries()) {
      const end = lines[index + 1];
      if (end === undefined || !inTown(start) || !inTown(end) || start === RIVER.south) continue;
      for (let km = start + gap; km + long <= end - gap; km += apart) paintAt(km, km + long);
    }
  };
  for (const x of COLUMNS.filter(inTown)) {
    line(ROWS, (y0, y1) => {
      mesh.ground({ x0: x - half, x1: x + half, y0, y1 }, 0.003, colour);
    });
  }
  for (const y of ROWS.filter(inTown)) {
    line(COLUMNS, (x0, x1) => {
      mesh.ground({ x0, x1, y0: y - half, y1: y + half }, 0.003, colour);
    });
  }
}

function house(mesh: Mesh, building: Building, palette: Palette): void {
  const wall = palette(building.wall);
  const top = palette(building.top);
  const high = FLOOR + building.height;
  if (building.roof === 'flat') {
    mesh.box(building, FLOOR, high, wall, top, 0, 1);
    const { x0, y0, x1, y1 } = building;
    const lip = 0.012;
    // A low wall around the roof, and a water tank on some.
    for (const side of [
      { x0, y0, x1, y1: y0 + lip },
      { x0, y0: y1 - lip, x1, y1 },
      { x0, y0, x1: x0 + lip, y1 },
      { x0: x1 - lip, y0, x1, y1 },
    ]) {
      mesh.box(side, high, high + 0.01, wall, wall);
    }
    if (building.height > 0.16) {
      const [x, y] = [x0 + (x1 - x0) * 0.3, y0 + (y1 - y0) * 0.68];
      mesh.tube([x, high, -y], [x, high + 0.03, -y], 0.02, 0.02, palette('town-roof-2'), 7);
    }
    return;
  }
  mesh.box(building, FLOOR, high, wall, wall, 0, 1);
  const steep = Math.min(building.x1 - building.x0, building.y1 - building.y0) * 0.42;
  mesh.roof(building, high, high + steep, building.roof === 'hip', wall, top);
}

/** Striped awning on the street sides, and a big bowl on the roof that can be seen from far. */
function restaurant(mesh: Mesh, building: Building, palette: Palette): void {
  const colour = palette(building.top);
  const white = palette('white');
  const { x0, y0, x1, y1, height } = building;
  const high = FLOOR + height;
  mesh.box(building, FLOOR, high, palette(building.wall), colour, 0, 1);
  mesh.box({ x0: x0 - 0.006, y0: y0 - 0.006, x1: x1 + 0.006, y1: y1 + 0.006 }, high - 0.012, high + 0.016, colour, colour);
  const stripes = 8;
  for (let index = 0; index < stripes; index += 1) {
    const paint = index % 2 === 0 ? colour : white;
    const [a, b] = [index / stripes, (index + 1) / stripes];
    const [top, low, out] = [0.085, 0.058, 0.05];
    const x = (share: number) => x0 + (x1 - x0) * share;
    const y = (share: number) => y0 + (y1 - y0) * share;
    mesh.quad([x(a), low, -(y1 + out)], [x(a), top, -y1], [x(b), top, -y1], [x(b), low, -(y1 + out)], paint);
    mesh.quad([x(a), low, -(y0 - out)], [x(b), low, -(y0 - out)], [x(b), top, -y0], [x(a), top, -y0], paint);
    mesh.quad([x0 - out, low, -y(a)], [x0, top, -y(a)], [x0, top, -y(b)], [x0 - out, low, -y(b)], paint);
    mesh.quad([x1 + out, low, -y(a)], [x1 + out, low, -y(b)], [x1, top, -y(b)], [x1, top, -y(a)], paint);
  }
  const middle: Point = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
  const on = (up: number): Vector => [middle.x, high + up, -middle.y];
  mesh.tube(on(0), on(0.05), 0.012, 0.012, palette('ink'), 6);
  mesh.tube(on(0.05), on(0.12), 0.045, 0.1, colour, 14);
  mesh.tube(on(0.12), on(0.128), 0.106, 0.106, white, 14);
  mesh.ball(on(0.125), 0.082, palette('town-food'), 5, 12, 0.55);
}

function tree(mesh: Mesh, { x, y, size, colour }: Tree, palette: Palette): void {
  mesh.tube([x, 0, -y], [x, size * 1.1, -y], size * 0.16, size * 0.12, palette('town-trunk'), 5, false);
  mesh.ball([x, size * 1.75, -y], size, palette(colour), 4, 7, 1.12);
}

function homeGarden(mesh: Mesh, palette: Palette): void {
  const { x, y } = HOME;
  for (const [dx, dy] of [[0.36, -0.14], [0.37, -0.22], [0.36, -0.3], [0.15, -0.37]] as const) {
    tree(mesh, { x: x + dx, y: y + dy, size: 0.035, colour: 'town-tree-1' }, palette);
  }
}

/** A rider on a scooter, facing east, about 0.2 km long so it can be seen in the town. */
export function scooterMesh(palette: Palette): Float32Array {
  const mesh = new Mesh();
  const k = 0.001;
  const [red, dark, light, plum] = [palette('tomato'), palette('ink'), palette('card'), palette('plum')];
  const metal = palette('town-roof-3');
  const skin = palette('town-skin');
  const v = (x: number, up: number, side = 0): Vector => [x * k, up * k, side * k];
  const part = (x0: number, x1: number, wide: number, low: number, high: number, colour: Colour, taper = 0, top = colour) => {
    mesh.box({ x0: x0 * k, x1: x1 * k, y0: -wide * k, y1: wide * k }, low * k, high * k, colour, top, taper);
  };
  for (const x of [-62, 66]) {
    mesh.tube(v(x, 21, -7), v(x, 21, 7), 21 * k, 21 * k, dark, 12);
    mesh.tube(v(x, 21, -8), v(x, 21, 8), 9 * k, 9 * k, metal, 8);
  }
  part(-30, 44, 15, 20, 28, dark); // foot board
  part(-84, -18, 18, 28, 58, red, 0.16); // body
  part(-78, -14, 14, 58, 66, dark); // seat
  mesh.quad(v(44, 24, 17), v(44, 24, -17), v(60, 84, -13), v(60, 84, 13), red); // shield, both sides
  mesh.quad(v(44, 24, -17), v(44, 24, 17), v(60, 84, 13), v(60, 84, -13), red);
  mesh.quad(v(52, 24, 17), v(66, 84, 13), v(66, 84, -13), v(52, 24, -17), red);
  mesh.quad(v(44, 24, 17), v(60, 84, 13), v(66, 84, 13), v(52, 24, 17), red);
  mesh.quad(v(44, 24, -17), v(52, 24, -17), v(66, 84, -13), v(60, 84, -13), red);
  part(48, 84, 9, 38, 46, red, 0.2); // mudguard
  mesh.tube(v(62, 82), v(58, 98), 4 * k, 4 * k, dark, 6);
  mesh.tube(v(56, 97, -28), v(56, 97, 28), 3.5 * k, 3.5 * k, dark, 6); // handlebar
  mesh.ball(v(68, 82), 8 * k, light, 4, 8);
  // The box with the food
  part(-104, -52, 28, 66, 116, red, 0, light);
  part(-106, -50, 30, 112, 119, light);
  // The rider
  mesh.tube(v(-26, 72, -9), v(22, 62, -11), 9 * k, 8 * k, dark, 7);
  mesh.tube(v(-26, 72, 9), v(22, 62, 11), 9 * k, 8 * k, dark, 7);
  mesh.tube(v(22, 64, -11), v(16, 30, -11), 8 * k, 6 * k, dark, 7);
  mesh.tube(v(22, 64, 11), v(16, 30, 11), 8 * k, 6 * k, dark, 7);
  mesh.tube(v(-30, 68), v(-14, 118), 17 * k, 15 * k, plum, 9);
  mesh.tube(v(-12, 112, -16), v(52, 98, -24), 6 * k, 5 * k, plum, 6);
  mesh.tube(v(-12, 112, 16), v(52, 98, 24), 6 * k, 5 * k, plum, 6);
  mesh.ball(v(-8, 134), 14 * k, skin, 5, 9);
  mesh.ball(v(-11, 139), 17 * k, light, 5, 10, 0.95);
  mesh.box({ x0: 0.002, x1: 0.009, y0: -0.011, y1: 0.011 }, 0.128, 0.142, dark, dark);
  return mesh.data;
}
