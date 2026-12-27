import type { Point } from '../../../../src/modules/demo/town.js';
import type { Plan } from '../plan.js';
import { EDGE_KM } from '../streets.js';
import {
  type Camera,
  type Matrix,
  SUN_DEPTH_KM,
  sunView,
  toPicture,
  type Vector,
  viewOf,
} from './matrix.js';
import { type Palette, scooterMesh, STRIDE, townMesh } from './mesh.js';
import {
  PAINT_FRAGMENT,
  PAINT_VERTEX,
  SHADOW_FRAGMENT,
  SHADOW_VERTEX,
  TOWN_FRAGMENT,
  TOWN_VERTEX,
} from './shaders.js';

export interface PaintedScooter {
  point: Point;
  /** Radians, 0 is east. */
  heading: number;
  size: number;
  alpha: number;
}
export interface Ribbon {
  points: Point[];
  colour: string;
  km: number;
  alpha: number;
}
export interface Circle {
  middle: Point;
  km: number;
  colour: string;
  lineKm: number;
}
export interface Picture {
  camera: Camera;
  scooters: PaintedScooter[];
  ribbons: Ribbon[];
  circles: Circle[];
  /** Km from the middle where the mist starts, and where nothing is left to see. */
  mist: [number, number];
}

const SUN: Vector = [-0.52, 0.72, 0.46];
const SHADOW_SIZE = 2048;
const NOTHING: Matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

interface Shape {
  array: WebGLVertexArrayObject;
  corners: number;
}

/**
 * Draws the town with plain WebGL 2. The houses are sent to the graphics card once. A picture is
 * then only a handful of calls, however many houses there are.
 */
export class TownPainter {
  private readonly gl: WebGL2RenderingContext;
  private readonly town: WebGLProgram;
  private readonly shadow: WebGLProgram;
  private readonly paint: WebGLProgram;
  private readonly houses: Shape;
  private readonly scooter: Shape;
  private readonly shadowMap: WebGLTexture;
  private readonly shadowFrame: WebGLFramebuffer;
  private readonly sheet: { array: WebGLVertexArrayObject; buffer: WebGLBuffer };
  private readonly places = new Map<string, WebGLUniformLocation | null>();
  private sunMatrix = NOTHING;
  /** Grows with the area one dot of the shadow map covers, or flat ground would shade itself. */
  private bias = 0;
  private sunnyAt: { middle: Point; half: number } | null = null;
  view = NOTHING;

  /** Throws when the browser has no WebGL 2. The caller then shows the flat town. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    plan: Plan,
    private readonly palette: Palette,
  ) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('This browser has no WebGL 2');
    this.gl = gl;
    this.town = this.program(TOWN_VERTEX, TOWN_FRAGMENT);
    this.shadow = this.program(SHADOW_VERTEX, SHADOW_FRAGMENT);
    this.paint = this.program(PAINT_VERTEX, PAINT_FRAGMENT);
    this.houses = this.shape(townMesh(plan, palette));
    this.scooter = this.shape(scooterMesh(palette));

    this.shadowMap = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    this.shadowFrame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFrame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowMap, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const array = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    this.sheet = { array, buffer };
    gl.enable(gl.DEPTH_TEST);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  draw(picture: Picture): void {
    const { gl, canvas } = this;
    const { camera, scooters, ribbons, circles, mist } = picture;
    this.lightUp(camera);
    this.view = viewOf(camera, canvas.width / canvas.height);
    const fog = this.palette('page');
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...fog, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.town);
    const { target, distance, turn, pitch } = camera;
    const at = (name: string) => this.at(this.town, name);
    gl.uniformMatrix4fv(at('view'), false, this.view);
    gl.uniformMatrix4fv(at('sunView'), false, this.sunMatrix);
    gl.uniform3f(at('sun'), ...SUN);
    gl.uniform3f(
      at('eye'),
      target.x - Math.sin(turn) * Math.cos(pitch) * distance,
      Math.sin(pitch) * distance,
      -target.y + Math.cos(turn) * Math.cos(pitch) * distance,
    );
    gl.uniform3f(at('mist'), ...fog);
    gl.uniform2f(at('mistFrom'), ...mist);
    gl.uniform2f(at('middle'), target.x, -target.y);
    gl.uniform1f(at('alpha'), 1);
    gl.uniform1f(at('bias'), this.bias);
    gl.uniform1f(at('edge'), EDGE_KM);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowMap);
    this.drawShape(this.houses, NOTHING);

    gl.useProgram(this.paint);
    gl.uniformMatrix4fv(this.at(this.paint, 'view'), false, this.view);
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    for (const circle of circles) this.circle(circle);
    gl.enable(gl.DEPTH_TEST);
    for (const ribbon of ribbons) this.ribbon(ribbon);
    for (const scooter of scooters) this.underneath(scooter);

    gl.useProgram(this.town);
    // First the parts behind houses, faintly, so nobody gets lost. Then the rest.
    for (const isHidden of [true, false]) {
      gl.depthFunc(isHidden ? gl.GREATER : gl.LEQUAL);
      gl.depthMask(!isHidden);
      for (const { point, heading, size, alpha } of scooters) {
        gl.uniform1f(at('alpha'), alpha * (isHidden ? 0.3 : 1));
        const [c, s] = [Math.cos(heading) * size, Math.sin(heading) * size];
        const model = new Float32Array([c, 0, -s, 0, 0, size, 0, 0, s, 0, c, 0, point.x, 0.003, -point.y, 1]);
        this.drawShape(this.scooter, model);
      }
    }
    gl.disable(gl.BLEND);
  }

  /** Where a place is, in shares of the picture from its top left corner. */
  place(point: Point, height: number): { x: number; y: number } {
    const { x, y } = toPicture(this.view, point, height);
    return { x: (x + 1) / 2, y: (1 - y) / 2 };
  }

