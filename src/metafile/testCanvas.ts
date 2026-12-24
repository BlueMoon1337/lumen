/**
 * A canvas for tests, which run where there's none. It remembers what's drawn on it, and can say
 * what color any dot is. Lines have round ends and no dashes here, whatever was asked for (`lines`
 * has that), and text isn't drawn but kept in `texts`.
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
const STATE = ['m', 'clips', 'fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'font', 'lineCap', 'lineJoin', 'dash'] as const;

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

  readonly texts: TestText[] = [];
  readonly lines: { width: number; cap: string; join: string; dash: number[] }[] = [];
  private readonly drawn: { look: Look; replaces: boolean }[] = [];
  private readonly saved: Partial<TestContext>[] = [];
  constructor(private readonly canvas: TestCanvas) {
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
    this.drawn.push({
      replaces: false,
      look: (x, y) => {
        if (!covers(x, y) || !clips.every((inside) => inside(x, y))) return null;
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
  drawImage(source: Source, ...n: number[]) {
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
    for (let i = 0; i < w * h; i++) out.data.set(this.dot(x + (i % w), y + Math.floor(i / w)), i * 4);
    return out;
  }
  putImageData({ data, width, height }: TestImageData, left: number, top: number) {
    const dots = data.slice();
    this.drawn.push({
      replaces: true,
      look: (x, y) => {
        const [px, py] = [Math.floor(x) - left, Math.floor(y) - top];
        return px >= 0 && py >= 0 && px < width && py < height
          ? ([...dots.subarray((py * width + px) * 4, (py * width + px) * 4 + 4)] as Rgba)
          : null;
      },
    });
  }

  dot(x: number, y: number): Rgba {
    if (x < 0 || y < 0 || x >= this.canvas.width || y >= this.canvas.height) return NOTHING;
    let color = NOTHING;
    for (const { look, replaces } of this.drawn) {
      const top = look(x + 0.5, y + 0.5);
      if (top) color = replaces ? top : over(top, color);
    }
    return color[3] ? color : NOTHING;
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
}
