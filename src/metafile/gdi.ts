/**
 * Draws as old Windows programs did (with its GDI): pens, brushes and fonts, a window onto the
 * drawing, a place it has got to, paths, and pictures mixed with what's below. WMF and EMF files
 * are lists of its commands; wmf.ts and emf.ts read them and call these.
 */
import type { Pixels, Rgb } from './bitmap';
import { IDENTITY, inverse, joined, moved, Outline, scaleOf, type Box, type Matrix, type Point } from './geometry';
import {
  ACROSS,
  AND,
  blended,
  canvasOf,
  combined,
  COPY,
  css,
  DOWN,
  FALLING,
  hatched,
  newCanvas,
  REPLACE,
  RISING,
  type Blend,
  type Clip,
  type Line,
  type Paint,
  type Surface,
} from './surface';
import { fontMeasurer, readable, setLine, type Font, type Piece } from './text';

export type Brush =
  | { is: 'brush'; kind: 'none' }
  | { is: 'brush'; kind: 'solid'; color: Rgb }
  /** Lines: 0 across, 1 down, 2 falling, 3 rising, 4 both straight ones, 5 both slanted. */
  | { is: 'brush'; kind: 'hatch'; hatch: number; color: Rgb }
  /** `two`: its black and white stand for the colors of the text and of what's behind it. */
  | { is: 'brush'; kind: 'pattern'; pixels: Pixels; two?: boolean };

export interface Pen {
  is: 'pen';
  /** Null draws nothing. */
  color: Rgb | null;
  /** In the drawing's units; 0 is as thin as can be. */
  width: number;
  /** Its dashes and gaps: times its width, or for a thin pen in dots. */
  dash?: number[];
  /** Dashed in dots of the picture's natural size, whatever the width. */
  thin?: boolean;
  cap?: CanvasLineCap;
  join?: CanvasLineJoin;
  /** Drawn inside the edge of a box or ellipse rather than on it. */
  inside?: boolean;
  /** What the line is filled with, if not just its color. */
  brush?: Brush;
}

export type Tool = Pen | Brush | ({ is: 'font' } & Font) | { is: 'palette'; colors: Rgb[] } | { is: 'region'; boxes: Box[] };

export const NO_BRUSH: Brush = { is: 'brush', kind: 'none' };
export const brushOf = (color: Rgb): Brush => ({ is: 'brush', kind: 'solid', color });
export const penOf = (color: Rgb): Pen => ({ is: 'pen', color, width: 0 });

/** The styles of simple pens, by number: dash, dot, dash dot, dash dot dot. */
export const THIN_DASHES: (number[] | undefined)[] = [undefined, [18, 6], [3, 3], [9, 6, 3, 6], [9, 3, 3, 3, 3, 3]];
export const WIDE_DASHES: (number[] | undefined)[] = [undefined, [3, 1], [1, 1], [3, 1, 1, 1], [3, 1, 1, 1, 1, 1]];

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
const GRAY = (n: number): Rgb => [n, n, n];

const PLAIN_FONT: Font = {
  height: 0,
  width: 0,
  turn: 0,
  weight: 400,
  italic: false,
  underline: false,
  strikeout: false,
  charset: 0,
  family: 0,
  name: 'Arial',
};

