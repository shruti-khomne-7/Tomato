import type { Point } from '../../../src/modules/demo/town.js';
import { type Camera, FIELD, fit, type Margins } from './gl/matrix.js';
import type { Circle, PaintedScooter, Ribbon } from './gl/TownPainter.js';
import { EDGE_KM, follow, lengthOf, onStreet, route } from './streets.js';

export interface Picture {
  camera: Camera;
  scooters: PaintedScooter[];
  ribbons: Ribbon[];
  circles: Circle[];
  mist: [number, number];
  size: { width: number; height: number };
}
/** Draws the town, in 3D or flat. */
export interface Painter {
  draw: (picture: Picture) => void;
  /** Where a place is, in shares of the picture from the top left. */
  place: (point: Point, height: number) => { x: number; y: number };
  stop: () => void;
}

export interface TownRider {
  id: string;
  name: string;
  /** From the rider's latest ping. Null before the first one. */
  at: Point | null;
  note?: string;
  isFaint?: boolean;
}
export interface Trail {
  /** The rider it belongs to, or a fixed start. */
  from: string | Point;
  /** The stops still to come. What follows the first one is drawn faintly. */
  goals: Point[];
  colour: string;
}
export interface Pin {
  id: string;
  at: Point;
  name: string;
  kind: 'restaurant' | 'home';
  colour?: string;
}
export interface Ring {
  middle: Point;
  km: number;
  colour: string;
  name: string;
}
export interface TownView {
  riders: TownRider[];
  trails: Trail[];
  pins: Pin[];
  rings: Ring[];
  look: 'street' | 'above';
  /** What must be in the picture besides the riders on their way. */
  focus?: Point[];
}
/** The first screen: one rider goes round and round, and the picture follows. */
export interface Tour {
  path: Point[];
  distance: number;
  shift: { x: number; y: number };
}

const LOOKS = {
  street: { turn: 0.32, pitch: 0.92 },
  above: { turn: 0, pitch: 1.2 },
};
const TOUR_LOOK = { turn: 0.62, pitch: 0.66 };
const TOUR_KM_PER_SECOND = 0.2;
const STRAIGHT_DOWN = 1.55;
/** A rider who jumps this far was moved, and did not ride. */
const JUMP_KM = 2.5;
const SCOOTER_KM = 0.19;
const SMALLEST_SCOOTER = 38;
const MARGINS: Margins = { top: 76, right: 64, bottom: 40, left: 64 };
const PHONE_MARGINS: Margins = { top: 70, right: 24, bottom: 40, left: 24 };
const PHONE_WIDTH = 480;

/** One rider between two pings. They cover the way along the streets, not through the houses. */
class Ride {
  private path: Point[];
  private km = 0;
  private startedAt = 0;
  private lasts = 1;
  private heardAt = 0;
  target: Point;
  point: Point;
  heading = 0.5;
  private wanted = 0.5;

  constructor(at: Point) {
    this.target = onStreet(at).point;
    this.point = this.target;
    this.path = [this.target];
  }

  goTo(at: Point, now: number, mayMove: boolean): void {
    const target = onStreet(at).point;
    if (Math.hypot(target.x - this.target.x, target.y - this.target.y) < 0.001) return;
    const way = route(this.point, target);
    const km = lengthOf(way);
    const pause = Math.min(2_400, Math.max(900, now - this.heardAt));
    this.heardAt = now;
    this.target = target;
    if (!mayMove || km > JUMP_KM) {
      this.path = [target];
      this.point = target;
      const [a, b] = way.slice(-2);
      if (a && b && km <= JUMP_KM) this.heading = this.wanted = Math.atan2(b.y - a.y, b.x - a.x);
      return;
    }
    this.path = way;
    this.km = km;
    this.startedAt = now;
    this.lasts = pause * 1.08; // a little slower than the pings, so there is no stop between two
  }

  /** True while there is something to see. */
  move(now: number, passed: number): boolean {
    let isMoving = false;
    if (this.path.length > 1) {
      const share = Math.min(1, (now - this.startedAt) / this.lasts);
      const { point, rest } = follow(this.path, this.km * share);
      const next = rest[1];
      if (next) this.wanted = Math.atan2(next.y - point.y, next.x - point.x);
      this.point = point;
      isMoving = share < 1;
      if (!isMoving) this.path = [this.target];
    }
    const off = Math.atan2(Math.sin(this.wanted - this.heading), Math.cos(this.wanted - this.heading));
    if (Math.abs(off) > 0.01) {
      this.heading += off * Math.min(1, passed / 110);
      isMoving = true;
    }
    return isMoving;
  }

