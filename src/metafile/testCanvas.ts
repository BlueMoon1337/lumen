/**
 * A canvas for tests, which run where there's none. It remembers what's drawn on it, and can say
 * what color any dot is, shadows and ways of mixing colors included. Lines have round ends and no
 * dashes here, whatever was asked for (`lines` has that), and text isn't drawn but kept in `texts`.
 */
import { IDENTITY, inverse, joined, moved, type Matrix, type Point } from './geometry';

export type Rgba = [r: number, g: number, b: number, a: number];
/** What's drawn: its color at a point, or null where it isn't. */
type Look = (x: number, y: number) => Rgba | null;

/** Something to draw from: another of these canvases, or a picture. */
export interface Source {
  width: number;
  height: number;
  dot(x: number, y: number): Rgba;
}

const NOTHING: Rgba = [0, 0, 0, 0];
const matrixOf = ({ a, b, c, d, e, f }: DOMMatrix2DInit): Matrix => [a!, b!, c!, d!, e!, f!];

function colorOf(css: string): Rgba {
  if (css.startsWith('#')) {
    const [r, g, b] = (css.length === 4 ? [...css.slice(1)].map((c) => c + c) : css.slice(1).match(/../g)!).map((c) => parseInt(c, 16));
    return [r, g, b, 255];
  }
  const [r = 0, g = 0, b = 0, a = 1] = (css.match(/[\d.]+/g) ?? []).map(Number);
  return [r, g, b, Math.round(a * 255)];
}

function over(top: Rgba, below: Rgba): Rgba {
  const [a, b] = [top[3] / 255, below[3] / 255];
  const all = a + b * (1 - a);
  if (!all) return NOTHING;
  const mix = (i: number) => Math.round((top[i] * a + below[i] * b * (1 - a)) / all);
  return [mix(0), mix(1), mix(2), Math.round(all * 255)];
}

/** How what's drawn is mixed with what's there, by the canvas's names for it. */
const MIXES: Record<string, (top: Rgba, below: Rgba) => Rgba> = {
  copy: (top) => top,
  'source-over': over,
  'source-in': ([r, g, b, a], below) => [r, g, b, (a * below[3]) / 255],
  'source-atop': (top, below) => [...(over(top, [below[0], below[1], below[2], 255]).slice(0, 3) as [number, number, number]), below[3]],
  'destination-out': (top, [r, g, b, a]) => [r, g, b, a * (1 - top[3] / 255)],
  multiply: (top, below) => {
    const share = below[3] / 255;
    const mix = (i: number) => top[i] * (1 - share + (share * below[i]) / 255);
    return over([mix(0), mix(1), mix(2), top[3]], below);
  },
};

/** Where a blur of width 1 takes its colors from, each as much of it: a bell curve in nine equal parts. */
const BLUR = [-1.59, -0.97, -0.59, -0.28, 0, 0.28, 0.59, 0.97, 1.59];

class Gradient {
  private readonly stops: [number, Rgba][] = [];
  constructor(private readonly ends: number[]) {}
  addColorStop(at: number, css: string) {
    this.stops.push([at, colorOf(css)]);
  }
  at(x: number, y: number): Rgba {
    const [x1, y1, x2, y2] = this.ends;
    const share = ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / ((x2 - x1) ** 2 + (y2 - y1) ** 2);
    const next = this.stops.findIndex(([at]) => at >= share);
    if (next <= 0) return this.stops[next < 0 ? this.stops.length - 1 : 0][1];
    const [[from, a], [to, b]] = [this.stops[next - 1], this.stops[next]];
    return a.map((n, i) => Math.round(n + ((b[i] - n) * (share - from)) / (to - from))) as Rgba;
  }
}

class Pattern {
  private back: Matrix = IDENTITY;
  constructor(
    private readonly source: Source,
    private readonly repeats: boolean,
  ) {}
  setTransform(to: DOMMatrix2DInit) {
    this.back = inverse(matrixOf(to)) ?? IDENTITY;
  }
  at(x: number, y: number): Rgba {
    const { width, height } = this.source;
    let [px, py] = moved(this.back, x, y).map(Math.floor);
    if (this.repeats) [px, py] = [((px % width) + width) % width, ((py % height) + height) % height];
    return px >= 0 && py >= 0 && px < width && py < height ? this.source.dot(px, py) : NOTHING;
  }
}

