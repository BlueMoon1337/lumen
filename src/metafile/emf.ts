/** Reads EMF files, the clip art of Windows since 95: WMF's drawing commands and more, with 32-bit numbers. */
import { pictureFileIn, readDib, type Pixels, type Rgb } from './bitmap';
import { ANISOTROPIC, brushOf, Gdi, NO_BRUSH, STOCK, WIDE_DASHES, type Brush, type Part, type Pen, type Tool } from './gdi';
import { IDENTITY, joined, type Box, type Matrix, type Point } from './geometry';
import type { Pictures } from './pictures';
import { OBJECT, plusPlayer, PlusReader, type PlusCommand } from './emfplus';
import { imageIn, readObject } from './plusObjects';
import { Reader } from './reader';
import { AND, DIFF, REPLACE } from './surface';
import { lettersAs, lettersIn, shapes } from './text';
import { brushStyle, countedUp, partOf, penStyle, run, type Metafile } from './wmf';

const SIGNATURE = 0x464d4520;

export const isEmf = (b: Uint8Array) => {
  const r = new Reader(b);
  if (r.u32() !== 1) return false;
  r.at = 40;
  return r.u32() === SIGNATURE;
};

interface Command {
  what: number;
  /** Where it is in the file, its own two numbers included, and how long. */
  at: number;
  size: number;
}

/** What the header says: where the picture is on the screen it was made on, and how fine that was. */
interface Header {
  /** In that screen's dots. */
  frame: Box;
  /** Whether it counts up from the bottom without saying so. */
  up: boolean;
  perMm: Point;
  width: number;
  height: number;
}

