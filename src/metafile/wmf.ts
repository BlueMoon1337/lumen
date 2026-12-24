/** Reads WMF files, the clip art of Windows 3: lists of drawing commands with 16-bit numbers. */
import { blankPixels, oldBitmap, pictureFileIn, readDib, readOldBitmap, type Pixels, type Rgb } from './bitmap';
import { ANISOTROPIC, brushOf, Gdi, ISOTROPIC, NO_BRUSH, THIN_DASHES, type Brush, type Part, type Pen, type Tool } from './gdi';
import type { Box, Point } from './geometry';
import type { Pictures } from './pictures';
import { Reader } from './reader';
import { AND, DIFF, REPLACE, Surface } from './surface';
import { lettersIn } from './text';

/** A metafile, opened: how big it is, and how it's drawn. */
export interface Metafile {
  /** Its natural size, at 96 dots to an inch. */
  width: number;
  height: number;
  /** Where all of it is, in its own dots. */
  box: Box;
  play(surface: Surface, pictures: Pictures): void;
  /** Whole files in it (PNGs, JPEGs, other metafiles), to open first: by where they are in this one. */
  files: Map<number, Uint8Array>;
}

const PLACEABLE = 0x9ac6cdd7;
/** After this long, a drawing stays as far as it's got: a damaged file could ask for anything. */
export const LONGEST_MS = 15_000;

export const isWmf = (b: Uint8Array) => {
  const r = new Reader(b);
  return r.u32() === PLACEABLE || (r.bytes.length > 18 && (b[0] === 1 || b[0] === 2) && !b[1] && b[2] === 9 && !b[3] && b[5] <= 3);
};

/** How a pen is drawn, from the numbers Windows has for its style. */
export function penStyle(style: number, width: number, color: Rgb): Pen {
  const kind = style & 15;
  const wide = !!(style & 0x10000);
  const caps = (['round', 'square', 'butt'] as const)[(style >> 8) & 15] ?? 'round';
  const join = (['round', 'bevel', 'miter'] as const)[(style >> 12) & 15] ?? 'round';
  return {
    is: 'pen',
    color: kind === 5 ? null : color,
    width: Math.abs(width),
    cap: caps,
    join,
    ...(!wide && kind >= 1 && kind <= 4 ? { dash: THIN_DASHES[kind], thin: true } : {}),
    ...(kind === 6 ? { inside: true } : {}),
  };
}

/** A brush from its style, color and lines. The last few kinds of lines are colors by another name. */
export function brushStyle(style: number, color: Rgb, hatch: number, ink: Rgb, paper: Rgb): Brush {
  if (style === 1) return NO_BRUSH;
  if (style !== 2) return brushOf(color);
  if (hatch <= 5) return { is: 'brush', kind: 'hatch', hatch, color };
  return brushOf(hatch === 8 || hatch === 9 ? ink : hatch === 10 || hatch === 11 ? paper : color);
}

/** Something `Windows' StretchDIBits` draws: the rows of a bitmap stored upwards are counted from the bottom. */
export const countedUp = (pixels: Pixels, from: Part): Part => (pixels.upwards ? { ...from, y: pixels.height - from.y - from.h } : from);

/** Part of a picture, turned the right way round if it's given backwards, and kept to the picture. */
export function partOf({ width, height }: { width: number; height: number }, from: Part, to: Part): [Part, Part] {
  let [f, t] = [{ ...from }, { ...to }];
  if (f.w < 0)
    [f, t] = [
      { ...f, x: f.x + f.w, w: -f.w },
      { ...t, x: t.x + t.w, w: -t.w },
    ];
  if (f.h < 0)
    [f, t] = [
      { ...f, y: f.y + f.h, h: -f.h },
      { ...t, y: t.y + t.h, h: -t.h },
    ];
  // One that says it's more than there is, is all there is.
  if (!f.w || !f.h || f.x < 0 || f.y < 0 || f.x >= width || f.y >= height) return [{ x: 0, y: 0, w: width, h: height }, t];
  const [w, h] = [Math.min(f.w, width - f.x), Math.min(f.h, height - f.y)];
  return [
    { x: f.x, y: f.y, w, h },
    { ...t, w: (t.w * w) / f.w, h: (t.h * h) / f.h },
  ];
}

interface Command {
  what: number;
  /** Where its numbers start, and end. */
  from: number;
  to: number;
}

