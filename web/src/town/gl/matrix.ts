import type { Point } from '../../../../src/modules/demo/town.js';

/** Column by column, the way WebGL reads it. */
export type Matrix = Float32Array;
/** East, up, south. */
export type Vector = readonly [number, number, number];

export interface Camera {
  target: Point;
  /** Km from the eye to the target. */
  distance: number;
  /** Radians. 0 looks north. */
  turn: number;
  /** Radians above the ground. */
  pitch: number;
  /** Moves the target away from the middle, in shares of half the picture. */
  shift: { x: number; y: number };
}

export const FIELD = Math.tan((28 * Math.PI) / 360);

const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vector): Vector => {
  const size = Math.hypot(...a);
  return [a[0] / size, a[1] / size, a[2] / size];
};

export function multiply(a: Matrix, b: Matrix): Matrix {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += (a[k * 4 + row] ?? 0) * (b[column * 4 + k] ?? 0);
      out[column * 4 + row] = sum;
    }
  }
  return out;
}

function look(eye: Vector, target: Vector, up: Vector): Matrix {
  const back = unit([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const right = unit(cross(up, back));
  const top = cross(back, right);
  return new Float32Array([
    right[0], top[0], back[0], 0,
    right[1], top[1], back[1], 0,
    right[2], top[2], back[2], 0,
    -dot(right, eye), -dot(top, eye), -dot(back, eye), 1,
  ]);
}

export function viewOf(camera: Camera, aspect: number): Matrix {
  const { target, distance, turn, pitch, shift } = camera;
  const middle: Vector = [target.x, 0, -target.y];
  const eye: Vector = [
    middle[0] - Math.sin(turn) * Math.cos(pitch) * distance,
    Math.sin(pitch) * distance,
    middle[2] + Math.cos(turn) * Math.cos(pitch) * distance,
  ];
  const near = Math.max(0.05, distance * 0.08);
  const far = distance * 4 + 12;
  const projection = new Float32Array([
    1 / (FIELD * aspect), 0, 0, 0,
    0, 1 / FIELD, 0, 0,
    -shift.x, -shift.y, (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ]);
  return multiply(projection, look(eye, middle, [0, 1, 0]));
}

export const SUN_DEPTH_KM = 12;
/** From the sun, straight onto a square of the town. For the shadows. */
export function sunView(sun: Vector, middle: Point, halfKm: number): Matrix {
  const target: Vector = [middle.x, 0, -middle.y];
  const eye: Vector = [target[0] + sun[0] * 6, sun[1] * 6, target[2] + sun[2] * 6];
  const size = 1 / halfKm;
  const projection = new Float32Array([
    size, 0, 0, 0,
    0, size, 0, 0,
    0, 0, -2 / SUN_DEPTH_KM, 0,
    0, 0, -1, 1,
  ]);
  return multiply(projection, look(eye, target, [0, 1, 0]));
}

/** Where a place is on the picture, from -1 to 1 both ways, up being positive. */
export function toPicture(view: Matrix, { x, y }: Point, height = 0): { x: number; y: number } {
  const get = (row: number) =>
    (view[row] ?? 0) * x + (view[4 + row] ?? 0) * height - (view[8 + row] ?? 0) * y + (view[12 + row] ?? 0);
  const w = get(3);
  return { x: get(0) / w, y: get(1) / w };
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The closest camera from this direction that shows every point inside the margins (pixels). */
export function fit(
  points: Point[],
  from: { turn: number; pitch: number },
  size: { width: number; height: number },
  margins: Margins,
  closestKm: number,
): Camera {
  const { width, height } = size;
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  let target = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
  };
  const wide = Math.max(0.2, 1 - (margins.left + margins.right) / width);
  const high = Math.max(0.2, 1 - (margins.top + margins.bottom) / height);
  const shift = { x: (margins.left - margins.right) / width, y: (margins.bottom - margins.top) / height };
  const cameraAt = (distance: number): Camera => ({ target, distance, ...from, shift });
  const box = (distance: number) => {
    const view = viewOf({ ...cameraAt(distance), shift: { x: 0, y: 0 } }, width / height);
    const seen = points.map((point) => toPicture(view, point));
    const [left, right] = [Math.min(...seen.map(({ x }) => x)), Math.max(...seen.map(({ x }) => x))];
    const [low, top] = [Math.min(...seen.map(({ y }) => y)), Math.max(...seen.map(({ y }) => y))];
    return { across: (right - left) / 2, tall: (top - low) / 2, x: (left + right) / 2, y: (top + low) / 2 };
  };
  let distance = 6;
  for (let round = 0; round < 6; round += 1) {
    let [near, far] = [closestKm, 90];
    for (let step = 0; step < 18; step += 1) {
      distance = (near + far) / 2;
      const { across, tall } = box(distance);
      if (across > wide || tall > high) near = distance;
      else far = distance;
    }
    distance = far;
    const off = box(distance);
    const right = off.x * distance * FIELD * (width / height);
    const up = (off.y * distance * FIELD) / Math.sin(from.pitch);
    target = {
      x: target.x + right * Math.cos(from.turn) + up * Math.sin(from.turn),
      y: target.y - right * Math.sin(from.turn) + up * Math.cos(from.turn),
    };
  }
  return cameraAt(distance);
}