const within = (a: Box, b: Box): Box => ({ l: Math.max(a.l, b.l), t: Math.max(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });

function readHeader(r: Reader): Header | null {
  r.at = 8;
  const four = (): Box => ({ l: r.i32(), t: r.i32(), r: r.i32(), b: r.i32() });
  const [bounds, hundredths] = [four(), four()];
  r.at = 72;
  const [dotsX, dotsY, mmX, mmY] = [r.i32(), r.i32(), r.i32(), r.i32()];
  const perMm: Point = [dotsX > 0 && mmX > 0 ? dotsX / mmX : 96 / 25.4, dotsY > 0 && mmY > 0 ? dotsY / mmY : 96 / 25.4];
  const scaled = ({ l, t, r: right, b }: Box): Box => ({
    l: (l * perMm[0]) / 100,
    t: (t * perMm[1]) / 100,
    r: (right * perMm[0]) / 100,
    b: (b * perMm[1]) / 100,
  });
  const area = ({ l, t, r: right, b }: Box) => Math.max(0, right - l) * Math.max(0, b - t);
  const drawn = area(bounds) ? { ...bounds, r: bounds.r + 1, b: bounds.b + 1 } : null;
  let frame = area(hundredths) ? scaled(hundredths) : null;
  let up = false;
  if (frame && drawn && area(within(frame, drawn)) < 0.1 * Math.min(area(frame), area(drawn))) {
    // Its frame has next to nothing of what's drawn. It does have all of it upside down where a program (Enterprise
    // Architect) left out that it counts up from the bottom; else the frame is no good.
    up = area(within(frame, { ...drawn, t: -drawn.b, b: -drawn.t })) > 0.9 * area(drawn);
    if (!up) frame = null;
  }
  // One without a frame is as big as what's drawn in it.
  frame ??= drawn;
  if (!frame) return null;
  const size = (dots: number, per: number) => (dots / per / 25.4) * 96;
  return { frame, up, perMm, width: size(frame.r - frame.l, perMm[0]), height: size(frame.b - frame.t, perMm[1]) };
}

/** Where a command's bitmap is, counted from its start: its header, then its dots. */
const BITMAPS: { [what: number]: number } = { 76: 84, 77: 84, 78: 84, 79: 96, 80: 48, 81: 48, 93: 16, 94: 16, 95: 12, 114: 84, 116: 84 };

/** The number of a comment, which can have newer commands in it. */
const COMMENT = 70;

export function openEmf(bytes: Uint8Array): Metafile | null {
  const r = new Reader(bytes);
  const header = readHeader(r);
  if (!header) return null;
  const commands: (Command | PlusCommand)[] = [];
  const files = new Map<number, Uint8Array>();
  const plus = new PlusReader();
  r.at = 0;
  while (r.left >= 8) {
    const at = r.at;
    const [what, size] = [r.u32(), r.u32()];
    if (size < 8 || what === 14) break;
    const newer = what === COMMENT ? plus.read(r.part(at + 12, Math.min(r.u32(), size - 12)), at + 12) : null;
    for (const command of newer ?? []) {
      commands.push(command);
      const image = command.what === OBJECT ? pictureFile(command) : null;
      if (image) files.set(command.at, image);
    }
    if (!newer && plus.old) {
      commands.push({ what, at, size: Math.min(size, bytes.length - at) });
      const file = BITMAPS[what] ? bitmapAt(r, at, size, BITMAPS[what], pictureFileIn) : null;
      if (file) files.set(at, file);
    }
    r.at = at + size;
  }
  const { frame, up, perMm, width, height } = header;
  return {
    width,
    height,
    box: frame,
    files,
    play(surface, pictures) {
      const [sx, sy] = [surface.width / (frame.r - frame.l), surface.height / (frame.b - frame.t)];
      const toCanvas: Matrix = [sx, 0, 0, up ? -sy : sy, -frame.l * sx, -frame.t * sy];
      const gdi = new Gdi(surface, toCanvas, perMm);
      const [play, playPlus] = [player(bytes, gdi, pictures), plusPlayer(surface, toCanvas, pictures)];
      run(commands, surface, (command) => {
        if ('size' in command) return play(command);
        gdi.flush();
        playPlus(command);
      });
      gdi.flush();
    },
  };
}

/** The file a newer command brings a picture in, if it does. */
function pictureFile({ flags, data, at }: PlusCommand): Uint8Array | null {
  const kind = (flags >> 8) & 127;
  const object = readObject(kind, new Reader(data), at);
  const image = object && imageIn(object);
  return image?.is === 'file' ? image.bytes : null;
}

/** A command's bitmap, whose places in it are given at `from`; `read` gets its header and its dots. */
function bitmapAt<T>(r: Reader, at: number, size: number, from: number, read: (header: Uint8Array, dots: Uint8Array) => T): T | null {
  r.at = at + from;
  const [header, headerSize, dots, dotsSize] = [r.u32(), r.u32(), r.u32(), r.u32()];
  if (!headerSize || header >= size || dots >= size) return null;
  return read(r.part(at + header, Math.min(headerSize, size - header)), r.part(at + dots, Math.min(dotsSize, size - dots)));
}

const [OPAQUE, CLIPPED, GLYPHS, NO_BOX, BYTES, UP_TOO] = [2, 4, 0x10, 0x100, 0x200, 0x2000];

/** Runs one command at a time. */
export function player(bytes: Uint8Array, gdi: Gdi, pictures: Pictures): (command: Command) => void {
  const tools = new Map<number, Tool>();
  const r = new Reader(bytes);
  const color = (n = r.u32()): Rgb =>
    n >>> 24 === 1 ? (gdi.s.palette[n & 0xffff] ?? [0, 0, 0]) : [n & 255, (n >> 8) & 255, (n >> 16) & 255];
  const point = (): Point => [r.i32(), r.i32()];
  const box = (): Box => ({ l: r.i32(), t: r.i32(), r: r.i32(), b: r.i32() });
  const part = (): Part => ({ x: r.i32(), y: r.i32(), w: r.i32(), h: r.i32() });
  const matrix = (): Matrix => [r.f32(), r.f32(), r.f32(), r.f32(), r.f32(), r.f32()];
  /** Whether anything's been turned or scaled: from then on, text and arcs go along with that. */
  let turned = false;

  /** Points, as many as say so, small ones in commands from 85 on. */
  const points = (small: boolean, n = r.u32()) => r.list(n, small ? 4 : 8, (): Point => (small ? [r.i16(), r.i16()] : point()));
  const figures = (small: boolean) => {
    const n = r.u32();
    r.u32();
    return r.list(n, 4, () => r.u32()).map((count) => points(small, count));
  };
  /** Boxes on the screen the picture was made on, or in the drawing. */
  const region = (): Box[] => {
    const start = r.at;
    const header = r.u32();
    r.u32();
    const n = r.u32();
    r.at = start + (header || 32);
    return r.list(n, 16, box);
  };

  return ({ what, at, size }) => {
    r.at = at + 8;
    const { s } = gdi;

    /** The command's bitmap, once: `file` if it's a PNG or JPEG. */
    const bitmap = (usage: number): Pixels | null =>
      pictures.at(at, () => bitmapAt(r, at, size, BITMAPS[what], (header, dots) => readDib(header, dots, usage, s.palette)));
    /** Draws it. Stretched "bits" count its rows from the bottom, if that's how it's stored. */
    const picture = (usage: number, from: Part, to: Part, rop: number, bits = false) => {
      const file = pictures.files.get(at);
      if (file) {
        const [f, t] = partOf(file, bits ? { ...from, y: file.height - from.y - from.h } : from, to);
        return gdi.clearPicture(file, f, t);
      }
      const pixels = bitmap(usage);
      if (!pixels) return gdi.picture(null, from, to, rop, pictures.ready);
      const [f, t] = partOf(pixels, bits ? countedUp(pixels, from) : from, to);
      gdi.picture(pixels, f, t, rop, pictures.ready);
    };
    const words = (place: Point, n: number, options: number, text: number, dx: number, around: Box | undefined, mode: number) => {
      r.at = text;
      const wide = what !== 83 && what !== 96 && !(options & BYTES);
      const units = Math.min(n, Math.floor((at + size - text) / (wide ? 2 : 1)));
      if (units <= 0 && !(options & OPAQUE)) return;
      let letters: { text: string; units: number }[];
      if (options & GLYPHS && wide) letters = r.list(units, 2, () => ({ text: shapes(r.u16()), units: 1 }));
      else if (wide) letters = lettersAs(String.fromCharCode(...r.list(units, 2, () => r.u16())));
      else if (options & BYTES) letters = lettersAs(String.fromCharCode(...r.take8(units)));
      else letters = lettersIn(r.take8(units), s.font.charset);
      const both = !!(options & UP_TOO);
      let steps: { across: number; up: number }[] | null = null;
      if (dx > at && dx + units * (both ? 8 : 4) <= at + size) {
        r.at = dx;
        steps = r.list(units, 4, () => ({ across: r.i32(), up: both ? r.i32() : 0 }));
      }
      gdi.text(...place, {
        letters,
        steps: steps?.length ? steps : null,
        box: around,
        opaque: !!(options & OPAQUE),
        clipped: !!(options & CLIPPED),
        turned: mode === 2 && turned,
        bare: !!(options & NO_BOX),
      });
    };

    switch (what) {
      // Shapes, with the box they're in before them, which nothing needs.
      case 2:
      case 85:
        r.skip(16);
        return gdi.curves(points(what === 85));
      case 3:
      case 86:
        r.skip(16);
        return gdi.polygon(points(what === 86));
      case 4:
      case 87:
        r.skip(16);
        return gdi.lines(points(what === 87));
      case 5:
      case 88:
        r.skip(16);
        return gdi.curvesTo(points(what === 88));
      case 6:
      case 89:
        r.skip(16);
        return gdi.linesTo(points(what === 89));
      case 7:
      case 90:
        r.skip(16);
        return gdi.manyLines(figures(what === 90));
      case 8:
      case 91:
        r.skip(16);
        return gdi.polygons(figures(what === 91));
      case 56:
      case 92: {
        r.skip(16);
        const all = points(what === 92);
        const kinds = r.take8(all.length);
        let start = s.at;
        for (let i = 0; i < all.length; i++) {
          const kind = kinds[i] & 6;
          if (kind === 6) gdi.moveTo(...(start = all[i]));
          else if (kind === 2) gdi.lineTo(...all[i]);
          else if (kind === 4) {
            gdi.curvesTo(all.slice(i, i + 3));
            i += 2;
          }
          if (kinds[i] & 1) gdi.closeFigure(start);
        }
        return;
      }

      // How coordinates are read.
      case 9: {
        const [w, h] = point();
        if (w && h) gdi.map({ window: [w, h] });
        return;
      }
      case 10:
        return gdi.map({ windowAt: point() });
      case 11: {
        const [w, h] = point();
        if (w && h) gdi.map({ view: [w, h] });
        return;
      }
      case 12:
        return gdi.map({ viewAt: point() });
      case 17: {
        const mode = r.u32();
        return gdi.map({ mode: mode >= 1 && mode <= 8 ? mode : ANISOTROPIC });
      }
      case 31:
      case 32: {
        const [nx, dx, ny, dy] = [r.i32(), r.i32(), r.i32(), r.i32()];
        if (!nx || !dx || !ny || !dy) return;
        const by = ([x, y]: Point): Point => [(x * nx) / dx, (y * ny) / dy];
        return gdi.map(what === 31 ? { view: by(s.view) } : { window: by(s.window) });
      }
      case 35:
        turned = true;
        return gdi.map({ world: matrix() });
      case 36: {
        const m = matrix();
        const how = r.u32();
        turned = true;
        return gdi.map({ world: how === 1 ? IDENTITY : how === 2 ? joined(m, s.world) : how === 3 ? joined(s.world, m) : m });
      }

      // How things are drawn.
      case 18:
        s.opaque = r.u32() !== 1;
        return;
      case 19:
        s.winding = r.u32() === 2;
        return;
      case 20:
        s.table = (r.u32() - 1) & 15;
        return;
      case 22:
        s.align = r.u32();
        return;
      case 24:
        s.ink = color();
        return;
      case 25:
        s.paper = color();
        return;
      case 57:
        s.clockwise = r.u32() === 2;
        return;
      case 58:
        s.miter = Math.max(1, r.u32());
        return;
      case 120: {
        const [extra, spaces] = [r.i32(), r.i32()];
        s.spaces = spaces ? extra / spaces : 0;
        return;
      }
      case 33:
        return gdi.save();
      case 34:
        return gdi.restore(r.i32());

      // Clips.
      case 26:
        return gdi.moveClips(...point());
      case 28:
        return gdi.keepClips();
      case 29:
        return gdi.clipBox(box(), DIFF);
      case 30:
        return gdi.clipBox(box(), AND);
      case 67:
        return gdi.clipPath(r.u32());
      case 75: {
        const [length, how] = [r.u32(), r.u32()];
        if (length) gdi.clip(gdi.region(region(), true), 'nonzero', how);
        else if (how === REPLACE) gdi.unclip();
        return;
      }

      // Lines and shapes.
      case 15: {
        const p = point();
        return gdi.dot(...p, color());
      }
      case 27:
        return gdi.moveTo(...point());
      case 54:
        return gdi.lineTo(...point());
      case 41: {
        const [x, y] = point();
        return gdi.angleArc(x, y, r.u32(), r.f32(), r.f32());
      }
      case 42:
        return gdi.ellipse(box());
      case 43:
        return gdi.rectangle(box());
      case 44: {
        const b = box();
        return gdi.roundBox(b, r.i32(), r.i32());
      }
      case 45:
      case 46:
      case 47:
      case 55:
        return gdi.arc(what === 45 ? 'arc' : what === 46 ? 'chord' : what === 47 ? 'pie' : 'to', box(), point(), point(), turned);

      // Paths.
      case 59:
        return gdi.beginPath();
      case 60:
        return gdi.endPath();
      case 61:
        return gdi.closeFigure();
      case 62:
        return gdi.drawPath(true, false);
      case 63:
        return gdi.drawPath(true, true);
      case 64:
        return gdi.drawPath(false, true);
      case 68:
        return gdi.dropPath();

      // Regions.
      case 71:
      case 72:
      case 73:
      case 74: {
        r.skip(20);
        const n = what === 71 || what === 72 ? r.u32() : -1;
        const wide = what === 72 ? Math.max(r.i32(), r.i32()) : 0;
        const brush = n < 0 ? s.brush : tool(n);
        const shape = gdi.region(region());
        if (what === 73) gdi.fill(shape, brushOf([0, 0, 0]), 5, 'nonzero');
        else if (brush?.is !== 'brush') return;
        else if (what !== 72) gdi.fill(shape, brush, s.table, 'nonzero');
        else if (brush.kind === 'solid') gdi.stroke(shape, { is: 'pen', color: brush.color, width: wide, join: 'miter' });
        return;
      }

      // Pens, brushes, fonts and palettes.
      case 37:
      case 48:
        return gdi.select(tool(r.u32()));
      case 40:
        tools.delete(r.u32());
        return;
      case 38: {
        const [n, style, width] = [r.u32(), r.u32(), r.i32()];
        r.u32();
        tools.set(n, penStyle(style, width, color()));
        return;
      }
      case 95: {
        const n = r.u32();
        r.skip(16);
        const [style, width, brush] = [r.u32(), r.u32(), r.u32()];
        const c = color();
        const hatch = r.u32();
        const given = r.list(Math.min(r.u32(), 16), 4, () => r.u32());
        const wide = !!(style & 0x10000);
        const pen: Pen = { ...penStyle(style, wide ? width : 0, c), is: 'pen' };
        const kind = style & 15;
        if (kind === 7) {
          pen.dash = given.length && given.some(Boolean) ? (wide ? given.map((d) => d / (width || 1)) : given) : undefined;
          pen.thin = !wide;
        } else if (kind === 8) [pen.dash, pen.thin] = [[1, 1], true];
        else if (wide && WIDE_DASHES[kind]) {
          // Round and square ends stick out of the dashes, which are shorter for it.
          const out = pen.cap === 'butt' ? 0 : 1;
          pen.dash = WIDE_DASHES[kind]!.map((d, i) => (i % 2 ? d + out : d - out));
        }
        if (brush === 1) pen.color = null;
        else if (brush === 2) {
          const lines = brushStyle(2, c, hatch, s.ink, s.paper);
          if (lines.kind === 'solid') pen.color = lines.color;
          else pen.brush = lines;
        } else if (brush >= 3) {
          const pixels = bitmap(0);
          if (pixels) pen.brush = { is: 'brush', kind: 'pattern', pixels };
        }
        tools.set(n, pen);
        return;
      }
      case 39: {
        const [n, style] = [r.u32(), r.u32()];
        const c = color();
        tools.set(n, brushStyle(style, c, r.u32(), s.ink, s.paper));
        return;
      }
      case 93:
      case 94: {
        const [n, usage] = [r.u32(), r.u32()];
        const pixels = bitmap(usage);
        const brush: Brush = pixels ? { is: 'brush', kind: 'pattern', pixels, ...(what === 93 ? { two: true } : {}) } : NO_BRUSH;
        tools.set(n, brush);
        return;
      }
      case 82: {
        const n = r.u32();
        const [height, width, turn, , weight] = [r.i32(), r.i32(), r.i32(), r.i32(), r.i32()];
        const [italic, underline, strikeout, charset] = [r.u8(), r.u8(), r.u8(), r.u8()];
        r.skip(3);
        const family = r.u8();
        const name = r.list(32, 2, () => r.u16());
        const length = name.indexOf(0);
        tools.set(n, {
          is: 'font',
          height,
          width,
          turn,
          weight,
          italic: !!italic,
          underline: !!underline,
          strikeout: !!strikeout,
          charset,
          family,
          name: String.fromCharCode(...(length < 0 ? name : name.slice(0, length))),
        });
        return;
      }
      case 49: {
        const n = r.u32();
        r.u16();
        const colors = r.list(r.u16(), 4, (): Rgb => {
          const c: Rgb = [r.u8(), r.u8(), r.u8()];
          r.u8();
          return c;
        });
        tools.set(n, { is: 'palette', colors });
        return;
      }

      // Text.
      case 83:
      case 84:
      case 96:
      case 97: {
        r.skip(16);
        const mode = r.u32();
        r.skip(8);
        const all = what > 90 ? Math.min(r.u32(), 10_000) : 1;
        const texts = r.list(all, 40, () => ({ place: point(), n: r.u32(), text: r.u32(), options: r.u32(), around: box(), dx: r.u32() }));
        for (const { place, n, text, options, around, dx } of texts)
          words(place, n, options, at + text, at + dx, options & NO_BOX ? undefined : around, mode);
        return;
      }
      case 108: {
        const place = point();
        const [n, options, mode] = [r.u32(), r.u32(), r.u32()];
        r.skip(8);
        const around = options & NO_BOX ? undefined : box();
        return words(place, n, options, r.at, 0, around, mode);
      }

      // Pictures.
      case 76:
      case 77: {
        r.skip(16);
        const to = part();
        const rop = r.u32();
        const [x, y] = point();
        r.skip(24 + 4);
        const usage = r.u32();
        r.skip(16);
        const [w, h] = what === 77 ? point() : [to.w, to.h];
        return picture(usage, { x, y, w, h }, to, rop);
      }
      case 81: {
        r.skip(16);
        const [x, y] = point();
        const from = part();
        r.skip(16);
        const [usage, rop] = [r.u32(), r.u32()];
        const [w, h] = point();
        return picture(usage, from, { x, y, w, h }, rop, true);
      }
      case 80: {
        r.skip(16);
        const [x, y] = point();
        const from = part();
        r.skip(16);
        return picture(r.u32(), from, { x, y, w: from.w, h: from.h }, 0xcc0020, true);
      }
      case 78:
      case 79:
        return masked(what === 79);
      case 114:
      case 116: {
        r.skip(16);
        const to = part();
        const how = r.u32();
        const [x, y] = point();
        r.skip(24 + 4);
        const usage = r.u32();
        r.skip(16);
        const [w, h] = point();
        const file = pictures.files.get(at);
        const pixels = file ? null : bitmap(usage);
        if (!pixels) {
          if (file) gdi.clearPicture(file, ...partOf(file, { x, y, w, h }, to));
          return;
        }
        const [f, t] = partOf(pixels, { x, y, w, h }, to);
        // How see-through all of it is, and whether its dots say so themselves; or the color that's left out.
        if (what === 114)
          return gdi.clearPicture(pictures.ready((how >>> 24) & 1 ? solidity(pixels) : pixels), f, t, ((how >> 16) & 255) / 255);
        return gdi.clearPicture(pictures.ready(without(pixels, [how & 255, (how >> 8) & 255, (how >> 16) & 255])), f, t);
      }
      case 118: {
        r.skip(16);
        const [n, count, mode] = [r.u32(), r.u32(), r.u32()];
        const corners = r.list(n, 16, () => {
          const [x, y] = point();
          const c = [r.u16() >> 8, r.u16() >> 8, r.u16() >> 8] as const;
          r.u16();
          return { x, y, color: c };
        });
        if (mode === 2) {
          r.list(count, 12, () => [corners[r.u32()], corners[r.u32()], corners[r.u32()]]).forEach(
            (c) => c.every(Boolean) && gdi.triangle(c),
          );
          return;
        }
        r.list(count, 8, () => [corners[r.u32()], corners[r.u32()]]).forEach(([a, b]) => {
          if (a && b) gdi.gradient({ l: a.x, t: a.y, r: b.x, b: b.y }, a.color, b.color, mode === 1);
        });
        return;
      }
    }

    /** A picture with a mask of its own (78), or in a slanted box (79). */
    function masked(slanted: boolean) {
      r.skip(16);
      const corners = slanted ? [point(), point(), point()] : [];
      const to = slanted ? { x: 0, y: 0, w: 1, h: 1 } : part();
      const rop = slanted ? 0xcc0020 : r.u32();
      const [x, y] = point();
      const [w, h] = slanted ? point() : [to.w, to.h];
      r.skip(24 + 4);
      const usage = r.u32();
      r.skip(16);
      const [mx, my] = point();
      r.u32();
      const pixels = bitmap(usage);
      if (!pixels) return gdi.picture(null, to, to, rop, pictures.ready);
      const mask = bitmapAt(r, at, size, r.at - at, (header, dots) => readDib(header, dots));
      const [f, t] = partOf(pixels, { x, y, w, h }, to);
      const seen = mask ? through(pixels, mask, mx - x, my - y) : pixels;
      if (!slanted) {
        if (!mask || rop >>> 24 === 0xcc) return gdi.picture(pixels, f, t, rop, pictures.ready);
        return gdi.clearPicture(pictures.ready(seen), f, t);
      }
      const [[ax, ay], [bx, by], [cx, cy]] = corners;
      gdi.clearPicture(pictures.ready(seen), f, [bx - ax, by - ay, cx - ax, cy - ay, ax, ay]);
    }
  };

  function tool(n: number): Tool | undefined {
    return n >= 0x80000000 ? STOCK[n - 0x80000000] : tools.get(n);
  }
}

/** A picture as see-through as its dots say. Their colors are already less for it, which is undone. */
function solidity(pixels: Pixels): Pixels {
  const { alpha } = pixels;
  if (!alpha) return pixels;
  const data = pixels.data.slice();
  for (let i = 0, at = 0; i < alpha.length; i++, at += 4) {
    const a = alpha[i];
    data[at + 3] = a;
    if (a && a < 255) for (let c = at; c < at + 3; c++) data[c] = (data[c] * 255) / a;
  }
  return { ...pixels, data };
}

/** A picture with one color left out. */
function without(pixels: Pixels, [r, g, b]: Rgb): Pixels {
  const data = pixels.data.slice();
  for (let at = 0; at < data.length; at += 4) if (data[at] === r && data[at + 1] === g && data[at + 2] === b) data[at + 3] = 0;
  return { ...pixels, data };
}

/** A picture where its mask is white. */
function through(pixels: Pixels, mask: Pixels, dx: number, dy: number): Pixels {
  const data = pixels.data.slice();
  for (let y = 0; y < pixels.height; y++)
    for (let x = 0; x < pixels.width; x++) {
      const [mx, my] = [x + dx, y + dy];
      const on = mx >= 0 && my >= 0 && mx < mask.width && my < mask.height && mask.data[(my * mask.width + mx) * 4];
      if (!on) data[(y * pixels.width + x) * 4 + 3] = 0;
    }
  return { ...pixels, data };
}