  stop(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  private at(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    const key = `${program === this.town ? 'town' : program === this.paint ? 'paint' : 'shadow'}.${name}`;
    const known = this.places.get(key);
    if (known !== undefined) return known;
    const found = this.gl.getUniformLocation(program, name);
    this.places.set(key, found);
    return found;
  }

  private drawShape({ array, corners }: Shape, model: Matrix): void {
    this.gl.uniformMatrix4fv(this.at(this.town, 'model'), false, model);
    this.gl.bindVertexArray(array);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, corners);
  }

  /** The houses do not move, so their shadows are only drawn again when the view has moved far. */
  private lightUp({ target, distance }: Camera): void {
    const { gl, sunnyAt } = this;
    const half = Math.min(11, Math.max(1.6, distance * 0.55));
    const isFine =
      sunnyAt !== null &&
      Math.hypot(target.x - sunnyAt.middle.x, target.y - sunnyAt.middle.y) < sunnyAt.half * 0.2 &&
      half < sunnyAt.half * 1.15 &&
      half > sunnyAt.half * 0.5;
    if (isFine) return;
    this.sunnyAt = { middle: target, half: half * 1.15 };
    this.sunMatrix = sunView(SUN, target, half * 1.3);
    this.bias = 0.0003 + (half * 1.3 * 2 * 1.2) / SHADOW_SIZE / SUN_DEPTH_KM;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFrame);
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.shadow);
    gl.uniformMatrix4fv(this.at(this.shadow, 'sunView'), false, this.sunMatrix);
    gl.bindVertexArray(this.houses.array);
    gl.drawArrays(gl.TRIANGLES, 0, this.houses.corners);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private fill(corners: number[], colour: string, alpha: number): void {
    const { gl } = this;
    gl.uniform4f(this.at(this.paint, 'colour'), ...this.palette(colour), alpha);
    gl.bindVertexArray(this.sheet.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.sheet.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, corners.length / 3);
  }

  private ribbon({ points, colour, km, alpha }: Ribbon): void {
    const corners: number[] = [];
    const height = 0.009;
    const half = km / 2;
    for (const [index, a] of points.entries()) {
      const b = points[index + 1];
      if (!b) break;
      // Streets run straight, so every piece is a rectangle that also covers its corners.
      const isAcross = Math.abs(a.x - b.x) > Math.abs(a.y - b.y);
      const isLast = index === points.length - 2;
      const start = index === 0 ? 0 : half;
      const sign = Math.sign(isAcross ? b.x - a.x : b.y - a.y);
      const [x0, x1] = isAcross ? [a.x + (sign * start), b.x + sign * (isLast ? 0 : half)] : [a.x - half, a.x + half];
      const [y0, y1] = isAcross ? [a.y - half, a.y + half] : [a.y + (sign * start), b.y + sign * (isLast ? 0 : half)];
      corners.push(x0, height, -y0, x1, height, -y0, x1, height, -y1, x0, height, -y0, x1, height, -y1, x0, height, -y1);
    }
    if (corners.length > 0) this.fill(corners, colour, alpha);
  }

  private circle({ middle, km, colour, lineKm }: Circle): void {
    const disc: number[] = [];
    const line: number[] = [];
    const steps = 96;
    const on = (index: number, radius: number): [number, number, number] => {
      const angle = (index / steps) * 2 * Math.PI;
      return [middle.x + Math.cos(angle) * radius, 0.02, -middle.y + Math.sin(angle) * radius];
    };
    for (let index = 0; index < steps; index += 1) {
      const inner = km - lineKm;
      disc.push(middle.x, 0.02, -middle.y, ...on(index, inner), ...on(index + 1, inner));
      line.push(...on(index, inner), ...on(index, km), ...on(index + 1, km));
      line.push(...on(index, inner), ...on(index + 1, km), ...on(index + 1, inner));
    }
    this.fill(disc, colour, 0.1);
    this.fill(line, colour, 0.95);
  }

  private underneath({ point, size, heading }: PaintedScooter): void {
    for (const [share, alpha] of [[1.15, 0.1], [0.85, 0.16]] as const) {
      const corners: number[] = [];
      const on = (index: number): [number, number, number] => {
        const angle = (index / 16) * 2 * Math.PI;
        const [f, l] = [Math.cos(angle) * 0.1 * size * share, Math.sin(angle) * 0.045 * size * share];
        return [
          point.x + f * Math.cos(heading) - l * Math.sin(heading),
          0.009,
          -(point.y + f * Math.sin(heading) + l * Math.cos(heading)),
        ];
      };
      for (let index = 0; index < 16; index += 1) corners.push(point.x, 0.009, -point.y, ...on(index), ...on(index + 1));
      this.fill(corners, 'ink', alpha);
    }
  }

  private shape(numbers: Float32Array): Shape {
    const { gl } = this;
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, numbers, gl.STATIC_DRAW);
    for (const [index, size, offset] of [[0, 3, 0], [1, 3, 12], [2, 4, 24]] as const) {
      gl.enableVertexAttribArray(index);
      gl.vertexAttribPointer(index, size, gl.FLOAT, false, STRIDE * 4, offset);
    }
    return { array, corners: numbers.length / STRIDE };
  }

  private program(vertex: string, fragment: string): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error('The graphics card is not available');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
      throw new Error(`The town cannot be drawn: ${gl.getProgramInfoLog(program) ?? 'unknown reason'}`);
    }
    return program;
  }
}
