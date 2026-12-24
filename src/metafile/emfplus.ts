/**
 * Plays EMF+, the newer commands an EMF file can have: those of Windows' GDI+, which Office and
 * .NET programs draw with. They're in comments between the old ones. Most of the old ones then are
 * the same drawing once more, for programs that don't know these.
 */
import type { Part } from './gdi';
import { IDENTITY, joined, moved, Outline, scaleOf, type Box, type Matrix, type Point } from './geometry';
import type { Pictures } from './pictures';
import {
  BRUSH,
  FONT,
  FORMAT,
  IMAGE,
  outlineOf,
  PATH,
  PEN,
  readBox,
  readMatrix,
  readObject,
  readPoints,
  REGION,
  type LineEnd,
  type Path,
  type PlusBrush,
  type PlusFont,
  type PlusFormat,
  type PlusImage,
  type PlusObject,
  type PlusObjects,
  type PlusPen,
  type Region,
} from './plusObjects';
import { paintOf, plainColor, type Picture } from './plusPaint';
import { Reader } from './reader';
import { combined, DIFF, type Clip, type Surface } from './surface';
import { fontMeasurer, lettersAs, readable, setLine, shapes, type Font } from './text';

export interface PlusCommand {
  /** Its number, from 0x4001 on: above all the old ones'. */
  what: number;
  flags: number;
  /** Where it is in the file: its picture, if it has one, goes by this. */
  at: number;
  data: Uint8Array;
}

const SIGNATURE = 0x2b464d45;
const [HEADER, GET_DC] = [0x4001, 0x4004];
export const OBJECT = 0x4008;

/** Finds the EMF+ commands in a file, comment by comment. */
export class PlusReader {
  private started = false;
  /** Whether the old commands that come next belong to the drawing: all of them, or where the new ones leave it to them. */
  old = true;
  /** A big object that comes in several commands: what's still to come of it, and its parts so far. */
  private joining: { command: PlusCommand; left: number; parts: Uint8Array[] } | null = null;

  /** The commands in a comment that is `at` in the file; null if there's something else in it. */
  read(comment: Uint8Array, at: number): PlusCommand[] | null {
    const r = new Reader(comment);
    if (r.u32() !== SIGNATURE) return null;
    const out: PlusCommand[] = [];
    while (r.left >= 12) {
      const start = r.at;
      const [what, flags, size, length] = [r.u16(), r.u16(), r.u32(), r.u32()];
      if (what === HEADER) this.started = true;
      if (!this.started) return null;
      const command = this.whole({ what, flags, at: at + start, data: r.part(r.at, length) });
      if (command) out.push(command);
      this.old = what === GET_DC;
      r.at = start + Math.max(12, size);
    }
    return out;
  }

  /** A command that's all there: itself, or what it's the last part of. */
  private whole(command: PlusCommand): PlusCommand | null {
    const before = this.joining;
    this.joining = null;
    if (command.what !== OBJECT) return command;
    const more = !!(command.flags & 0x8000);
    const flags = command.flags & 0x7fff;
    const same = before && before.command.flags === flags ? before : null;
    if (!more && !same) return command;
    const joining = same ?? { command: { ...command, flags }, left: new Reader(command.data).u32(), parts: [] };
    const part = more ? command.data.subarray(4) : command.data;
    joining.parts.push(part);
    joining.left -= part.length;
    if (more && joining.left > 0) {
      this.joining = joining;
      return null;
    }
    const data = new Uint8Array(joining.parts.reduce((sum, p) => sum + p.length, 0));
    let to = 0;
    for (const p of joining.parts) {
      data.set(p, to);
      to += p.length;
    }
    return { ...joining.command, data };
  }
}

interface State {
  world: Matrix;
  /** How many of the screen's dots one of the page's units is, across and down. */
  page: Point;
  /** Where a drawing inside of this one is. */
  base: Matrix;
  clips: readonly Clip[];
}