/** Runs a file's commands, whatever one that's damaged does, for as long as it's worth it. */
export function run<T>(records: readonly T[], surface: Surface, one: (record: T) => void) {
  const stop = performance.now() + LONGEST_MS;
  for (let i = 0; i < records.length && !surface.useless; i++) {
    if (i % 64 === 0 && performance.now() > stop) return;
    try {
      one(records[i]);
    } catch {
      // The rest of the drawing can still be fine.
    }
  }
}

export function openWmf(bytes: Uint8Array): (Metafile & { emf?: Uint8Array }) | null {
  const r = new Reader(bytes);
  let box: Box | null = null;
  let inch = 0;
  if (r.u32() === PLACEABLE) {
    r.u16();
    box = { l: r.i16(), t: r.i16(), r: r.i16(), b: r.i16() };
    inch = r.u16();
    // Inside of an EMF, two bytes more come before the rest.
    r.at = 22;
    if (!r.u16() && r.u16()) r.at = 24;
    else r.at = 22;
  } else r.at = 0;
  const start = r.at;
  r.u16();
  // The commands come after the header, which says how long it is.
  r.at = start + (r.u16() || 9) * 2;
  const records: Command[] = [];
  while (r.left >= 6) {
    const at = r.at;
    const size = r.u32() * 2;
    const what = r.u16();
    // The end; or a size that can't be, after which nothing makes sense.
    if (!what || size < 6) break;
    records.push({ what, from: at + 6, to: Math.min(at + size, bytes.length) });
    r.at = at + size;
  }
  if (!records.length) return null;
  const emf = emfInside(bytes, records);

  let mode = ANISOTROPIC;
  let window: Box | null = null;
  // What the file says its window is, for one that doesn't say how big it is.
  let [x, y]: Point = [0, 0];
  for (const { what, from } of records) {
    r.at = from;
    if (what === 0x020b) [y, x] = [r.i16(), r.i16()];
    else if (what === 0x020c && !window) {
      const [h, w] = [r.i16(), r.i16()];
      if (w && h) window = { l: x, t: y, r: x + w, b: y + h };
    } else if (what === 0x0103) mode = r.u16();
  }
  const files = new Map<number, Uint8Array>();
  for (const { what, from, to } of records) {
    const skip = ({ 0x0f43: 22, 0x0b41: 20, 0x0940: 16, 0x0d33: 18 } as { [what: number]: number })[what];
    const file = skip && to - from > skip + 40 ? pictureFileIn(bytes.subarray(from + skip, to), null) : null;
    if (file) files.set(from, file);
  }
  const usable = (b: Box | null) => (b && b.l !== b.r && b.t !== b.b ? b : null);
  let frame = usable(box) ?? usable(window);
  const upsideDown = mode >= 2 && mode <= 6;
  if (!frame) {
    // Where everything it draws is, then.
    const ruler = new Surface(null, 1, 1, 1, false);
    const gdi = new Gdi(ruler);
    play(bytes, records, gdi, null);
    const { seen } = ruler;
    if (!seen || !(seen.r > seen.l) || !(seen.b > seen.t))
      return emf ? { width: 0, height: 0, box: { l: 0, t: 0, r: 0, b: 0 }, play: () => {}, files, emf } : null;
    frame = upsideDown ? { ...seen, t: seen.b, b: seen.t } : seen;
  } else if (upsideDown && frame.b > frame.t) frame = { ...frame, t: frame.b, b: frame.t };
  const { l, t, r: right, b } = frame;
  // Without its units to an inch, how big it is is anyone's guess: only its shape counts then.
  const size = inch ? 96 / inch : Math.min(1, 1000 / Math.max(Math.abs(right - l), Math.abs(b - t)));
  return {
    width: Math.abs(right - l) * size,
    height: Math.abs(b - t) * size,
    box: { l: Math.min(l, right), t: Math.min(t, b), r: Math.max(l, right), b: Math.max(t, b) },
    files,
    ...(emf ? { emf } : {}),
    play(surface, pictures) {
      const gdi = new Gdi(surface);
      gdi.map({ mode: ANISOTROPIC, view: [surface.width, surface.height], windowAt: [l, t], window: [right - l, b - t] });
      play(bytes, records, gdi, pictures);
    },
  };
}