  /** From here to the last ping, along the streets. */
  get rest(): Point[] {
    return route(this.point, this.target);
  }
}

interface Options {
  painter: Painter;
  isFlat: boolean;
  mayMove: boolean;
  size: () => { width: number; height: number };
  /** Called after every picture, to put the names in their places. */
  onDrawn: (stage: Stage) => void;
}

/** Keeps the picture up to date. It only works while something moves. */
export class Stage {
  private view: TownView | null = null;
  private tour: Tour | null = null;
  private readonly rides = new Map<string, Ride>();
  private camera: Camera | null = null;
  private goal: Camera | null = null;
  private lean = { x: 0, y: 0 };
  private leanTo = { x: 0, y: 0 };
  private frame = 0;
  private last = 0;
  private isVisible = true;
  /** How long the latest pictures took to come, for weak phones. */
  readonly pauses: number[] = [];
  /** How many times larger than in the town the scooters are drawn, so they can be seen from far. */
  times = 1;

  constructor(private readonly options: Options) {}

  show(view: TownView): void {
    this.view = view;
    const now = performance.now();
    const known = new Set<string>();
    for (const { id, at } of view.riders) {
      if (!at) continue;
      known.add(id);
      const ride = this.rides.get(id);
      if (ride) ride.goTo(at, now, this.options.mayMove);
      else this.rides.set(id, new Ride(at));
    }
    for (const id of this.rides.keys()) if (!known.has(id)) this.rides.delete(id);
    this.aim();
    this.wake();
  }

  showTour(tour: Tour): void {
    this.tour = tour;
    this.camera = null;
    this.wake();
  }

  /** The picture has another size now. */
  resize(): void {
    this.aim();
    if (this.goal) this.camera = this.goal;
    this.wake();
  }

  leanTowards(x: number, y: number): void {
    if (!this.options.mayMove || this.options.isFlat) return;
    this.leanTo = { x, y };
    this.wake();
  }

  setVisible(isVisible: boolean): void {
    this.isVisible = isVisible;
    if (isVisible) this.wake();
  }

  stop(): void {
    this.isVisible = false;
    cancelAnimationFrame(this.frame);
    this.options.painter.stop();
  }

  rideOf(id: string): Ride | undefined {
    return this.rides.get(id);
  }

  place(point: Point, height: number): { x: number; y: number } {
    const { width, height: tall } = this.options.size();
    const { x, y } = this.options.painter.place(point, height);
    return { x: x * width, y: y * tall };
  }

  private wake(): void {
    if (this.frame !== 0 || !this.isVisible) return;
    this.last = 0;
    this.frame = requestAnimationFrame((now) => {
      this.tick(now);
    });
  }

  private aim(): void {
    const { view } = this;
    const size = this.options.size();
    if (!view || size.width === 0) return;
    const isOnMap = ({ x, y }: Point) => Math.abs(x) <= EDGE_KM && Math.abs(y) <= EDGE_KM;
    const points = [
      ...(view.focus ?? view.pins.map(({ at }) => at)),
      ...view.rings.flatMap(({ middle: { x, y }, km }) => [
        { x: x - km, y },
        { x: x + km, y },
        { x, y: y - km },
        { x, y: y + km },
      ]),
      ...view.riders.flatMap(({ at, isFaint }) => (at && !isFaint && isOnMap(at) ? [at] : [])),
    ];
    if (points.length === 0) points.push({ x: 0, y: 0 });
    const look = this.options.isFlat ? { turn: 0, pitch: STRAIGHT_DOWN } : LOOKS[view.look];
    this.goal = fit(points, look, size, size.width < PHONE_WIDTH ? PHONE_MARGINS : MARGINS, 2.6);
    if (!this.camera || !this.options.mayMove) this.camera = this.goal;
  }

  private tick(now: number): void {
    const passed = this.last === 0 ? 16 : now - this.last;
    if (this.last !== 0) {
      this.pauses.push(passed);
      if (this.pauses.length > 30) this.pauses.shift();
    }
    this.last = now;
    const step = Math.min(passed, 100);
    let isBusy = false;
    for (const ride of this.rides.values()) isBusy = ride.move(now, step) || isBusy;
    isBusy = this.moveCamera(step) || isBusy;
    if (this.tour) this.drawTour(now);
    else if (this.view && this.camera) this.drawView(this.view, this.camera);
    this.options.onDrawn(this);
    this.frame = 0;
    if ((isBusy || (this.tour && this.options.mayMove)) && this.isVisible) {
      this.frame = requestAnimationFrame((next) => {
        this.tick(next);
      });
    }
  }