type Style = string | Gradient | Pattern;
interface Figure {
  points: Point[];
  closed: boolean;
}

export interface TestText {
  text: string;
  /** Where it starts on the canvas, and which way it goes from there, in degrees. */
  x: number;
  y: number;
  turn: number;
  /** How big its letters are there, and how much wider than they'd be by themselves. */
  size: number;
  wide: number;
  font: string;
  color: string;
}

/** A path, on its own (as Path2D) or the one of a canvas. */
export class TestPath {
  protected path: Figure[] = [];

  protected place(x: number, y: number): Point {
    return [x, y];
  }
  moveTo(x: number, y: number) {
    this.path.push({ points: [this.place(x, y)], closed: false });
  }
  lineTo(x: number, y: number) {
    const figure = this.path[this.path.length - 1];
    if (!figure) this.moveTo(x, y);
    else if (figure.closed) this.path.push({ points: [figure.points[0], this.place(x, y)], closed: false });
    else figure.points.push(this.place(x, y));
  }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number) {
    const { points } = this.path[this.path.length - 1];
    const [ax, ay] = points[points.length - 1];
    const [b, c, d] = [this.place(x1, y1), this.place(x2, y2), this.place(x, y)];
    for (let i = 1; i <= 32; i++) {
      const [t, u] = [i / 32, 1 - i / 32];
      const on = (a: number, k: 0 | 1) => u ** 3 * a + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * d[k];
      points.push([on(ax, 0), on(ay, 1)]);
    }
  }
  closePath() {
    const figure = this.path[this.path.length - 1];
    if (figure) figure.closed = true;
  }
  rect(x: number, y: number, w: number, h: number) {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  /** Its figures where `m` takes them. */
  through(m: Matrix): Figure[] {
    return this.path.map(({ points, closed }) => ({ points: points.map(([x, y]) => moved(m, x, y)), closed }));
  }
}