/** Office keeps an EMF of the same drawing in some WMFs, in pieces, among notes that aren't drawn. */
function emfInside(bytes: Uint8Array, records: Command[]): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const { what, from, to } of records) {
    if (what !== 0x0626 || to - from < 38) continue;
    const r = new Reader(bytes.subarray(from, to));
    if (r.u16() !== 15) continue;
    r.u16();
    if (r.u32() !== 0x43464d57 || r.u32() !== 1) continue;
    r.skip(4 + 2 + 4 + 4);
    const size = r.u32();
    r.u32();
    total = r.u32();
    parts.push(r.take8(size));
  }
  const length = parts.reduce((n, p) => n + p.length, 0);
  if (!length || length < total) return null;
  const all = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}

const RECT_OPAQUE = 2;
const RECT_CLIPS = 4;

/** Draws the file's commands. Without `pictures` it's only to see where they draw. */
function play(bytes: Uint8Array, records: Command[], gdi: Gdi, pictures: Pictures | null) {
  const tools: (Tool | undefined)[] = [];
  const add = (tool: Tool) => {
    const free = tools.findIndex((t) => !t);
    tools[free < 0 ? tools.length : free] = tool;
  };
  const color = (n: number): Rgb =>
    n >>> 24 === 1 ? (gdi.s.palette[n & 0xffff] ?? [0, 0, 0]) : [n & 255, (n >> 8) & 255, (n >> 16) & 255];

  run(records, gdi.surface, ({ what, from: start, to: end }) => {
    const r = new Reader(bytes.subarray(start, end));
    /** Pairs of numbers, y first. */
    const yx = (): Point => {
      const y = r.i16();
      return [r.i16(), y];
    };
    /** A box, its last side first. */
    const box = (): Box => {
      const [b, right, t, l] = [r.i16(), r.i16(), r.i16(), r.i16()];
      return { l, t, r: right, b };
    };
    const points = (n: number): Point[] => r.list(n, 4, () => [r.i16(), r.i16()] as Point);
    const { s } = gdi;
    /** Draws a bitmap that starts at `at` in this command, unless it's not to be found. */
    const picture = (at: number, read: (part: Uint8Array) => Pixels | null, from: Part, to: Part, rop: number, upwards = false) => {
      if (!pictures) return gdi.draw(gdi.shape().box(to.x, to.y, to.x + to.w, to.y + to.h), true, false);
      const file = pictures.files.get(start);
      if (file) {
        const [f, t] = partOf(file, upwards ? { ...from, y: file.height - from.y - from.h } : from, to);
        return gdi.clearPicture(file, f, t);
      }
      const pixels = pictures.at(start, () => read(bytes.subarray(start + at, end)));
      if (!pixels) return;
      const [f, t] = partOf(pixels, upwards ? countedUp(pixels, from) : from, to);
      gdi.picture(pixels, f, t, rop, pictures.ready);
    };
    const dib = (usage: number) => (part: Uint8Array) => readDib(part, null, usage, s.palette);
    const old = (part: Uint8Array) => readOldBitmap(part, s.ink, s.paper);

    switch (what) {
      case 0x0201:
        s.paper = color(r.u32());
        break;
      case 0x0209:
        s.ink = color(r.u32());
        break;
      case 0x0102:
        s.opaque = r.u16() !== 1;
        break;
      case 0x0103: {
        // Its window is always the picture; only whether it can be stretched is up to this.
        const mode = r.u16();
        if (pictures && (mode === ISOTROPIC || mode === ANISOTROPIC)) gdi.map({ mode });
        break;
      }
      case 0x0104:
        s.table = (r.u16() - 1) & 15;
        break;
      case 0x0106:
        s.winding = r.u16() === 2;
        break;
      case 0x0108:
        s.extra = r.i16();
        break;
      case 0x020a: {
        const [spaces, extra] = [r.u16(), r.i16()];
        s.spaces = spaces ? extra / spaces : 0;
        break;
      }
      case 0x012e:
        s.align = r.u16();
        break;
      case 0x020b:
        gdi.map({ windowAt: yx() });
        break;
      case 0x020c: {
        const [w, h] = yx();
        if (w && h && pictures) gdi.map({ window: [w, h] });
        break;
      }
      case 0x020f: {
        const [x, y] = yx();
        gdi.map({ windowAt: [s.windowAt[0] + x, s.windowAt[1] + y] });
        break;
      }
      case 0x0410: {
        const [dy, ny, dx, nx] = [r.i16(), r.i16(), r.i16(), r.i16()];
        if (dy && ny && dx && nx && pictures) gdi.map({ window: [(s.window[0] * nx) / dx, (s.window[1] * ny) / dy] });
        break;
      }
      case 0x001e:
        gdi.save();
        break;
      case 0x0127:
        gdi.restore(r.i16());
        break;

      case 0x0213:
        gdi.lineTo(...yx());
        break;
      case 0x0214:
        gdi.moveTo(...yx());
        break;
      case 0x0324:
        gdi.polygon(points(r.u16()));
        break;
      case 0x0325:
        gdi.lines(points(r.u16()));
        break;
      case 0x0538: {
        const counts = r.list(r.u16(), 2, () => r.u16());
        gdi.polygons(counts.map(points));
        break;
      }
      case 0x041b:
        gdi.rectangle(box());
        break;
      case 0x0418:
        gdi.ellipse(box());
        break;
      case 0x061c: {
        const [h, w] = [r.i16(), r.i16()];
        gdi.roundBox(box(), w, h);
        break;
      }
      case 0x0817:
      case 0x0830:
      case 0x081a: {
        const [to, from] = [yx(), yx()];
        gdi.arc(what === 0x0817 ? 'arc' : what === 0x0830 ? 'chord' : 'pie', box(), from, to);
        break;
      }
      case 0x041f: {
        const c = color(r.u32());
        gdi.dot(...yx(), c);
        break;
      }

      case 0x0415:
        gdi.clipBox(box(), DIFF);
        break;
      case 0x0416:
        gdi.clipBox(box(), AND);
        break;
      case 0x0220:
        gdi.moveClips(...yx());
        break;
      case 0x012c: {
        const region = tools[r.u16()];
        if (region?.is === 'region') gdi.clip(gdi.region(region.boxes), 'nonzero', REPLACE);
        else gdi.unclip();
        break;
      }
      case 0x0228:
      case 0x012b:
      case 0x012a:
      case 0x0429: {
        const region = tools[r.u16()];
        if (region?.is !== 'region') break;
        const brush = what === 0x0228 || what === 0x0429 ? tools[r.u16()] : s.brush;
        const shape = gdi.region(region.boxes);
        if (what === 0x012a) gdi.fill(shape, brushOf([0, 0, 0]), 5, 'nonzero');
        else if (brush?.is === 'brush') {
          if (what !== 0x0429) gdi.fill(shape, brush, s.table, 'nonzero');
          else if (brush.kind === 'solid')
            gdi.stroke(shape, { is: 'pen', color: brush.color, width: Math.max(r.i16(), r.i16()), join: 'miter' });
        }
        break;
      }

      case 0x012d: {
        const tool = tools[r.u16()];
        if (tool?.is === 'region') gdi.clip(gdi.region(tool.boxes), 'nonzero', REPLACE);
        else gdi.select(tool);
        break;
      }
      case 0x0234: {
        const tool = tools[r.u16()];
        if (tool?.is === 'palette') gdi.select(tool);
        break;
      }
      case 0x01f0:
        tools[r.u16()] = undefined;
        break;
      case 0x02fa: {
        const [style, width] = [r.u16(), r.i16()];
        r.u16();
        add(penStyle(style, width, color(r.u32())));
        break;
      }
      case 0x02fc: {
        const style = r.u16();
        const c = color(r.u32());
        add(brushStyle(style, c, r.u16(), s.ink, s.paper));
        break;
      }
      case 0x02fb: {
        const [height, width, turn, , weight] = r.list(5, 2, () => r.i16());
        const [italic, underline, strikeout, charset] = r.list(4, 1, () => r.u8());
        r.skip(3);
        const family = r.u8();
        const name = r.take8(32);
        const length = name.indexOf(0);
        const text = lettersIn(length < 0 ? name : name.subarray(0, length), charset === 2 ? 0 : charset);
        add({
          is: 'font',
          height: height ?? 0,
          width: width ?? 0,
          turn: turn ?? 0,
          weight: weight ?? 400,
          italic: !!italic,
          underline: !!underline,
          strikeout: !!strikeout,
          charset: charset ?? 0,
          family,
          name: text.map((l) => l.text).join(''),
        });
        break;
      }
      case 0x00f7: {
        r.u16();
        add({
          is: 'palette',
          colors: r.list(r.u16(), 4, (): Rgb => {
            const c: Rgb = [r.u8(), r.u8(), r.u8()];
            r.u8();
            return c;
          }),
        });
        break;
      }
      case 0x0142: {
        const [style, usage] = [r.u16(), r.u16()];
        const part = r.part(4, end - start);
        const size = new Reader(part).u32();
        const isDib = size === 12 || (size >= 40 && size <= 124);
        const pixels = (style === 3 && !isDib ? readOldBitmap(part, [0, 0, 0], [255, 255, 255]) : dib(usage)(part)) ?? blankPixels(1, 1)!;
        // One that's called a pattern, in black and white, is drawn in the colors of text and what's behind it.
        const two = style === 3 && new Reader(part.subarray(isDib ? (size === 12 ? 10 : 14) : 9)).u8() === 1;
        add({ is: 'brush', kind: 'pattern', pixels, ...(two ? { two } : {}) });
        break;
      }
      case 0x01f9: {
        r.u16();
        const [width, height, stride] = [r.i16(), r.i16(), r.i16()];
        const [planes, bits] = [r.u8(), r.u8()];
        const pixels = oldBitmap(r.part(32, end - start), { width, height, stride, planes, bits }, [0, 0, 0], [255, 255, 255]);
        add({ is: 'brush', kind: 'pattern', pixels: pixels ?? blankPixels(1, 1)!, ...(bits === 1 ? { two: true } : {}) });
        break;
      }
      case 0x06ff: {
        r.skip(10);
        const scans = r.u16();
        r.skip(10);
        const boxes: Box[] = [];
        for (let i = 0; i < scans && r.left; i++) {
          const n = r.u16();
          const [t, b] = [r.i16(), r.i16()];
          r.list(n >> 1, 4, () => boxes.push({ l: r.i16(), t, r: r.i16(), b }));
          r.u16();
        }
        add({ is: 'region', boxes });
        break;
      }
      case 0x02fd:
      case 0x06fe:
        // Pictures nothing can be done with yet still take a place among the tools.
        add({ is: 'region', boxes: [] });
        break;

      case 0x0521: {
        const n = r.u16();
        const letters = lettersIn(r.take8(n), s.font.charset);
        r.skip(n & 1);
        gdi.text(...yx(), { letters, steps: null });
        break;
      }
      case 0x0a32: {
        const [x, y] = yx();
        const [n, options] = [r.u16(), r.u16()];
        const around = options & (RECT_OPAQUE | RECT_CLIPS) ? { l: r.i16(), t: r.i16(), r: r.i16(), b: r.i16() } : undefined;
        const letters = lettersIn(r.take8(n), s.font.charset);
        r.skip(n & 1);
        const pairs = !!(options & 0x2000);
        const steps = r.left >= n * (pairs ? 4 : 2) ? r.list(n, 2, () => ({ across: r.i16(), up: pairs ? r.i16() : 0 })) : null;
        gdi.text(x, y, {
          letters,
          steps: steps?.length ? steps : null,
          box: around,
          opaque: !!(options & RECT_OPAQUE),
          clipped: !!(options & RECT_CLIPS),
        });
        break;
      }

      case 0x061d: {
        const rop = r.u32();
        const [w, h] = yx();
        const [x, y] = yx();
        gdi.picture(null, { x: 0, y: 0, w: 0, h: 0 }, { x, y, w, h }, rop, () => null as never);
        break;
      }
      case 0x0922:
      case 0x0940:
      case 0x0b23:
      case 0x0b41: {
        const rop = r.u32();
        const stretched = what === 0x0b23 || what === 0x0b41;
        const [sw, sh] = stretched ? yx() : [0, 0];
        const [sx, sy] = yx();
        // It says by its length whether there's a picture, or only the brush to fill with.
        const none = (end - start) / 2 === what >> 8;
        if (none) r.u16();
        const [w, h] = yx();
        const [x, y] = yx();
        const from = stretched ? { x: sx, y: sy, w: sw, h: sh } : { x: sx, y: sy, w, h };
        const read = what === 0x0940 || what === 0x0b41 ? dib(0) : old;
        if (none) gdi.picture(null, from, { x, y, w, h }, rop, () => null as never);
        else picture(r.at, read, from, { x, y, w, h }, rop);
        break;
      }
      case 0x0f43: {
        const rop = r.u32();
        const usage = r.u16();
        const [sw, sh] = yx();
        const [sx, sy] = yx();
        const [w, h] = yx();
        const [x, y] = yx();
        picture(r.at, dib(usage), { x: sx, y: sy, w: sw, h: sh }, { x, y, w, h }, rop, true);
        break;
      }
      case 0x0d33: {
        const usage = r.u16();
        r.skip(4);
        const [sx, sy] = yx();
        const [w, h] = yx();
        const [x, y] = yx();
        picture(r.at, dib(usage), { x: sx, y: sy, w, h }, { x, y, w, h }, 0xcc0020, true);
        break;
      }
    }
  });
  gdi.flush();
}
