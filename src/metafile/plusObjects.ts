/**
 * Reads what EMF+ commands draw with: brushes, pens, paths, regions, pictures and fonts. Each comes
 * in a command of its own, and the ones that draw name it by number.
 */
import { blankPixels, type Pixels } from './bitmap';
import type { Part } from './gdi';
import { IDENTITY, Outline, type Matrix, type Point } from './geometry';
import type { Reader } from './reader';

/** How solid it is, red, green and blue: a byte each, from the top one down. */
export type Argb = number;
/** Where a color is, from 0 to 1. */
export type Stop = readonly [at: number, color: Argb];

export interface Path {
  points: Point[];
  /** What each point does: 0 starts a figure, 1 is a line there, 3 is one of a curve's three; with 0x80, the figure's closed. */
  kinds: number[];
  winding: boolean;
}

export type PlusBrush =
  | { is: 'solid'; color: Argb }
  | { is: 'hatch'; style: number; ink: Argb; paper: Argb }
  | { is: 'texture'; wrap: number; m: Matrix; image: PlusImage }
  /** Colors running across a box, from its left to its right. */
  | { is: 'linear'; wrap: number; m: Matrix; box: Part; stops: Stop[] }
  /**
   * Colors running in from an outline (one for each of its points) to its middle. `stops`: the
   * colors on the way in, whatever the edge's; or else `shares`, how much of them is the middle's.
   */
  | {
      is: 'burst';
      wrap: number;
      m: Matrix;
      path: Path;
      edge: Argb[];
      center: Point;
      color: Argb;
      stops: Stop[] | null;
      shares: Point[];
      /** How far out from the middle its color goes, as a part of the way. */
      focus: number;
    };

/** An arrowhead or the like: `path` is for a line that comes up to 0,0 from below and is 1 wide. */
export interface LineEnd {
  path: Path;
  /** Filled in, or else drawn along with a line as wide as the pen. */
  filled: boolean;
  /** How much of the line it takes the place of, in times its width. */
  inset: number;
}

export interface PlusPen {
  /** Without one, it draws nothing. */
  brush: PlusBrush | null;
  width: number;
  /** What the width is counted in: see `perUnit` in emfplus.ts. */
  unit: number;
  join: CanvasLineJoin;
  miter: number;
  /** How the line starts and ends: a number for one of the usual ways. */
  start: number | LineEnd;
  end: number | LineEnd;
  /** Its dashes and gaps, and where in them it starts: all times its width. */
  dash: number[];
  offset: number;
  dashEnd: number;
  /** Drawn inside the edge of a closed shape, rather than on it. */
  inside: boolean;
}

export type Region =
  | { is: 'all' }
  | { is: 'none' }
  | { is: 'box'; box: Part }
  | { is: 'path'; path: Path }
  /** `how` two of them go together: 1 in both, 2 in either, 3 in one only, 4 in the first only, 5 in the second only. */
  | { is: 'mix'; how: number; a: Region; b: Region };

/** `at`: where it is in the metafile, which is what its decoded picture goes by. */
export type PlusImage =
  /** A PNG, a JPEG, another metafile: a whole file. */
  { is: 'file'; at: number; bytes: Uint8Array } | { is: 'dots'; at: number; read: () => Pixels | null };

export interface PlusFont {
  name: string;
  size: number;
  unit: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikeout: boolean;
}

/** How text is laid out in its box. */
export interface PlusFormat {
  rightToLeft: boolean;
  downwards: boolean;
  wraps: boolean;
  /** 0 at the start, 1 in the middle, 2 at the end: along the lines, and across them. */
  align: number;
  across: number;
  /** Space kept free before and after a line, in times the font's size. */
  before: number;
  after: number;
}

export interface PlusObjects {
  1: PlusBrush;
  2: PlusPen;
  3: Path;
  4: Region;
  5: PlusImage;
  6: PlusFont;
  7: PlusFormat;
}
export const [BRUSH, PEN, PATH, REGION, IMAGE, FONT, FORMAT] = [1, 2, 3, 4, 5, 6, 7] as const;