  private moveCamera(passed: number): boolean {
    const share = 1 - Math.exp(-passed / 260);
    let isMoving = false;
    const towards = (from: number, to: number, close: number) => {
      if (Math.abs(to - from) < close) return to;
      isMoving = true;
      return from + (to - from) * share;
    };
    this.lean = {
      x: towards(this.lean.x, this.leanTo.x, 0.004),
      y: towards(this.lean.y, this.leanTo.y, 0.004),
    };
    if (!this.camera || !this.goal || this.camera === this.goal) return isMoving;
    const { target, distance, shift } = this.camera;
    const { goal } = this;
    this.camera = {
      ...goal,
      target: {
        x: towards(target.x, goal.target.x, 0.002),
        y: towards(target.y, goal.target.y, 0.002),
      },
      distance: towards(distance, goal.distance, 0.01),
      shift: { x: towards(shift.x, goal.shift.x, 0.002), y: towards(shift.y, goal.shift.y, 0.002) },
    };
    return isMoving;
  }

  private leaning(camera: Camera): Camera {
    return {
      ...camera,
      turn: camera.turn + this.lean.x * 0.09,
      pitch: camera.pitch + (this.options.isFlat ? 0 : this.lean.y * 0.05),
    };
  }

  private drawTour(now: number): void {
    const { tour } = this;
    if (!tour) return;
    const size = this.options.size();
    const whole = lengthOf(tour.path);
    const km = this.options.mayMove ? ((now / 1000) * TOUR_KM_PER_SECOND) % whole : whole * 0.12;
    const { point, rest } = follow(tour.path, km);
    const ride = this.rides.get('tour') ?? new Ride(point);
    this.rides.set('tour', ride);
    const next = rest[1] ?? point;
    ride.point = point;
    const wanted = Math.atan2(next.y - point.y, next.x - point.x);
    const off = Math.atan2(Math.sin(wanted - ride.heading), Math.cos(wanted - ride.heading));
    ride.heading += this.options.mayMove ? off * 0.14 : off;
    // The picture follows softly, so a corner is a turn of the scooter and not of the town.
    const before = this.camera?.target ?? point;
    const target = this.options.mayMove
      ? { x: before.x + (point.x - before.x) * 0.05, y: before.y + (point.y - before.y) * 0.05 }
      : point;
    const look = this.options.isFlat ? { turn: 0, pitch: STRAIGHT_DOWN } : TOUR_LOOK;
    this.camera = { target, distance: tour.distance, shift: tour.shift, ...look };
    const camera = this.leaning(this.camera);
    this.options.painter.draw({
      camera,
      scooters: [{ point, heading: ride.heading, size: 1, alpha: 1 }],
      ribbons: [{ points: follow(rest, 0).rest, colour: 'tomato', km: 0.045, alpha: 0.9 }],
      circles: [],
      mist: [tour.distance * 0.75, tour.distance * 1.7],
      size,
    });
  }

  private drawView(view: TownView, aimed: Camera): void {
    const camera = this.leaning(aimed);
    const size = this.options.size();
    const pixelsPerKm = size.height / (2 * camera.distance * FIELD);
    const times = Math.max(1, SMALLEST_SCOOTER / pixelsPerKm / SCOOTER_KM);
    this.times = times;
    const wide = Math.max(0.055, 7 / pixelsPerKm);
    const ribbons = view.trails.flatMap(({ from, goals, colour }): Ribbon[] => {
      const ride = typeof from === 'string' ? this.rides.get(from) : undefined;
      const start = ride?.target ?? (typeof from === 'string' ? null : from);
      const [first, ...later] = goals;
      if (!start || !first) return [];
      const ahead = ride ? [...ride.rest, ...route(start, first).slice(1)] : route(start, first);
      let previous = first;
      const after = later.map((goal) => {
        const points = route(previous, goal);
        previous = goal;
        return { points, colour, km: wide, alpha: 0.38 };
      });
      return [...after, { points: ahead, colour, km: wide, alpha: ride ? 1 : 0.38 }];
    });
    const scooters = view.riders.flatMap(({ id, isFaint }) => {
      const ride = this.rides.get(id);
      return ride
        ? [{ point: ride.point, heading: ride.heading, size: times, alpha: isFaint ? 0.45 : 1 }]
        : [];
    });
    const circles = view.rings.map(({ middle, km, colour }) => ({
      middle,
      km,
      colour,
      lineKm: 3 / pixelsPerKm,
    }));
    const seen = camera.distance * FIELD * Math.max(1, size.width / size.height);
    this.options.painter.draw({
      camera,
      scooters,
      ribbons,
      circles,
      mist: [seen * 1.25, seen * 2.6],
      size,
    });
  }
}