/** The palette every screen had: its first ten colors, and its last. */
const SCREEN_COLORS: Rgb[] = [
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [192, 220, 192],
  [166, 202, 240],
  [255, 251, 240],
  [160, 160, 164],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [0, 0, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
];

/** The pens, brushes and fonts Windows always has, by number. */
export const STOCK: (Tool | undefined)[] = [
  brushOf(WHITE),
  brushOf(GRAY(192)),
  brushOf(GRAY(128)),
  brushOf(GRAY(64)),
  brushOf(BLACK),
  NO_BRUSH,
  penOf(WHITE),
  penOf(BLACK),
  { is: 'pen', color: null, width: 0 },
  undefined,
  { ...PLAIN_FONT, is: 'font', name: 'Courier New' },
  { ...PLAIN_FONT, is: 'font', name: 'Courier New' },
  { ...PLAIN_FONT, is: 'font' },
  { ...PLAIN_FONT, is: 'font' },
  { ...PLAIN_FONT, is: 'font' },
  { is: 'palette', colors: SCREEN_COLORS },
  { ...PLAIN_FONT, is: 'font', name: 'Courier New' },
  { ...PLAIN_FONT, is: 'font' },
  brushOf(WHITE),
  penOf(BLACK),
];

/** How coordinates are read: each unit a dot, a set part of an inch, or whatever the window makes them. */
export const [TEXT_UNITS, ISOTROPIC, ANISOTROPIC] = [1, 7, 8];
/** Units to a millimeter for the ones that are a set size: tenths and hundredths of one, hundredths and thousandths of an inch, twips. */
const PER_MM: Record<number, number> = { 2: 10, 3: 100, 4: 100 / 25.4, 5: 1000 / 25.4, 6: 1440 / 25.4 };

interface State {
  mode: number;
  windowAt: Point;
  window: Point;
  viewAt: Point;
  view: Point;
  world: Matrix;
  pen: Pen;
  brush: Brush;
  font: Font;
  /** The colors of its text, and of what's behind it and between hatched lines. */
  ink: Rgb;
  paper: Rgb;
  /** Whether it's drawn behind them at all. */
  opaque: boolean;
  align: number;
  winding: boolean;
  /** How what's drawn is mixed with what's below: see surface.ts. */
  table: number;
  miter: number;
  clockwise: boolean;
  /** Space added after each letter, and after each space, when the file doesn't give widths. */
  extra: number;
  spaces: number;
  at: Point;
  clips: readonly Clip[];
  /** Clips that stay when the others are replaced. */
  kept: readonly Clip[];
  palette: Rgb[];
}

export interface Words {
  letters: { text: string; units: number }[];
  /** How far on each unit of the text goes, and how far up. */
  steps: { across: number; up: number }[] | null;
  /** A box to color in first, or to keep the text inside of. */
  box?: Box;
  opaque?: boolean;
  clipped?: boolean;
  /** Its letters are turned and stretched with everything else. */
  turned?: boolean;
  /** Nothing's drawn behind it, whatever the setting. */
  bare?: boolean;
}

export interface Part {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A black and white picture in two other colors. */
function inTwo(p: Pixels, black: Rgb, white: Rgb): Pixels {
  const data = p.data.slice();
  for (let i = 0; i < data.length; i += 4) data.set(data[i] ? white : black, i);
  return { ...p, data };
}

const boxPart = (p: Pixels, { x, y, w, h }: Part): Pixels => {
  if (!x && !y && w === p.width && h === p.height) return p;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * p.width + x) * 4;
    if (y + row >= 0 && y + row < p.height) data.set(p.data.subarray(from, from + Math.min(w, p.width - x) * 4), row * w * 4);
  }
  return { width: w, height: h, data };
};

export class Gdi {
  s: State = {
    mode: TEXT_UNITS,
    windowAt: [0, 0],
    window: [1, 1],
    viewAt: [0, 0],
    view: [1, 1],
    world: IDENTITY,
    pen: penOf(BLACK),
    brush: brushOf(WHITE),
    font: PLAIN_FONT,
    ink: BLACK,
    paper: WHITE,
    opaque: true,
    align: 0,
    winding: false,
    table: COPY,
    miter: 10,
    clockwise: false,
    extra: 0,
    spaces: 0,
    at: [0, 0],
    clips: [],
    kept: [],
    palette: SCREEN_COLORS,
  };
  private saved: State[] = [];
  private m: Matrix | null = null;
  /** The path being recorded, or that was: on the canvas already, as each command found it. */
  private path: Outline | null = null;
  private recording = false;
  /** Whether the path's last figure goes on from where the drawing is. */
  private open = false;
  /** Text in the path, which a canvas can only draw as such. */
  private pathText: { m: Matrix; font: string; size: number; pieces: Piece[] }[] = [];
  /** Pictures mixed with each other so far, and not drawn yet. */
  private held: { blend: Blend; m: Matrix; clips: readonly Clip[] } | null = null;
  private readonly metrics = fontMeasurer();