export const readMatrix = (r: Reader): Matrix => [r.f32(), r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
const fractions = (r: Reader, n = r.u32()) => r.list(n, 4, () => r.f32());
const colors = (r: Reader, n: number) => r.list(n, 4, () => r.u32());

/** How points and boxes are written: as whole numbers, or as steps from the one before. */
const [WHOLE, STEPS] = [0x4000, 0x800];

/** A step: one byte, or two if the first bit says so, the higher one first. */
function step(r: Reader): number {
  const byte = r.u8();
  return byte & 0x80 ? ((((byte & 0x7f) << 8) | r.u8()) << 17) >> 17 : (byte << 25) >> 25;
}

export function readPoints(r: Reader, n: number, flags: number): Point[] {
  let [x, y] = [0, 0];
  if (flags & STEPS) return r.list(n, 2, (): Point => [(x += step(r)), (y += step(r))]);
  return flags & WHOLE ? r.list(n, 4, (): Point => [r.i16(), r.i16()]) : r.list(n, 8, (): Point => [r.f32(), r.f32()]);
}

export const readBox = (r: Reader, whole = false): Part =>
  whole ? { x: r.i16(), y: r.i16(), w: r.i16(), h: r.i16() } : { x: r.f32(), y: r.f32(), w: r.f32(), h: r.f32() };

function readPath(r: Reader): Path {
  r.u32();
  const [n, flags] = [r.u32(), r.u32()];
  const points = readPoints(r, n, flags);
  const kinds: number[] = [];
  // Point by point, or how many of the same kind come next.
  if (flags & 0x1000)
    while (kinds.length < points.length && r.left > 1) {
      const [run, kind] = [r.u8() & 63, r.u8()];
      for (let i = 0; i < run; i++) kinds.push(kind);
    }
  else for (let i = 0; i < points.length; i++) kinds.push(r.u8());
  return { points, kinds, winding: !!(flags & 0x2000) };
}

/** A path where `m` takes it. */
export function outlineOf({ points, kinds }: Path, m: Matrix): Outline {
  const shape = new Outline(m);
  for (let i = 0; i < points.length; i++) {
    const kind = kinds[i] & 7;
    if (!i || !kind) shape.move(...points[i]);
    else if (kind === 3 && i + 2 < points.length) {
      shape.curve(...points[i], ...points[i + 1], ...points[i + 2]);
      i += 2;
    } else shape.line(...points[i]);
    if (kinds[i] & 0x80) shape.close();
  }
  return shape;
}

const channels = (c: Argb) => [c >>> 24, (c >> 16) & 255, (c >> 8) & 255, c & 255];

/** A color on the way from `a` (at 0) to `b` (at 1). */
export function between(a: Argb, b: Argb, share: number): Argb {
  const [from, to] = [channels(a), channels(b)];
  const at = Math.max(0, Math.min(1, share));
  return from.reduce((color, n, i) => (color << 8) | Math.round(n + (to[i] - n) * at), 0) >>> 0;
}

/** How a gradient's colors change on the way: `shares` of the last one, or its own colors. */
function readBlend(r: Reader, flags: number): { shares: Point[]; stops: Stop[] | null } {
  const count = () => Math.min(r.u32(), Math.floor(r.left / 8));
  let shares: Point[] = [
    [0, 0],
    [1, 1],
  ];
  let stops: Stop[] | null = null;
  if (flags & 8) {
    const n = count();
    const [at, share] = [fractions(r, n), fractions(r, n)];
    if (n > 1) shares = at.map((p, i) => [p, share[i]]);
  }
  if (flags & 4) {
    const n = count();
    const [at, color] = [fractions(r, n), colors(r, n)];
    if (n > 1) stops = at.map((p, i) => [p, color[i]]);
  }
  return { shares, stops };
}

function readBrush(r: Reader): PlusBrush | null {
  r.u32();
  const kind = r.u32();
  if (kind === 0) return { is: 'solid', color: r.u32() };
  if (kind === 1) return { is: 'hatch', style: r.u32(), ink: r.u32(), paper: r.u32() };
  const [flags, wrap] = [r.u32(), r.u32()];
  const turned = () => (flags & 2 ? readMatrix(r) : IDENTITY);
  if (kind === 2) {
    const m = turned();
    const image = readImage(r);
    return image && { is: 'texture', wrap, m, image };
  }
  if (kind === 3) {
    const color = r.u32();
    const [center] = readPoints(r, 1, 0);
    const edge = colors(r, r.u32());
    const n = r.u32();
    const start = r.at;
    let path: Path;
    if (flags & 1) {
      path = readPath(r);
      r.at = start + n;
    } else {
      const points = readPoints(r, n, 0);
      path = { points, kinds: points.map((_, i) => (i ? 1 : 0)), winding: false };
    }
    const m = turned();
    const blend = readBlend(r, flags);
    // Across and down on their own; that they differ is as good as unheard of.
    const focus = flags & 0x40 && r.u32() ? Math.min(0.999, Math.max(0, r.f32())) : 0;
    return center && path.points.length > 1 ? { is: 'burst', wrap, m, path, edge, center, color, focus, ...blend } : null;
  }
  if (kind !== 4) return null;
  const box = readBox(r);
  const [from, to] = [r.u32(), r.u32()];
  r.skip(8);
  const m = turned();
  const { shares, stops } = readBlend(r, flags);
  return { is: 'linear', wrap, m, box, stops: stops ?? shares.map(([at, share]) => [at, between(from, to, share)]) };
}

/** Points joined by lines, as a path of one figure. */
const lines = (points: Point[], closed: boolean): Path => ({
  points,
  kinds: points.map((_, i) => (i ? 1 : 0) | (closed && i === points.length - 1 ? 0x80 : 0)),
  winding: false,
});

function readLineEnd(r: Reader): LineEnd | null {
  r.u32();
  const kind = r.u32();
  if (kind === 1) {
    // An arrow, by its measurements.
    const [w, h, notch] = [r.f32() / 2, r.f32(), r.f32()];
    const filled = !!r.u32();
    r.skip(16);
    const scale = r.f32() || 1;
    const points: Point[] = filled
      ? [
          [0, 0],
          [-w, -h],
          [0, notch - h],
          [w, -h],
        ]
      : [
          [-w, -h],
          [0, 0],
          [w, -h],
        ];
    return { path: scaled(lines(points, filled), scale), filled, inset: filled ? Math.max(0, h - notch) * scale : 0 };
  }
  if (kind) return null;
  const flags = r.u32();
  r.u32();
  const inset = r.f32();
  r.skip(16);
  const scale = r.f32() || 1;
  r.skip(16 + 4);
  const path = flags & 3 ? readPath(r) : null;
  return path && { path: scaled(path, scale), filled: !!(flags & 1), inset: inset * scale };
}
const scaled = (path: Path, by: number): Path => ({ ...path, points: path.points.map(([x, y]) => [x * by, y * by]) });

/** The dashes of the usual kinds of line, by number: dash, dot, dash dot, dash dot dot. */
const DASHES = [[], [3, 1], [1, 1], [3, 1, 1, 1], [3, 1, 1, 1, 1, 1]];
const JOINS: CanvasLineJoin[] = ['miter', 'bevel', 'round', 'miter'];

function readPen(r: Reader): PlusPen {
  r.skip(8);
  const [flags, unit, width] = [r.u32(), r.u32(), r.f32()];
  /** What comes next, if the flags say it's there. */
  const next = <T>(flag: number, read: () => T, or: T): T => (flags & flag ? read() : or);
  const end = (or: number | LineEnd) => {
    const size = r.u32();
    const start = r.at;
    const own = readLineEnd(r);
    r.at = start + size;
    return own ?? or;
  };
  const m = next(1, () => readMatrix(r), IDENTITY);
  let starts: number | LineEnd = next(2, () => r.i32(), 0);
  let ends: number | LineEnd = next(4, () => r.i32(), 0);
  const join = JOINS[next(8, () => r.i32(), 0)] ?? 'miter';
  const miter = Math.max(
    1,
    next(0x10, () => r.f32(), 10),
  );
  const style = next(0x20, () => r.i32(), 0);
  const dashEnd = next(0x40, () => r.i32(), 0);
  const offset = next(0x80, () => r.f32(), 0);
  const given = next(0x100, () => fractions(r), []);
  const inside = next(0x200, () => r.i32() === 1, false);
  next(0x400, () => fractions(r), []);
  starts = next(0x800, () => end(0), starts);
  ends = next(0x1000, () => end(0), ends);
  const dash = given.length ? given.map(Math.abs) : (DASHES[style] ?? []);
  return {
    brush: readBrush(r),
    width: width * (flags & 1 ? Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1 : 1),
    unit,
    join,
    miter,
    start: starts,
    end: ends,
    dash,
    offset,
    dashEnd,
    inside,
  };
}

function readRegion(r: Reader): Region {
  r.skip(8);
  const node = (deep: number): Region => {
    const kind = r.u32();
    if (kind >= 1 && kind <= 5 && deep < 1000 && r.left) return { is: 'mix', how: kind, a: node(deep + 1), b: node(deep + 1) };
    if (kind === 0x10000000) return { is: 'box', box: readBox(r) };
    if (kind === 0x10000001) {
      const size = r.u32();
      const start = r.at;
      const path = readPath(r);
      r.at = start + size;
      return { is: 'path', path };
    }
    return { is: kind === 0x10000002 ? 'none' : 'all' };
  };
  return node(0);
}

function readImage(r: Reader): PlusImage | null {
  r.u32();
  const kind = r.u32();
  // Another metafile. It's whatever is left: some give its size wrong.
  if (kind === 2) return { is: 'file', at: 0, bytes: r.skip(8).take8(r.left) };
  if (kind !== 1) return null;
  const [width, height, stride, format, packed] = [r.i32(), r.i32(), r.i32(), r.u32(), r.u32()];
  if (packed || !width) return { is: 'file', at: 0, bytes: r.take8(r.left) };
  const start = r.at;
  return {
    is: 'dots',
    at: 0,
    read: () => {
      r.at = start;
      return readDots(r, width, height, stride, format);
    },
  };
}

/** A picture's dots, a row after another from the top down. */
function readDots(r: Reader, width: number, height: number, stride: number, format: number): Pixels | null {
  const bits = (format >> 8) & 255;
  const palette = format & 0x10000 ? (r.u32(), colors(r, r.u32())) : null;
  const rows = r.take8(r.left);
  const out = rows.length ? blankPixels(width, height) : null;
  const row = Math.abs(stride) || ((width * bits + 31) >> 5) * 4;
  // More than a byte for each of a color's parts is as good as unheard of.
  if (!out || (palette ? bits > 8 : ![16, 24, 32].includes(bits))) return null;
  const { data } = out;
  /** Whether it says how solid each dot is, and whether its colors are less for it already. */
  const [solid, less] = [!!(format & 0x40000), !!(format & 0x80000)];
  const bytes = bits >> 3;
  const five = (n: number) => (n & 31) * 8.226;
  for (let y = 0; y < height; y++) {
    const from = (stride < 0 ? height - 1 - y : y) * row;
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      const at = from + ((x * bits) >> 3);
      if (at + bytes > rows.length || at >= rows.length) break;
      let alpha = 255;
      if (palette) {
        const color = palette[(rows[at] >> (8 - bits - ((x * bits) & 7))) & ((1 << bits) - 1)] ?? 0;
        data[p] = (color >> 16) & 255;
        data[p + 1] = (color >> 8) & 255;
        data[p + 2] = color & 255;
        alpha = color >>> 24;
      } else if (bits === 16) {
        const n = rows[at] | (rows[at + 1] << 8);
        const kind = format & 255;
        if (kind === 4) data[p] = data[p + 1] = data[p + 2] = n >> 8;
        else {
          data[p] = five(n >> (kind === 6 ? 11 : 10));
          data[p + 1] = kind === 6 ? ((n >> 5) & 63) * 4.048 : five(n >> 5);
          data[p + 2] = five(n);
          if (solid) alpha = n >> 15 ? 255 : 0;
        }
      } else {
        if (solid && bytes === 4) alpha = rows[at + 3];
        const by = less && alpha ? 255 / alpha : 1;
        data[p] = rows[at + 2] * by;
        data[p + 1] = rows[at + 1] * by;
        data[p + 2] = rows[at] * by;
      }
      data[p + 3] = alpha;
    }
  }
  return out;
}