/** How many dots one of each unit is on a screen with so many to an inch: the drawing's own, a dot (two of them), a point, an inch, 1/300 of one, a millimeter. */
const perUnit = (unit: number, inch: number) => [1, 1, 1, inch / 72, inch, inch / 300, inch / 25.4][unit] ?? 1;

/** Ways a line can end that a canvas knows, by number, and the shapes of the others. */
const ENDS: CanvasLineCap[] = ['butt', 'square', 'round'];
const shapeOf = (points: Point[], inset = 0): LineEnd => ({
  path: { points, kinds: points.map((_, i) => (i ? 1 : 0)), winding: true },
  filled: true,
  inset,
});
const box = (l: number, t: number, r: number, b: number): Point[] => [
  [l, t],
  [r, t],
  [r, b],
  [l, b],
];
const FIGURES: Record<number, LineEnd> = {
  1: shapeOf(box(-0.5, 0, 0.5, 0.5)),
  3: shapeOf([
    [-0.5, 0],
    [0, 0.5],
    [0.5, 0],
  ]),
  0x11: shapeOf(box(-0.75, -0.75, 0.75, 0.75)),
  0x13: shapeOf([
    [-1, 0],
    [0, -1],
    [1, 0],
    [0, 1],
  ]),
  // An arrow comes to a point where the line ends, which stops before that.
  0x14: shapeOf(
    [
      [0, 0],
      [-1, -1.75],
      [1, -1.75],
    ],
    1.2,
  ),
};
/** The round ones, by how far out they go. */
const DISCS: Record<number, number> = { 2: 0.5, 0x12: 1 };

/** A line of text as several no wider than `most`: it's only broken between words. */
function broken(line: string, most: number, width: (text: string) => number): string[] {
  const out: string[] = [];
  let now = '';
  for (const word of line.match(/\s*\S+/g) ?? []) {
    if (now && width(now + word) > most) {
      out.push(now);
      now = word.trimStart();
    } else now += word;
  }
  return [...out, now];
}