  /** `toCanvas` takes the dots of the screen the picture was made on to the canvas's; `perMm` is how many it had. */
  constructor(
    readonly surface: Surface,
    private readonly toCanvas: Matrix = IDENTITY,
    private readonly perMm: Point = [96 / 25.4, 96 / 25.4],
  ) {}

  // ---- Where things go ----

  /** From the drawing's own coordinates to the screen it was made on. */
  private page(): Matrix {
    const { mode, windowAt, window, viewAt, view } = this.s;
    let [sx, sy] = [1, 1];
    const units = PER_MM[mode];
    if (units) [sx, sy] = [this.perMm[0] / units, -this.perMm[1] / units];
    else if (mode === ISOTROPIC || mode === ANISOTROPIC) {
      [sx, sy] = [view[0] / (window[0] || 1) || 1, view[1] / (window[1] || 1) || 1];
      if (mode === ISOTROPIC) {
        const least = Math.min(Math.abs(sx), Math.abs(sy));
        [sx, sy] = [Math.sign(sx) * least, Math.sign(sy) * least];
      }
    }
    return [sx, 0, 0, sy, viewAt[0] - windowAt[0] * sx, viewAt[1] - windowAt[1] * sy];
  }

  /** From the drawing's own coordinates to the canvas. */
  get matrix(): Matrix {
    return (this.m ??= joined(joined(this.s.world, this.page()), this.toCanvas));
  }

  /** Changes how coordinates are read. */
  map(change: Partial<Pick<State, 'mode' | 'windowAt' | 'window' | 'viewAt' | 'view' | 'world'>>) {
    Object.assign(this.s, change);
    this.m = null;
  }

  save() {
    this.saved.push({ ...this.s });
  }

  /** Back to how things were saved: `n` saves ago if it's below zero, else the `n`th save. */
  restore(n: number) {
    const to = n < 0 ? this.saved.length + n : n - 1;
    const state = this.saved[to];
    if (!state) return;
    this.saved.length = to;
    this.s = state;
    this.m = null;
  }

  select(tool: Tool | undefined) {
    if (!tool) return;
    if (tool.is === 'pen') this.s.pen = tool;
    else if (tool.is === 'brush') this.s.brush = tool;
    else if (tool.is === 'font') this.s.font = tool;
    else if (tool.is === 'palette') this.s.palette = tool.colors;
  }

  // ---- Clips ----

  /** Clips what follows to an outline on the canvas. */
  clip(outline: Outline, rule: CanvasFillRule, how: number) {
    const { s } = this;
    const clip = { outline, rule };
    s.clips = how === REPLACE ? [...s.kept, clip] : combined(s.clips, [clip], how, this.surface.everything());
  }
  unclip() {
    this.s.clips = this.s.kept;
  }
  /** The clips so far stay, whatever comes instead of the ones after them. */
  keepClips() {
    this.s.kept = this.s.clips;
  }
  clipBox(box: Box, how: number) {
    this.clip(this.shape().box(box.l, box.t, box.r, box.b), 'nonzero', how);
  }
  moveClips(x: number, y: number) {
    const [a, b, c, d] = this.matrix;
    const by: Matrix = [1, 0, 0, 1, a * x + c * y, b * x + d * y];
    const { s } = this;
    s.clips = s.clips.map((clip) => (s.kept.includes(clip) ? clip : { ...clip, outline: clip.outline.through(by) }));
  }
  /** Boxes as an outline: in the drawing's coordinates, or those of the screen it was made on. */
  region(boxes: Box[], onScreen = false): Outline {
    const all = new Outline(onScreen ? this.toCanvas : this.matrix);
    boxes.forEach(({ l, t, r, b }) => all.box(l, t, r, b));
    return all;
  }

