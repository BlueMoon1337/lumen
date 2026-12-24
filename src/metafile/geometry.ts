/** Where things are in a picture: moving, scaling and turning them, and the outlines of shapes. */

/** x' = a·x + c·y + e, y' = b·x + d·y + f: the order of both a canvas's matrix and a Windows file's. */
export type Matrix = readonly [a: number, b: number, c: number, d: number, e: number, f: number];
export type Point = readonly [x: number, y: number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `first`, and `next` on what that gives. */
export const joined = (first: Matrix, next: Matrix): Matrix => [
  first[0] * next[0] + first[1] * next[2],
  first[0] * next[1] + first[1] * next[3],
  first[2] * next[0] + first[3] * next[2],
  first[2] * next[1] + first[3] * next[3],
  first[4] * next[0] + first[5] * next[2] + next[4],
  first[4] * next[1] + first[5] * next[3] + next[5],
];

export const moved = (m: Matrix, x: number, y: number): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** The other way round, or null if everything lands on a line. */
export function inverse(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det || !Number.isFinite(det)) return null;
  const [a, b, c, d] = [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det];
  return [a, b, c, d, -(m[4] * a + m[5] * c), -(m[4] * b + m[5] * d)];
}

/** How much bigger things get, as one number for both ways. */
export const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** Whether upright boxes stay upright boxes. */
export const isUpright = (m: Matrix) => {
  const small = 1e-6 * (Math.abs(m[0]) + Math.abs(m[1]) + Math.abs(m[2]) + Math.abs(m[3]));
  return (Math.abs(m[1]) <= small && Math.abs(m[2]) <= small) || (Math.abs(m[0]) <= small && Math.abs(m[3]) <= small);
};

export interface Box {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** How far a quarter of a circle's curve reaches, for one of radius 1. */
const QUARTER = 0.5522847498;

const [MOVE, LINE, CURVE, CLOSE] = [0, 1, 2, 3];

/** The outline of a shape, or lines: moves, lines, curves and closes, one after another. */
export class Outline {
  private readonly ops: number[] = [];
  private readonly xy: number[] = [];
  /** Where the figure being drawn starts. */
  private from: Point = [0, 0];

  constructor(private readonly m: Matrix = IDENTITY) {}

  get empty() {
    return this.ops.length === 0;
  }
  /** How many points it has, for judging how much work it is. */
  get points() {
    return this.xy.length / 2;
  }

  private add(op: number, ...points: number[]) {
    this.ops.push(op);
    for (let i = 0; i < points.length; i += 2) {
      const [x, y] = moved(this.m, points[i], points[i + 1]);
      this.xy.push(x, y);
    }
  }

  move(x: number, y: number): this {
    this.from = [x, y];
    this.add(MOVE, x, y);
    return this;
  }
  line(x: number, y: number): this {
    // A line from nowhere starts where it ends, as on a canvas.
    if (this.empty) return this.move(x, y);
    this.add(LINE, x, y);
    return this;
  }
  curve(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    if (this.empty) this.move(x1, y1);
    this.add(CURVE, x1, y1, x2, y2, x, y);
    return this;
  }
  close(): this {
    if (!this.empty && this.ops[this.ops.length - 1] !== CLOSE) this.ops.push(CLOSE);
    return this;
  }
  /** Where the figure being drawn started, which closing it goes back to. */
  get start() {
    return this.from;
  }

  /** Straight lines from point to point. */
  poly(points: readonly Point[], closed: boolean): this {
    points.forEach(([x, y], i) => (i ? this.line(x, y) : this.move(x, y)));
    return closed && points.length ? this.close() : this;
  }

  box(l: number, t: number, r: number, b: number): this {
    return this.move(l, t).line(r, t).line(r, b).line(l, b).close();
  }

  ellipse(l: number, t: number, r: number, b: number): this {
    const [x, y, rx, ry] = [(l + r) / 2, (t + b) / 2, (r - l) / 2, (b - t) / 2];
    return this.move(r, y)
      .arc(x, y, rx, ry, 0, Math.PI * 2)
      .close();
  }

  /** A box with round corners, each a quarter of an ellipse `w` × `h`. */
  round(l: number, t: number, r: number, b: number, w: number, h: number): this {
    const [x1, x2] = l < r ? [l, r] : [r, l];
    const [y1, y2] = t < b ? [t, b] : [b, t];
    const rx = Math.min(Math.abs(w) / 2, (x2 - x1) / 2);
    const ry = Math.min(Math.abs(h) / 2, (y2 - y1) / 2);
    const [kx, ky] = [rx * (1 - QUARTER), ry * (1 - QUARTER)];
    return this.move(x1 + rx, y1)
      .line(x2 - rx, y1)
      .curve(x2 - kx, y1, x2, y1 + ky, x2, y1 + ry)
      .line(x2, y2 - ry)
      .curve(x2, y2 - ky, x2 - kx, y2, x2 - rx, y2)
      .line(x1 + rx, y2)
      .curve(x1 + kx, y2, x1, y2 - ky, x1, y2 - ry)
      .line(x1, y1 + ry)
      .curve(x1, y1 + ky, x1 + kx, y1, x1 + rx, y1)
      .close();
  }