/** What `save` keeps. */
const STATE = [
  ...(['m', 'clips', 'fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'font', 'lineCap', 'lineJoin', 'dash'] as const),
  ...(['globalCompositeOperation', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY'] as const),
];

export class TestContext extends TestPath {
  m: Matrix = IDENTITY;
  clips: ((x: number, y: number) => boolean)[] = [];
  fillStyle: Style = '#000000';
  strokeStyle: Style = '#000000';
  lineWidth = 1;
  globalAlpha = 1;
  font = '10px sans-serif';
  lineCap = 'butt';
  lineJoin = 'miter';
  dash: number[] = [];
  globalCompositeOperation = 'source-over';
  shadowColor = 'rgba(0, 0, 0, 0)';
  shadowBlur = 0;
  shadowOffsetX = 0;
  shadowOffsetY = 0;

  readonly texts: TestText[] = [];
  readonly lines: { width: number; cap: string; join: string; dash: number[] }[] = [];
  private readonly drawn: { look: Look; how: string }[] = [];
  private readonly saved: Partial<TestContext>[] = [];
  constructor(readonly canvas: TestCanvas) {
    super();
  }

  protected override place(x: number, y: number) {
    return moved(this.m, x, y);
  }

  save() {
    this.saved.push(Object.fromEntries(STATE.map((k) => [k, this[k]])));
  }
  restore() {
    Object.assign(this, this.saved.pop());
  }
  transform(...by: [number, number, number, number, number, number]) {
    this.m = joined(by, this.m);
  }
  setTransform(...to: [number, number, number, number, number, number] | [DOMMatrix2DInit]) {
    if (to.length === 1) this.m = matrixOf(to[0]);
    else this.m = to;
  }
  getTransform() {
    const [a, b, c, d, e, f] = this.m;
    return { a, b, c, d, e, f };
  }
  translate(x: number, y: number) {
    this.transform(1, 0, 0, 1, x, y);
  }
  scale(x: number, y: number) {
    this.transform(x, 0, 0, y, 0, 0);
  }
  rotate(angle: number) {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    this.transform(cos, sin, -sin, cos, 0, 0);
  }
  setLineDash(dash: number[]) {
    this.dash = dash;
  }

  beginPath() {
    this.path = [];
  }

  private within(path: Figure[], rule: CanvasFillRule = 'nonzero') {
    return (x: number, y: number) => {
      let [turns, crossed] = [0, 0];
      for (const { points } of path)
        points.forEach(([ax, ay], i) => {
          const [bx, by] = points[(i + 1) % points.length];
          if (ay <= y === by <= y || ax + ((y - ay) * (bx - ax)) / (by - ay) <= x) return;
          turns += by > ay ? 1 : -1;
          crossed++;
        });
      return rule === 'evenodd' ? crossed % 2 === 1 : turns !== 0;
    };
  }
  /** The path given, or the canvas's own; and the rule. */
  private given(first?: TestPath | CanvasFillRule, second?: CanvasFillRule) {
    return typeof first === 'object' ? this.within(first.through(this.m), second) : this.within(this.path, first);
  }
  clip(path?: TestPath | CanvasFillRule, rule?: CanvasFillRule) {
    this.clips = [...this.clips, this.given(path, rule)];
  }

  private draw(style: Style | null, covers: (x: number, y: number) => boolean, look?: Look) {
    const { clips, globalAlpha } = this;
    // A gradient or a pattern goes along with the drawing's coordinates.
    const back = inverse(this.m) ?? IDENTITY;
    const color = typeof style === 'string' ? colorOf(style) : null;
    const paint = look ?? ((x, y) => color ?? (style as Gradient | Pattern).at(...moved(back, x, y)));
    const inside = (x: number, y: number) => clips.every((within) => within(x, y));
    const how = this.globalCompositeOperation;
    const [r, g, b, solid] = colorOf(this.shadowColor);
    const { shadowBlur, shadowOffsetX, shadowOffsetY } = this;
    if (solid && (shadowBlur || shadowOffsetX || shadowOffsetY)) {
      const from = shadowBlur ? BLUR.map((at) => (at * shadowBlur) / 2) : [0];
      const amount = (x: number, y: number) => (covers(x, y) ? (paint(x, y)?.[3] ?? 0) / 255 : 0);
      this.drawn.push({
        how,
        look: (x, y) => {
          if (!inside(x, y)) return null;
          const all = from.flatMap((dx) => from.map((dy) => amount(x - shadowOffsetX + dx, y - shadowOffsetY + dy)));
          return [r, g, b, (solid * globalAlpha * all.reduce((sum, a) => sum + a, 0)) / all.length];
        },
      });
    }
    this.drawn.push({
      how,
      look: (x, y) => {
        if (!covers(x, y) || !inside(x, y)) return null;
        const c = paint(x, y);
        return c && [c[0], c[1], c[2], c[3] * globalAlpha];
      },
    });
  }
  fill(path?: TestPath | CanvasFillRule, rule?: CanvasFillRule) {
    this.draw(this.fillStyle, this.given(path, rule));
  }
  fillRect(x: number, y: number, w: number, h: number) {
    const before = this.path;
    this.path = [];
    this.rect(x, y, w, h);
    this.fill();
    this.path = before;
  }
  stroke(path?: TestPath) {
    const [a, b, c, d] = this.m;
    const reach = (this.lineWidth * Math.sqrt(Math.abs(a * d - b * c))) / 2;
    const sides = (path?.through(this.m) ?? this.path).flatMap(({ points, closed }) =>
      points.slice(closed ? 0 : 1).map((p, i) => (closed ? [p, points[(i + 1) % points.length]] : [points[i], p])),
    );
    this.lines.push({ width: this.lineWidth, cap: this.lineCap, join: this.lineJoin, dash: this.dash });
    this.draw(this.strokeStyle, (x, y) =>
      sides.some(([[ax, ay], [bx, by]]) => {
        const long = (bx - ax) ** 2 + (by - ay) ** 2;
        const on = long ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / long)) : 0;
        return Math.hypot(ax + (bx - ax) * on - x, ay + (by - ay) * on - y) <= reach;
      }),
    );
  }

  private size() {
    return Number(/([\d.]+)px/.exec(this.font)![1]);
  }
  /** Every letter is half as wide as it's tall. */
  measureText(text: string) {
    const size = this.size();
    return { width: (text.length * size) / 2, fontBoundingBoxAscent: size * 0.9, fontBoundingBoxDescent: size * 0.1 };
  }
  fillText(text: string, x: number, y: number) {
    const [a, b, c, d] = this.m;
    const [px, py] = moved(this.m, x, y);
    const up = Math.hypot(c, d);
    this.texts.push({
      text,
      x: Math.round(px * 100) / 100,
      y: Math.round(py * 100) / 100,
      turn: Math.round((Math.atan2(b, a) * 180) / Math.PI),
      size: Math.round(this.size() * up * 100) / 100,
      wide: Math.round((Math.hypot(a, b) / up) * 100) / 100,
      font: this.font,
      color: String(this.fillStyle),
    });
  }

  createLinearGradient(...ends: number[]) {
    return new Gradient(ends);
  }
  createPattern(source: Source, how: string) {
    return new Pattern(source, how === 'repeat');
  }
  drawImage(from: Source, ...n: number[]) {
    // Another canvas as it is now: what's done to it later isn't to be seen.
    const source = from instanceof TestCanvas ? from.still() : from;
    const [sx, sy, sw, sh] = n.length > 4 ? n : [0, 0, source.width, source.height];
    const [x, y, w, h] = n.length > 4 ? n.slice(4) : [n[0], n[1], n[2] ?? source.width, n[3] ?? source.height];
    const back = inverse(this.m);
    if (!back) return;
    this.draw(
      null,
      () => true,
      (px, py) => {
        const [u, v] = moved(back, px, py);
        const [across, down] = [(u - x) / w, (v - y) / h];
        return across >= 0 && down >= 0 && across < 1 && down < 1
          ? source.dot(Math.floor(sx + across * sw), Math.floor(sy + down * sh))
          : null;
      },
    );
  }

  createImageData(width: number, height: number) {
    return new TestImageData(new Uint8ClampedArray(width * height * 4), width, height);
  }
  getImageData(x: number, y: number, w: number, h: number) {
    const out = this.createImageData(w, h);
    const dot = this.still();
    for (let i = 0; i < w * h; i++) out.data.set(dot(x + (i % w), y + Math.floor(i / w)), i * 4);
    return out;
  }
  putImageData({ data, width, height }: TestImageData, left: number, top: number) {
    const dots = data.slice();
    this.drawn.push({
      how: 'copy',
      look: (x, y) => {
        const [px, py] = [Math.floor(x) - left, Math.floor(y) - top];
        return px >= 0 && py >= 0 && px < width && py < height
          ? ([...dots.subarray((py * width + px) * 4, (py * width + px) * 4 + 4)] as Rgba)
          : null;
      },
    });
  }

  /** What colors a dot has with all that's drawn so far. */
  still() {
    const drawn = [...this.drawn];
    const { width, height } = this.canvas;
    return (x: number, y: number): Rgba => {
      if (x < 0 || y < 0 || x >= width || y >= height) return NOTHING;
      let color = NOTHING;
      for (const { look, how } of drawn) {
        const top = look(x + 0.5, y + 0.5);
        // (Drawing into what's there leaves only what's in both.)
        if (top || how === 'source-in') color = MIXES[how](top ?? NOTHING, color);
      }
      return color[3] ? (color.map(Math.round) as Rgba) : NOTHING;
    };
  }
  dot(x: number, y: number) {
    return this.still()(x, y);
  }
}

export class TestImageData {
  constructor(
    readonly data: Uint8ClampedArray,
    readonly width: number,
    readonly height: number,
  ) {}
}

export class TestCanvas implements Source {
  width = 300;
  height = 150;
  readonly context = new TestContext(this);
  getContext() {
    return this.context;
  }
  /** The color of a dot: red, green, blue, and how solid it is. */
  dot(x: number, y: number) {
    return this.context.dot(x, y);
  }
  /** It as it is now. */
  still(): Source {
    return { width: this.width, height: this.height, dot: this.context.still() };
  }
}