  // ---- Shapes ----

  /** An outline to draw in the drawing's coordinates. */
  shape() {
    return new Outline(this.matrix);
  }

  /** Draws an outline, or adds it to the path. */
  draw(shape: Outline, filled: boolean, stroked = true) {
    if (this.recording) {
      this.path?.with(shape);
      this.open = false;
      return;
    }
    if (filled) this.fill(shape);
    if (stroked) this.stroke(shape);
  }

  private get rule(): CanvasFillRule {
    return this.s.winding ? 'nonzero' : 'evenodd';
  }

  fill(shape: Outline, brush = this.s.brush, table = this.s.table, rule = this.rule) {
    if (brush.kind === 'none' || shape.empty) return;
    this.flush();
    this.surface.clips = this.s.clips;
    this.surface.fill(shape, rule, this.paint(brush), table, brush.kind === 'solid' ? brush.color : null);
  }

  stroke(shape: Outline, pen = this.s.pen, table = this.s.table) {
    if (!pen.color || shape.empty) return;
    this.flush();
    this.surface.clips = this.s.clips;
    const patterned = pen.brush && pen.brush.kind !== 'solid' ? pen.brush : null;
    if (patterned?.kind === 'none') return;
    this.surface.stroke(shape, patterned ? this.paint(patterned) : css(pen.color), this.lineOf(pen), table, patterned ? null : pen.color);
  }

  private lineOf(pen: Pen): Line {
    // A line is never too thin to see.
    const width = Math.max(1, pen.width * scaleOf(this.matrix));
    const dots = this.surface.scale;
    // A pen that says it's dashed is, if it's thin: Windows draws wide ones solid.
    const dashed = pen.dash && (!pen.thin || width < 1.6 * Math.max(1, dots));
    return {
      width,
      cap: dashed && pen.thin ? 'butt' : (pen.cap ?? 'round'),
      join: pen.join ?? 'round',
      miter: this.s.miter,
      dash: dashed ? pen.dash!.map((n) => n * (pen.thin ? Math.max(1, dots) : width)) : [],
    };
  }

  private tiles = new Map<string, CanvasPattern | string>();

  /** A brush as a canvas knows it. Patterns are as big as at the picture's natural size. */
  private paint(brush: Brush): Paint {
    const { ctx, scale } = this.surface;
    if (!ctx || brush.kind === 'none') return '';
    if (brush.kind === 'solid') return css(brush.color);
    if (brush.kind === 'pattern') {
      const pixels = brush.two ? inTwo(brush.pixels, this.s.ink, this.s.paper) : brush.pixels;
      const size = Math.max(1, scale);
      const tile = newCanvas(pixels.width * size, pixels.height * size);
      const on = tile.getContext('2d');
      if (on) {
        on.imageSmoothingEnabled = false;
        on.drawImage(canvasOf(pixels), 0, 0, tile.width, tile.height);
      }
      return ctx.createPattern(tile, 'repeat') ?? '';
    }
    const { hatch, color } = brush;
    const behind = this.s.opaque ? css(this.s.paper) : '';
    const key = `${hatch} ${css(color)} ${behind}`;
    let paint = this.tiles.get(key);
    if (!paint) {
      const size = Math.max(4, Math.round(8 * scale));
      const ways = [ACROSS, DOWN, FALLING, RISING, ACROSS | DOWN, FALLING | RISING][hatch];
      const tile = hatched(ways, size, Math.max(1, size / 8), css(color), behind);
      paint = ctx.createPattern(tile, 'repeat') ?? css(color);
      this.tiles.set(key, paint);
    }
    return paint;
  }

  // ---- Lines from where the drawing has got to ----

  moveTo(x: number, y: number) {
    this.s.at = [x, y];
    this.open = false;
  }