  /**
   * On along an ellipse, `turn` radians from the angle `from`: the ellipse's own angles, those of
   * the circle it's stretched from. Its first point has to have been moved or lined to.
   */
  arc(x: number, y: number, rx: number, ry: number, from: number, turn: number): this {
    const pieces = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-6));
    const step = turn / pieces;
    const reach = (4 / 3) * Math.tan(step / 4);
    for (let i = 0; i < pieces; i++) {
      const [a, b] = [from + i * step, from + (i + 1) * step];
      const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
      this.curve(
        x + rx * (ca - reach * sa),
        y + ry * (sa + reach * ca),
        x + rx * (cb + reach * sb),
        y + ry * (sb - reach * cb),
        x + rx * cb,
        y + ry * sb,
      );
    }
    return this;
  }

  /** Adds another outline's figures. */
  with(other: Outline): this {
    for (const op of other.ops) this.ops.push(op);
    for (const n of other.xy) this.xy.push(n);
    return this;
  }

  /** The same with a line back to the start of each figure that's open. */
  shut(): Outline {
    const out = new Outline();
    this.ops.forEach((op, i) => {
      if (i && op === MOVE && this.ops[i - 1] !== CLOSE) out.ops.push(CLOSE);
      out.ops.push(op);
    });
    for (const n of this.xy) out.xy.push(n);
    return out.close();
  }

  /** Goes on with another outline from where this one is: that one's first move is to there. */
  goOn(other: Outline): this {
    for (const op of other.ops.slice(1)) this.ops.push(op);
    for (const n of other.xy.slice(2)) this.xy.push(n);
    return this;
  }

  /** The same outline, somewhere else. */
  through(m: Matrix): Outline {
    const out = new Outline();
    for (const op of this.ops) out.ops.push(op);
    for (let i = 0; i < this.xy.length; i += 2) out.xy.push(...moved(m, this.xy[i], this.xy[i + 1]));
    return out;
  }

  /** The box its points are in (a curve's own on the way too), or null if it has none. */
  bounds(): Box | null {
    if (!this.xy.length) return null;
    const box = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (let i = 0; i < this.xy.length; i += 2) {
      const [x, y] = [this.xy[i], this.xy[i + 1]];
      if (x < box.l) box.l = x;
      if (x > box.r) box.r = x;
      if (y < box.t) box.t = y;
      if (y > box.b) box.b = y;
    }
    return box;
  }

  /** If it's one upright box, that box. */
  upright(): Box | null {
    const { ops, xy } = this;
    const lines = ops.filter((op) => op === LINE).length;
    const closed = ops[ops.length - 1] === CLOSE;
    if (ops[0] !== MOVE || lines + 1 + (closed ? 1 : 0) !== ops.length || lines < 3 || lines > 4) return null;
    const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
    if (lines === 4 && !(same(xy[0], xy[8]) && same(xy[1], xy[9]))) return null;
    const across = same(xy[1], xy[3]) && same(xy[2], xy[4]) && same(xy[5], xy[7]) && same(xy[6], xy[0]);
    const down = same(xy[0], xy[2]) && same(xy[3], xy[5]) && same(xy[4], xy[6]) && same(xy[7], xy[1]);
    return across || down ? this.bounds() : null;
  }

  /** Where its open figures end, each way, and which way the line goes there (as an angle). */
  ends(): { at: Point; way: number; last: boolean }[] {
    const out: { at: Point; way: number; last: boolean }[] = [];
    let figure: Point[] = [];
    const end = () => {
      const [first, last] = [figure[0], figure[figure.length - 1]];
      const other = (p: Point) => (q: Point) => q[0] !== p[0] || q[1] !== p[1];
      // The next point that isn't in the same place says where it comes from, on a curve too.
      const [after, before] = [figure.find(other(first ?? [0, 0])), [...figure].reverse().find(other(last ?? [0, 0]))];
      if (after) out.push({ at: first, way: Math.atan2(first[1] - after[1], first[0] - after[0]), last: false });
      if (before) out.push({ at: last, way: Math.atan2(last[1] - before[1], last[0] - before[0]), last: true });
      figure = [];
    };
    let at = 0;
    for (const op of this.ops) {
      if (op === CLOSE) {
        figure = [];
        continue;
      }
      if (op === MOVE) end();
      for (let n = op === CURVE ? 3 : 1; n > 0; n--, at += 2) figure.push([this.xy[at], this.xy[at + 1]]);
    }
    end();
    return out;
  }

  /** Every line it has, curves as one straight line: for finding edges two shapes share. */
  edges(each: (x1: number, y1: number, x2: number, y2: number) => void) {
    let at = 0;
    let [x, y, sx, sy] = [0, 0, 0, 0];
    for (const op of this.ops) {
      if (op === CLOSE) {
        each(x, y, sx, sy);
        [x, y] = [sx, sy];
        continue;
      }
      if (op === CURVE) at += 4;
      const [nx, ny] = [this.xy[at], this.xy[at + 1]];
      at += 2;
      if (op === MOVE) [sx, sy] = [nx, ny];
      else each(x, y, nx, ny);
      [x, y] = [nx, ny];
    }
  }

  /** Puts it on a canvas as its path. */
  trace(ctx: Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo' | 'bezierCurveTo' | 'closePath'>) {
    const { xy } = this;
    let at = 0;
    for (const op of this.ops) {
      if (op === MOVE) ctx.moveTo(xy[at], xy[at + 1]);
      else if (op === LINE) ctx.lineTo(xy[at], xy[at + 1]);
      else if (op === CURVE) {
        ctx.bezierCurveTo(xy[at], xy[at + 1], xy[at + 2], xy[at + 3], xy[at + 4], xy[at + 5]);
        at += 4;
      } else {
        ctx.closePath();
        continue;
      }
      at += 2;
    }
  }
}