/** Runs one command at a time. `toCanvas` takes the dots of the screen the picture was made on to the canvas's. */
export function plusPlayer(surface: Surface, toCanvas: Matrix, pictures: Pictures): (command: PlusCommand) => void {
  const objects = new Map<number, PlusObject>();
  const saved = new Map<number, State>();
  const measure = fontMeasurer();
  let s: State = { world: IDENTITY, page: [1, 1], base: IDENTITY, clips: [] };
  let inch: Point = [96, 96];
  let m: Matrix | null = null;
  let r = new Reader(new Uint8Array());
  let flags = 0;

  const object = <K extends keyof PlusObjects>(kind: K, n = flags): PlusObjects[K] | undefined => {
    const found = objects.get(n & 255);
    return found?.kind === kind ? (found.value as PlusObjects[K]) : undefined;
  };
  const pageOf = ({ page }: State): Matrix => [page[0], 0, 0, page[1], 0, 0];
  /** From the drawing's own coordinates to the canvas. */
  const matrix = () => (m ??= [pageOf(s), s.base, toCanvas].reduce(joined, s.world));
  const change = (next: Partial<State>) => {
    s = { ...s, ...next };
    m = null;
  };
  /** Moves, scales or turns what follows: after what's done already, or before it. */
  const turn = (by: Matrix) => change({ world: flags & 0x2000 ? joined(s.world, by) : joined(by, s.world) });

  const shape = () => new Outline(matrix());
  const brush = (): PlusBrush | undefined => {
    const n = r.u32();
    return flags & 0x8000 ? { is: 'solid', color: n } : object(BRUSH, n);
  };
  const box = () => readBox(r, !!(flags & 0x4000));
  const boxes = () => {
    const n = r.u32();
    return r.list(n, flags & 0x4000 ? 8 : 16, box);
  };
  const points = (n = r.u32()) => readPoints(r, n, flags);
  const around = ({ x, y, w, h }: Part) => shape().box(x, y, x + w, y + h);

  // ---- Pictures ----

  /** A picture ready to draw, and the box it's in, in its own dots. A drawing is made as many times bigger as `by` says. */
  const pictureOf = (image: PlusImage, by: Point = [1, 1]): { picture: Picture; box: Box } | null => {
    const whole = (picture: Picture) => ({ picture, box: { l: 0, t: 0, r: picture.width, b: picture.height } });
    if (image.is === 'dots') {
      const pixels = pictures.at(image.at, image.read);
      return pixels && whole(pictures.ready(pixels));
    }
    const drawing = pictures.drawings.get(image.at);
    if (drawing) {
      const { box } = drawing;
      return { picture: drawing.at((box.r - box.l) * by[0], (box.b - box.t) * by[1]), box };
    }
    const file = pictures.files.get(image.at);
    return file ? whole(file) : null;
  };

  /** Draws part of a picture where `to` takes the square from 0,0 to 1,1. */
  const draw = (image: PlusImage | undefined, from: Part, to: Matrix) => {
    if (!image || !(from.w > 0) || !(from.h > 0)) return;
    const found = pictureOf(image, [Math.hypot(to[0], to[1]) / from.w, Math.hypot(to[2], to[3]) / from.h]);
    if (!found) return;
    const { picture, box: all } = found;
    // Only what the picture has can be drawn, in its part of the square.
    const [l, t] = [Math.max(from.x, all.l), Math.max(from.y, all.t)];
    const [w, h] = [Math.min(from.x + from.w, all.r) - l, Math.min(from.y + from.h, all.b) - t];
    if (!(w > 0) || !(h > 0)) return;
    const [across, down] = [picture.width / (all.r - all.l), picture.height / (all.b - all.t)];
    surface.clips = s.clips;
    surface.image(
      picture,
      { x: (l - all.l) * across, y: (t - all.t) * down, w: w * across, h: h * down },
      joined([w / from.w, 0, 0, h / from.h, (l - from.x) / from.w, (t - from.y) / from.h], to),
    );
  };

  // ---- Shapes ----

  const paint = (with_: PlusBrush, area: Box) => paintOf(with_, matrix(), area, surface, (image) => pictureOf(image)?.picture ?? null);

  const fill = (outline: Outline, with_: PlusBrush | undefined, winding = false, clips = s.clips) => {
    const area = outline.bounds();
    const color = with_ && area && paint(with_, area);
    if (!color) return;
    surface.clips = clips;
    surface.fill(outline, winding ? 'nonzero' : 'evenodd', color);
  };

  const stroke = (outline: Outline, pen: PlusPen | undefined) => {
    const area = outline.bounds();
    if (!pen?.brush || !area) return;
    // Its width goes along with the drawing, or not at all; and it's never too thin to see.
    const scale = pen.unit ? perUnit(pen.unit, inch[0]) * scaleOf(toCanvas) : scaleOf(matrix());
    let width = Math.max(1, pen.width * scale);
    const color = paint(pen.brush, { l: area.l - width, t: area.t - width, r: area.r + width, b: area.b + width });
    if (!color) return;
    const { dash, start, end } = pen;
    // Dashes end alike all along, and the line's own ends are theirs.
    const plain = dash.length ? pen.dashEnd : start === end && typeof end === 'number' ? end : -1;
    const cap = ENDS[plain] ?? (dash.length ? 'round' : 'butt');
    // Round and square ends stick out of the dashes, which are shorter for it.
    const out = cap === 'butt' ? 0 : 1;
    const ends = (ENDS[plain] && !dash.length ? [] : outline.ends()).flatMap(({ at, way, last }) => {
      // Up in the end's own shape is where the line goes.
      const [cos, sin] = [Math.cos(way) * width, Math.sin(way) * width];
      const to: Matrix = [-sin, cos, cos, sin, ...at];
      const how = last ? end : start;
      if (typeof how === 'number' && DISCS[how]) {
        const by = DISCS[how];
        return { to, inset: 0, filled: true, shape: new Outline(to).ellipse(-by, -by, by, by) };
      }
      const { path, filled, inset } = typeof how === 'object' ? how : (FIGURES[how] ?? {});
      return path ? { to, inset, filled, shape: outlineOf(path, to) } : [];
    });
    let clips = s.clips;
    if (pen.inside && !outline.ends().length) {
      // Twice as wide, but only the half inside the shape is seen.
      clips = [...clips, { outline, rule: 'evenodd' }];
      width *= 2;
    }
    // The line stops where its end takes over; and one that's see-through must not show through there twice.
    const clear = pen.brush.is === 'solid' && pen.brush.color >>> 24 < 255;
    for (const { to, inset = 0, filled, shape: own } of ends) {
      if (inset > 0) clips = [...clips, { outline: surface.everything().with(new Outline(to).box(-1, -inset, 1, 1)), rule: 'evenodd' }];
      if (clear && filled) clips = [...clips, { outline: surface.everything().with(own), rule: 'evenodd' }];
    }
    surface.clips = clips;
    surface.stroke(outline, color, {
      width,
      cap,
      join: pen.join,
      miter: pen.miter,
      dash: dash.map((n, i) => (i % 2 ? n + out : Math.max(0.01, n - out)) * width),
      offset: pen.offset * width,
    });
    surface.clips = s.clips;
    for (const { filled, shape: own } of ends)
      if (filled) surface.fill(own, 'nonzero', color);
      else surface.stroke(own, color, { width, cap: 'butt', join: 'miter', miter: 10, dash: [] });
  };

  /** Part of the ellipse in a box, from an angle on: in degrees, clockwise from three o'clock. */
  const arc = ({ x, y, w, h }: Part, from: number, sweep: number, pie: boolean) => {
    const [rx, ry] = [w / 2, h / 2];
    const [cx, cy] = [x + rx, y + ry];
    // They're as they're seen; an ellipse's own are those of the circle it's stretched from.
    const own = (degrees: number) => {
      const seen = (degrees * Math.PI) / 180;
      const a = Math.atan2(Math.sin(seen) * rx, Math.cos(seen) * ry);
      return a + Math.round((seen - a) / (2 * Math.PI)) * 2 * Math.PI;
    };
    const whole = Math.abs(sweep) >= 360;
    const start = own(from);
    const by = whole ? 2 * Math.PI : own(from + sweep) - start;
    const first: Point = [cx + rx * Math.cos(start), cy + ry * Math.sin(start)];
    const outline = shape();
    if (pie && !whole) outline.move(cx, cy).line(...first);
    else outline.move(...first);
    outline.arc(cx, cy, rx, ry, start, by);
    return pie || whole ? outline.close() : outline;
  };

  /** A round line through points: `n` pieces of it from the one numbered `from` on. */
  const curve = (all: Point[], tension: number, closed: boolean, from = 0, n = closed ? all.length : all.length - 1) => {
    const outline = shape();
    if (all.length < 2) return outline;
    const at = (i: number) => (closed ? all[(i + all.length) % all.length] : all[Math.max(0, Math.min(all.length - 1, i))]);
    const by = tension / 3;
    outline.move(...at(from));
    for (let i = from; i < Math.min(from + n, from + all.length); i++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      outline.curve(b[0] + (c[0] - a[0]) * by, b[1] + (c[1] - a[1]) * by, c[0] - (d[0] - b[0]) * by, c[1] - (d[1] - b[1]) * by, ...c);
    }
    return closed ? outline.close() : outline;
  };

  // ---- Clips ----

  const clipsOf = (region: Region): readonly Clip[] => {
    if (region.is === 'all') return [];
    if (region.is === 'none') return [{ outline: new Outline(), rule: 'nonzero' }];
    if (region.is === 'box') return [{ outline: around(region.box), rule: 'nonzero' }];
    if (region.is === 'path') return clipOf(region.path);
    const [a, b] = [clipsOf(region.a), clipsOf(region.b)];
    return region.how === 5 ? combined(b, a, DIFF, surface.everything()) : combined(a, b, region.how, surface.everything());
  };
  const clipOf = (path: Path): readonly Clip[] => [{ outline: outlineOf(path, matrix()), rule: path.winding ? 'nonzero' : 'evenodd' }];
  /** Clips what follows: to these alone, or together with those there are. */
  const clip = (clips: readonly Clip[] | undefined) => {
    if (!clips) return;
    const how = (flags >> 8) & 15;
    const all = surface.everything();
    change({ clips: !how ? clips : how === 5 ? combined(clips, s.clips, DIFF, all) : combined(s.clips, clips, how, all) });
  };

  // ---- Text ----

  /** What a font measures, how big it is on the canvas, and how much bigger that is than in the drawing. */
  const fontOf = (font: PlusFont, to: Matrix) => {
    const look: Font = {
      height: 0,
      width: 0,
      turn: 0,
      weight: font.bold ? 700 : 400,
      italic: font.italic,
      underline: font.underline,
      strikeout: font.strikeout,
      charset: 1,
      family: 0,
      name: font.name,
    };
    const scale = scaleOf(to);
    // A size in points or the like stays that on the page, whatever the page counts in. In dots, it goes along with it.
    const size = font.size * (font.unit > 2 ? perUnit(font.unit, inch[1]) / s.page[1] : 1);
    return { look, metrics: measure(look), size: size * scale, scale };
  };
  /** Lets go of the size in a matrix, which the font has instead, and starts at a point. */
  const lineAt = (to: Matrix, scale: number, x: number, y: number): Matrix => [
    to[0] / scale,
    to[1] / scale,
    to[2] / scale,
    to[3] / scale,
    ...moved(to, x, y),
  ];

  const text = (given: string, font: PlusFont, format: PlusFormat | undefined, place: Part, with_: PlusBrush) => {
    // Lines that run down are the same in a box that's turned.
    const down = format?.downwards;
    const to = down ? joined([0, 1, -1, 0, place.x + place.w, place.y], matrix()) : matrix();
    const { x, y, w, h } = down ? { x: 0, y: 0, w: place.h, h: place.w } : place;
    const { look, metrics, size, scale } = fontOf(font, to);
    if (!(size > 0.01) || !Number.isFinite(size)) return;
    const { before, after, wraps, align, across, rightToLeft } = format ?? {
      before: 1 / 6,
      after: 1 / 6,
      wraps: true,
      align: 0,
      across: 0,
      rightToLeft: false,
    };
    const width = (t: string) => metrics.width(t) * size;
    const [left, right] = [x * scale + before * size, (x + w) * scale - after * size];
    // The font here can be a little wider than the one the box was made for.
    const most = w > 0 && wraps ? (right - left) * 1.05 : Infinity;
    const lines = given
      .replace(/\t/g, '    ')
      .split(/\r\n|\r|\n/)
      .flatMap((line) => broken(readable(line, look), most, width));
    const tall = (metrics.ascent + metrics.descent) * size;
    const top = y * scale + ((h * scale - lines.length * tall) * across) / 2;
    const color = plainColor(with_);
    const m0 = lineAt(to, scale, 0, 0);
    surface.clips = s.clips;
    lines.forEach((line, i) => {
      const wide = width(line);
      const lean = rightToLeft ? 2 - align : align;
      const start = lean === 2 ? right - wide : lean === 1 ? (left + right - wide) / 2 : left;
      const base = top + i * tall + metrics.ascent * size;
      if (line.trim()) surface.letters(m0, metrics.at(size), size, [{ text: line, x: start, wide: 1, up: -base }], color);
      const bar = (from: number, thick: number) =>
        new Outline(m0).box(start, base + from * size, start + wide, base + (from + thick) * size);
      if (font.underline && wide) surface.fill(bar(0.09, 0.06), 'nonzero', color);
      if (font.strikeout && wide) surface.fill(bar(-0.29, 0.05), 'nonzero', color);
    });
  };

  /** Letters each at a place of its own. */
  const placed = (letters: { text: string; units: number }[], places: Point[], font: PlusFont, to: Matrix, with_: PlusBrush) => {
    if (!places.length) return;
    const { look, metrics, size, scale } = fontOf(font, to);
    if (!(size > 0.01) || !Number.isFinite(size)) return;
    const drawn = letters.map((l) => ({ ...l, text: readable(l.text, look) }));
    const last = drawn[drawn.length - 1];
    // How far it is from each to the next.
    const steps = places.map(([x, y], i) => {
      const next = places[i + 1];
      return next ? { across: (next[0] - x) * scale, up: (y - next[1]) * scale } : { across: metrics.width(last.text) * size, up: 0 };
    });
    const { pieces } = setLine(drawn, places.length > 1 ? steps : null, metrics, size, 1);
    surface.clips = s.clips;
    surface.letters(lineAt(to, scale, ...places[0]), metrics.at(size), size, pieces, plainColor(with_));
  };

  return (command) => {
    r = new Reader(command.data);
    ({ flags } = command);
    switch (command.what) {
      case HEADER: {
        r.skip(8);
        const [across, down] = [r.u32(), r.u32()];
        if (across && down) inch = [across, down];
        return;
      }
      case OBJECT: {
        const read = readObject((flags >> 8) & 127, r, command.at);
        if (read) objects.set(flags & 255, read);
        else objects.delete(flags & 255);
        return;
      }

      // Shapes.
      case 0x4009:
        return fill(surface.everything(), { is: 'solid', color: r.u32() });
      case 0x400a: {
        const with_ = brush();
        return boxes().forEach((b) => fill(around(b), with_));
      }
      case 0x400b:
        return boxes().forEach((b) => stroke(around(b), object(PEN)));
      case 0x400c: {
        const with_ = brush();
        return fill(shape().poly(points(), true), with_);
      }
      case 0x400d:
        return stroke(shape().poly(points(), !!(flags & 0x2000)), object(PEN));
      case 0x400e:
      case 0x400f: {
        const with_ = command.what === 0x400e ? brush() : undefined;
        const { x, y, w, h } = box();
        const outline = shape().ellipse(x, y, x + w, y + h);
        return with_ ? fill(outline, with_) : stroke(outline, object(PEN));
      }
      case 0x4010:
      case 0x4011:
      case 0x4012: {
        const with_ = command.what === 0x4010 ? brush() : undefined;
        const [from, sweep] = [r.f32(), r.f32()];
        const outline = arc(box(), from, sweep, command.what !== 0x4012);
        return with_ ? fill(outline, with_) : stroke(outline, object(PEN));
      }
      case 0x4013: {
        const with_ = brush();
        const region = object(REGION);
        return region && fill(surface.everything(), with_, false, [...s.clips, ...clipsOf(region)]);
      }
      case 0x4014: {
        const with_ = brush();
        const path = object(PATH);
        return path && fill(outlineOf(path, matrix()), with_, path.winding);
      }
      case 0x4015: {
        const pen = object(PEN, r.u32());
        const path = object(PATH);
        return path && stroke(outlineOf(path, matrix()), pen);
      }
      case 0x4016: {
        const with_ = brush();
        const tension = r.f32();
        return fill(curve(points(), tension, true), with_, !!(flags & 0x2000));
      }
      case 0x4017: {
        const tension = r.f32();
        return stroke(curve(points(), tension, true), object(PEN));
      }
      case 0x4018: {
        const [tension, from, n] = [r.f32(), r.u32(), r.u32()];
        return stroke(curve(points(), tension, false, from, n), object(PEN));
      }
      case 0x4019: {
        const all = points();
        if (all.length < 4) return;
        const outline = shape().move(...all[0]);
        for (let i = 1; i + 2 < all.length; i += 3) outline.curve(...all[i], ...all[i + 1], ...all[i + 2]);
        return stroke(outline, object(PEN));
      }

      // Pictures, in a box or a slanted one. How they're changed on the way (an object of its own) hardly ever shows.
      case 0x401a: {
        r.skip(8);
        const from = readBox(r);
        const { x, y, w, h } = box();
        return draw(object(IMAGE), from, joined([w, 0, 0, h, x, y], matrix()));
      }
      case 0x401b: {
        r.skip(8);
        const from = readBox(r);
        const [a, b, c] = points();
        return c && draw(object(IMAGE), from, joined([b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1], ...a], matrix()));
      }

      // Text.
      case 0x401c: {
        const with_ = brush();
        const format = object(FORMAT, r.u32());
        const n = r.u32();
        const place = readBox(r);
        const font = object(FONT);
        if (font && with_) text(String.fromCharCode(...r.list(n, 2, () => r.u16())), font, format, place, with_);
        return;
      }
      case 0x4036: {
        const with_ = brush();
        const [options, turned, n] = [r.u32(), r.u32(), r.u32()];
        const codes = r.list(n, 2, () => r.u16());
        // Where each letter is; or only the first, with the others as the font has them.
        const places = readPoints(r, options & 4 ? 1 : codes.length, 0);
        const to = turned ? joined(readMatrix(r), matrix()) : matrix();
        const font = object(FONT);
        const letters = options & 1 ? lettersAs(String.fromCharCode(...codes)) : codes.map((c) => ({ text: shapes(c), units: 1 }));
        if (font && with_) placed(letters, places, font, to, with_);
        return;
      }

      // Where things go.
      case 0x4025:
        saved.set(r.u32(), s);
        return;
      case 0x4027:
      case 0x4028: {
        // From here on it's a drawing of its own, in a box of this one if there is one.
        let place = IDENTITY;
        if (command.what === 0x4027) {
          const [to, from] = [box(), box()];
          const [across, down] = [to.w / (from.w || 1), to.h / (from.h || 1)];
          place = [across, 0, 0, down, to.x - from.x * across, to.y - from.y * down];
        }
        saved.set(r.u32(), s);
        return change({ base: [s.world, pageOf(s), s.base].reduce(joined, place), world: IDENTITY, page: [1, 1] });
      }
      case 0x4026:
      case 0x4029:
        return change(saved.get(r.u32()) ?? {});
      case 0x402a:
        return change({ world: readMatrix(r) });
      case 0x402b:
        return change({ world: IDENTITY });
      case 0x402c:
        return turn(readMatrix(r));
      case 0x402d:
        return turn([1, 0, 0, 1, r.f32(), r.f32()]);
      case 0x402e:
        return turn([r.f32(), 0, 0, r.f32(), 0, 0]);
      case 0x402f: {
        const angle = (r.f32() * Math.PI) / 180;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        return turn([cos, sin, -sin, cos, 0, 0]);
      }
      case 0x4030: {
        const scale = r.f32() || 1;
        const unit = flags & 255;
        return change({ page: [scale * perUnit(unit, inch[0]), scale * perUnit(unit, inch[1])] });
      }

      // Clips.
      case 0x4031:
        return change({ clips: [] });
      case 0x4032:
        return clip([{ outline: around(readBox(r)), rule: 'nonzero' }]);
      case 0x4033: {
        const path = object(PATH);
        return clip(path && clipOf(path));
      }
      case 0x4034: {
        const region = object(REGION);
        return clip(region && clipsOf(region));
      }
      case 0x4035: {
        const [dx, dy] = [r.f32(), r.f32()];
        const [a, b, c, d] = matrix();
        const by: Matrix = [1, 0, 0, 1, a * dx + c * dy, b * dx + d * dy];
        return change({ clips: s.clips.map((one) => ({ ...one, outline: one.outline.through(by) })) });
      }
    }
  };
}