  /** Something that goes on from there: `add` draws it, to `to`. */
  private on(to: Point | undefined, add: (shape: Outline) => void) {
    if (!to) return;
    const shape = this.shape();
    if (this.recording && this.path) {
      // The figure goes on, unless it has yet to start.
      if (!this.open) this.path.with(this.shape().move(...this.s.at));
      const piece = this.shape().move(...this.s.at);
      add(piece);
      this.path.goOn(piece);
      this.open = true;
    } else {
      add(shape.move(...this.s.at));
      this.stroke(shape);
    }
    this.s.at = to;
  }

  lineTo(x: number, y: number) {
    this.on([x, y], (shape) => shape.line(x, y));
  }
  linesTo(points: Point[]) {
    this.on(points[points.length - 1], (shape) => points.forEach(([x, y]) => shape.line(x, y)));
  }
  curvesTo(points: Point[]) {
    const n = Math.floor(points.length / 3) * 3;
    this.on(points[n - 1], (shape) => {
      for (let i = 0; i < n; i += 3) shape.curve(...points[i], ...points[i + 1], ...points[i + 2]);
    });
  }

  lines(points: Point[]) {
    if (points.length > 1) this.draw(this.shape().poly(points, false), false);
  }
  polygon(points: Point[]) {
    if (points.length > 1) this.draw(this.shape().poly(points, true), true);
  }
  polygons(all: Point[][]) {
    const shape = this.shape();
    all.forEach((points) => points.length > 1 && shape.poly(points, true));
    this.draw(shape, true);
  }
  manyLines(all: Point[][]) {
    const shape = this.shape();
    all.forEach((points) => points.length > 1 && shape.poly(points, false));
    this.draw(shape, false);
  }
  curves(points: Point[]) {
    if (points.length < 4) return;
    const shape = this.shape().move(...points[0]);
    for (let i = 1; i + 2 < points.length; i += 3) shape.curve(...points[i], ...points[i + 1], ...points[i + 2]);
    this.draw(shape, false);
  }

  /** A box pulled in by half the pen, if the pen's to stay inside of it. */
  private inside({ l, t, r, b }: Box): Box {
    const { pen } = this.s;
    const by = pen.inside && pen.color ? Math.min(pen.width / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2) : 0;
    return { l: l + by * Math.sign(r - l), t: t + by * Math.sign(b - t), r: r - by * Math.sign(r - l), b: b - by * Math.sign(b - t) };
  }
  rectangle(box: Box) {
    const { l, t, r, b } = this.inside(box);
    this.draw(this.shape().box(l, t, r, b), true);
  }
  ellipse(box: Box) {
    const { l, t, r, b } = this.inside(box);
    this.draw(this.shape().ellipse(l, t, r, b), true);
  }
  roundBox(box: Box, w: number, h: number) {
    const { l, t, r, b } = this.inside(box);
    this.draw(this.shape().round(l, t, r, b, w, h), true);
  }

  /** Part of the ellipse in a box, between the lines from its middle through two points. */
  arc(kind: 'arc' | 'chord' | 'pie' | 'to', { l, t, r, b }: Box, from: Point, to: Point, turned = false) {
    const [x, y, rx, ry] = [(l + r) / 2, (t + b) / 2, Math.abs(r - l) / 2, Math.abs(b - t) / 2];
    if (!rx || !ry) return;
    const angle = ([px, py]: Point) => Math.atan2((py - y) / ry, (px - x) / rx);
    const [a, z] = [angle(from), angle(to)];
    // Counterclockwise as it's seen, unless told otherwise; the drawing itself can be upside down.
    const [ma, mb, mc, md] = this.matrix;
    const flipped = !turned && ma * md - mb * mc < 0;
    const way = this.s.clockwise !== flipped ? 1 : -1;
    let turn = ((z - a) * way) % (2 * Math.PI);
    if (turn <= 1e-9) turn += 2 * Math.PI;
    const whole = turn > 2 * Math.PI - 1e-9;
    const start: Point = [x + rx * Math.cos(a), y + ry * Math.sin(a)];
    const end: Point = [x + rx * Math.cos(z), y + ry * Math.sin(z)];
    if (kind === 'to') return this.on(end, (shape) => shape.line(...start).arc(x, y, rx, ry, a, turn * way));
    const shape = this.shape();
    if (kind === 'pie' && !whole)
      shape
        .move(x, y)
        .line(...start)
        .arc(x, y, rx, ry, a, turn * way)
        .close();
    else {
      shape.move(...start).arc(x, y, rx, ry, a, turn * way);
      if (kind !== 'arc' || whole) shape.close();
    }
    this.draw(shape, kind !== 'arc');
  }