function readFont(r: Reader): PlusFont {
  r.u32();
  const [size, unit, style] = [r.f32(), r.u32(), r.i32()];
  r.u32();
  const name = String.fromCharCode(...r.list(Math.min(r.u32(), 64), 2, () => r.u16()));
  return {
    name: name.split('\0')[0],
    size,
    unit,
    bold: !!(style & 1),
    italic: !!(style & 2),
    underline: !!(style & 4),
    strikeout: !!(style & 8),
  };
}

function readFormat(r: Reader): PlusFormat {
  r.u32();
  const flags = r.u32();
  r.u32();
  const [align, across] = [r.u32(), r.u32()];
  r.skip(16);
  return {
    rightToLeft: !!(flags & 1),
    downwards: !!(flags & 2),
    wraps: !(flags & 0x1000),
    align,
    across,
    before: r.f32(),
    after: r.f32(),
  };
}

const READ: { [K in keyof PlusObjects]: (r: Reader) => PlusObjects[K] | null } = {
  1: readBrush,
  2: readPen,
  3: readPath,
  4: readRegion,
  5: readImage,
  6: readFont,
  7: readFormat,
};

/** One that's been read, and its kind: the number above. */
export type PlusObject = { [K in keyof PlusObjects]: { kind: K; value: PlusObjects[K] } }[keyof PlusObjects];

/** The picture in one that has any. */
export function imageIn({ kind, value }: PlusObject): PlusImage | null {
  if (kind === IMAGE) return value;
  const brush = kind === BRUSH ? value : kind === PEN ? value.brush : null;
  return brush?.is === 'texture' ? brush.image : null;
}

/** Reads one, which is `at` in the file. */
export function readObject(kind: number, r: Reader, at: number): PlusObject | null {
  const value = READ[kind as keyof PlusObjects]?.(r);
  if (!value) return null;
  const object = { kind, value } as PlusObject;
  const image = imageIn(object);
  if (image) image.at = at;
  return object;
}