  /** On to a circle's arc and along it: degrees, counterclockwise from three o'clock. */
  angleArc(x: number, y: number, radius: number, from: number, turn: number) {
    const [a, by] = [(-from * Math.PI) / 180, (-Math.max(-3600, Math.min(3600, turn)) * Math.PI) / 180];
    const at = (n: number): Point => [x + radius * Math.cos(n), y + radius * Math.sin(n)];
    this.on(at(a + by), (shape) => shape.line(...at(a)).arc(x, y, radius, radius, a, by));
  }

  dot(x: number, y: number, color: Rgb) {
    if (!this.recording) this.fill(this.shape().box(x, y, x + 1, y + 1), brushOf(color), COPY);
  }

  // ---- Paths ----

  beginPath() {
    this.path = new Outline();
    this.pathText = [];
    this.recording = true;
    this.open = false;
  }
  endPath() {
    this.recording = false;
  }
  dropPath() {
    this.recording = false;
    this.path = null;
    this.pathText = [];
  }
  /** Closes the figure that's being drawn, back to `start` if it isn't one of a path. */
  closeFigure(start?: Point) {
    if (!this.recording) {
      if (start) this.lineTo(...start);
      return;
    }
    this.path?.close();
    this.open = false;
  }
  /** Draws the path, which is used up by it. */
  drawPath(filled: boolean, stroked: boolean) {
    const { path, pathText } = this;
    this.dropPath();
    if (!path) return;
    if (filled) this.fill(path);
    // Figures left open are closed when they're filled too, but only drawn along as they are.
    if (stroked) this.stroke(filled ? path.shut() : path);
    for (const { m, font, size, pieces } of pathText) {
      const { brush, pen } = this.s;
      if (filled && brush.kind !== 'none') this.letters(m, font, size, pieces, brush.kind === 'pattern' ? BLACK : brush.color);
      if (stroked && pen.color) this.letters(m, font, size, pieces, pen.color, this.lineOf(pen).width);
    }
  }
  /** Clips what follows to the path. */
  clipPath(how: number) {
    const { path } = this;
    this.dropPath();
    if (path && !path.empty) this.clip(path, this.rule, how);
  }

  // ---- Text ----

  private letters(m: Matrix, font: string, size: number, pieces: Piece[], color: Rgb, line = 0) {
    this.flush();
    this.surface.clips = this.s.clips;
    this.surface.letters(m, font, size, pieces, css(color), line);
  }

  text(x: number, y: number, words: Words) {
    const { s } = this;
    const { font } = s;
    const { box } = words;
    const updates = !!(s.align & 1);
    if (updates) [x, y] = s.at;
    if (box && words.opaque) this.fill(this.shape().box(box.l, box.t, box.r, box.b), brushOf(s.paper), COPY);
    const letters = words.letters.map(({ text, units }) => ({ text: readable(text, font), units }));
    if (!letters.length) return;
    const metrics = this.metrics(font);
    const m = this.matrix;
    // Where a drawing counts up from the bottom, so do the angles of its text.
    const flipped = !words.turned && m[0] * m[3] - m[1] * m[2] < 0;
    const turn = ((flipped ? font.turn : -font.turn) * Math.PI) / 1800;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    // How much bigger things get along the line, and across it.
    let along = scaleOf(m) || 1;
    let across = along;
    const [px, py] = moved(m, x, y);
    let to: Matrix;
    if (words.turned) {
      // The letters go through the same as everything else.
      const [a, b, c, d] = m.map((n) => n / along);
      to = [a * cos + c * sin, b * cos + d * sin, c * cos - a * sin, d * cos - b * sin, px, py];
    } else {
      // They stay upright on their line, however the drawing is stretched or turned over.
      const [sx, sy] = [Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])];
      along = Math.hypot(sx * cos, sy * sin);
      across = Math.hypot(sx * sin, sy * cos);
      to = [cos, sin, -sin, cos, px, py];
    }
    const cell = metrics.ascent + metrics.descent;
    const size = !font.height ? 12 * this.surface.scale : (font.height < 0 ? -font.height : font.height / (cell || 1)) * across;
    if (!(size > 0.01) || !Number.isFinite(size)) return;
    const wide = font.width && metrics.average ? Math.min(20, (Math.abs(font.width) * along) / (metrics.average * size)) : 1;
    let steps = words.steps?.map((step) => ({ across: step.across * along, up: step.up * across })) ?? null;
    if (!steps && (s.extra || s.spaces)) {
      steps = letters.flatMap(({ text, units }) => {
        const step = metrics.width(text) * size * wide + (s.extra + (text === ' ' ? s.spaces : 0)) * along;
        return Array.from({ length: units }, (_, i) => ({ across: i ? 0 : step, up: 0 }));
      });
    }
    const line = setLine(letters, steps, metrics, size, wide);
    const lean = s.align & 6;
    const left = lean === 6 ? -line.width / 2 : lean === 2 ? -line.width : 0;
    const vertical = s.align & 24;
    const down = vertical === 24 ? 0 : vertical === 8 ? -metrics.descent * size : metrics.ascent * size;
    if (updates && lean !== 6) {
      const back = inverse(m);
      const end = moved(to, lean === 2 ? -line.width : line.width, -line.up);
      if (back) s.at = moved(back, ...end);
    }
    if (words.clipped && box) {
      this.save();
      this.clipBox(box, AND);
    }
    const pieces = line.pieces.map((p) => ({ ...p, x: p.x + left, up: p.up - down }));
    const set = metrics.at(size);
    if (this.recording) this.pathText.push({ m: to, font: set, size, pieces });
    else {
      const bar = (from: number, thick: number) =>
        new Outline(to).box(left, down + from * size, left + line.width, down + (from + thick) * size);
      if (s.opaque && !words.bare)
        this.fill(
          new Outline(to).box(left, down - metrics.ascent * size, left + line.width, down + metrics.descent * size),
          brushOf(s.paper),
          COPY,
        );
      if (pieces.length) this.letters(to, set, size, pieces, s.ink);
      if (font.underline) this.fill(bar(0.09, 0.06), brushOf(s.ink), COPY);
      if (font.strikeout) this.fill(bar(-0.29, 0.05), brushOf(s.ink), COPY);
    }
    if (words.clipped && box) this.restore(-1);
  }

  // ---- Pictures ----

  /** The square from 0,0 to 1,1 as a box in the drawing. */
  private square({ x, y, w, h }: Part): Matrix {
    return joined([w, 0, 0, h, x, y], this.matrix);
  }

  /** Draws whatever pictures were waiting for more. */
  flush() {
    const { held } = this;
    this.held = null;
    if (held) this.surface.blend(held.blend, held.m, held.clips);
  }

  /** Fills a box with the brush, mixed as one of Windows' raster operations says (the part of it for P and D). */
  private fillBox({ x, y, w, h }: Part, eight: number) {
    this.fill(this.shape().box(x, y, x + w, y + h), this.s.brush, (eight & 3) | ((eight >> 2) & 12));
  }

  /**
   * Draws part of a picture in a box, mixed with what's below and the brush as `rop` says. `cache`
   * keeps the picture ready for the next time under `key`.
   */
  picture(pixels: Pixels | null, from: Part, to: Part, rop: number, ready: (pixels: Pixels) => CanvasImageSource) {
    const eight = (rop >>> 16) & 255;
    if (this.recording) return;
    if (((eight >> 2) & 0x33) === (eight & 0x33)) return this.fillBox(to, eight);
    if (!pixels) return;
    const m = this.square(to);
    const { clips, brush } = this.s;
    const inside = this.held && this.held.clips === clips && this.held.m.every((n, i) => Math.abs(n - m[i]) < 1.5);
    if (eight === 0xcc) {
      // It covers whatever was waiting there.
      if (inside) this.held = null;
      this.flush();
      this.surface.clips = clips;
      return this.surface.image(ready(pixels), from, m);
    }
    const part = boxPart(pixels, from);
    const same = inside && this.held!.blend.width === part.width && this.held!.blend.height === part.height;
    if (!same) this.flush();
    const color = brush.kind === 'solid' || brush.kind === 'hatch' ? brush.color : BLACK;
    this.held = { blend: blended(eight, part, color, same ? this.held!.blend : undefined), m, clips };
  }

  /** Draws part of a picture that's see-through in places, or all over. */
  clearPicture(source: CanvasImageSource, from: Part, to: Part | Matrix, alpha = 1) {
    if (this.recording) return;
    this.flush();
    this.surface.clips = this.s.clips;
    this.surface.image(source, from, 'x' in to ? this.square(to) : joined(to, this.matrix), alpha);
  }

  /** Colors running across a box or down it. */
  gradient({ l, t, r, b }: Box, from: Rgb, to: Rgb, down: boolean) {
    if (this.recording) return;
    const { ctx } = this.surface;
    const [x1, y1] = moved(this.matrix, l, t);
    const [x2, y2] = down ? moved(this.matrix, l, b) : moved(this.matrix, r, t);
    let paint: Paint = css(from);
    if (ctx && [x1, y1, x2, y2].every(Number.isFinite)) {
      paint = ctx.createLinearGradient(x1, y1, x2, y2);
      paint.addColorStop(0, css(from));
      paint.addColorStop(1, css(to));
    }
    this.flush();
    this.surface.clips = this.s.clips;
    this.surface.fill(this.shape().box(l, t, r, b), 'nonzero', paint);
  }

  /** A triangle with a color at each corner, running into each other. */
  triangle(corners: { x: number; y: number; color: Rgb }[]) {
    if (this.recording) return;
    this.flush();
    this.surface.clips = this.s.clips;
    const at = corners.map(({ x, y }) => moved(this.matrix, x, y));
    const box = new Outline().poly(at, true).bounds();
    if (!box) return;
    const [[ax, ay], [bx, by], [cx, cy]] = at;
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
    const x0 = Math.max(0, Math.floor(box.l));
    const y0 = Math.max(0, Math.floor(box.t));
    const w = Math.min(this.surface.width, Math.ceil(box.r)) - x0;
    const h = Math.min(this.surface.height, Math.ceil(box.b)) - y0;
    if (!area || !(w > 0) || !(h > 0)) return;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const [px, py] = [x0 + x + 0.5, y0 + y + 0.5];
        const u = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area;
        const v = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area;
        const q = 1 - u - v;
        if (u < -1e-9 || v < -1e-9 || q < -1e-9) continue;
        const p = (y * w + x) * 4;
        for (let i = 0; i < 3; i++) data[p + i] = corners[0].color[i] * u + corners[1].color[i] * v + corners[2].color[i] * q;
        data[p + 3] = 255;
      }
    this.surface.with(box, (ctx) => ctx.drawImage(canvasOf({ width: w, height: h, data }), x0, y0));
  }
}
