/** Pictures made of dots inside a Windows metafile: device-independent bitmaps, whatever their colors. */
import { Reader } from './reader';

export type Rgb = readonly [r: number, g: number, b: number];

/** Dots, each four bytes: red, green, blue and how solid. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
  /** What its fourth byte said, for the few drawing commands that use it: some dot isn't solid. */
  alpha?: Uint8Array;
  /** Whether it's stored from the bottom row up, as most are: some commands count its rows from there. */
  upwards?: boolean;
}

/** More dots than any picture on a slide has; a damaged file can ask for billions. */
const MOST_DOTS = 100_000_000;

export const blankPixels = (width: number, height: number): Pixels | null =>
  width > 0 && height > 0 && width * height <= MOST_DOTS ? { width, height, data: new Uint8ClampedArray(width * height * 4) } : null;

/** What a bitmap's header says. */
interface Header {
  width: number;
  height: number;
  upwards: boolean;
  bits: number;
  compression: number;
  /** For 16 and 32 bits: which bits are red, green, blue (and how solid). */
  masks: number[] | null;
  colors: Rgb[];
  /** How long the header is with its colors: where the dots start, if they follow it. */
  length: number;
}

const [PLAIN, RLE8, RLE4, BITFIELDS, JPEG, PNG] = [0, 1, 2, 3, 4, 5];

/** The size of a DIB's header, if that's what it is. */
const isHeader = (size: number) => size === 12 || (size >= 40 && size <= 200);

/**
 * Reads a bitmap's header. `palette` has the colors of one that says its own are numbers in the
 * drawing's palette (`usage` 1) rather than colors.
 */
function readHeader(bytes: Uint8Array, usage: number, palette: readonly Rgb[]): Header | null {
  const r = new Reader(bytes);
  const size = r.u32();
  if (!isHeader(size)) return null;
  const old = size === 12;
  const width = old ? r.u16() : r.i32();
  const tall = old ? r.u16() : r.i32();
  r.u16();
  const bits = r.u16();
  const compression = old ? PLAIN : r.u32();
  r.skip(12);
  const used = old ? 0 : r.u32();
  let masks: number[] | null = null;
  r.at = 40;
  if (!old && (compression === BITFIELDS || compression === 6)) {
    masks = [r.u32(), r.u32(), r.u32()];
    // Only a header long enough for it says which bits are how solid.
    if (size >= 56) masks.push(r.u32());
  }
  r.at = masks && size === 40 ? 52 : size;
  // A whole PNG or JPEG in it has its colors itself, and says 0 bits here.
  const most = bits && bits <= 8 ? 1 << bits : 0;
  const count = bits <= 8 ? (used && used < most ? used : most) : Math.min(used, 256);
  const colors = r.list(count, usage === 1 ? 2 : old ? 3 : 4, (): Rgb => {
    if (usage === 1) return palette[r.u16()] ?? [0, 0, 0];
    const [b, g, red] = [r.u8(), r.u8(), r.u8()];
    if (!old) r.u8();
    return [red, g, b];
  });
  return { width, height: Math.abs(tall), upwards: tall > 0, bits, compression, masks, colors, length: r.at };
}

/** A JPEG or PNG kept whole inside a bitmap, which the web view decodes. */
export function pictureFileIn(header: Uint8Array, dots: Uint8Array | null): Uint8Array | null {
  const h = readHeader(header, 0, []);
  return h && (h.compression === JPEG || h.compression === PNG) ? (dots ?? header.subarray(h.length)) : null;
}

/** Undoes the run-length coding of 4- and 8-bit bitmaps: one byte a dot, from the bottom row up. */
function unrun(src: Uint8Array, width: number, height: number, four: boolean): Uint8Array {
  const out = new Uint8Array(width * height);
  let [x, y, at] = [0, 0, 0];
  const put = (value: number) => {
    if (x < width && y < height) out[y * width + x] = value;
    x++;
  };
  while (at + 1 < src.length && y < height) {
    const [n, v] = [src[at], src[at + 1]];
    at += 2;
    if (n) for (let i = 0; i < n; i++) put(four ? (i & 1 ? v & 15 : v >> 4) : v);
    else if (v === 0) [x, y] = [0, y + 1];
    else if (v === 1) break;
    else if (v === 2) {
      x += src[at] ?? 0;
      y += src[at + 1] ?? 0;
      at += 2;
    } else {
      const bytes = four ? (v + 1) >> 1 : v;
      for (let i = 0; i < v; i++) {
        const byte = src[at + (four ? i >> 1 : i)] ?? 0;
        put(four ? (i & 1 ? byte & 15 : byte >> 4) : byte);
      }
      at += bytes + (bytes & 1);
    }
  }
  return out;
}

/** A color's bits (`mask`) out of a dot's number, as 0–255. */
function channel(mask: number): (value: number) => number {
  if (!mask) return () => 0;
  let shift = 0;
  while (!((mask >>> shift) & 1)) shift++;
  const top = mask >>> shift;
  return (value) => Math.round((((value & mask) >>> shift) * 255) / top);
}

/**
 * Reads a bitmap: `header` has its colors, and its dots too when `dots` is null. Null if it's not
 * one that can be read. Rows a file cut short doesn't have stay see-through.
 */
export function readDib(header: Uint8Array, dots: Uint8Array | null, usage = 0, palette: readonly Rgb[] = []): Pixels | null {
  const h = readHeader(header, usage, palette);
  if (!h) return null;
  const { width, height, bits, compression, upwards } = h;
  const src = dots ?? header.subarray(h.length);
  const out = src.length ? blankPixels(width, height) : null;
  if (!out) return null;
  const { data } = out;
  out.upwards = upwards;
  const run = (compression === RLE8 && bits === 8) || (compression === RLE4 && bits === 4);
  if (!run && compression !== PLAIN && compression !== BITFIELDS && compression !== 6) return null;
  const rows = run ? unrun(src, width, height, bits === 4) : src;
  const stride = run ? width : ((width * bits + 31) >>> 5) * 4;
  const row = (y: number) => (upwards ? height - 1 - y : y) * stride;
  if (bits <= 8) {
    const per = run ? 8 : bits;
    if (per !== 1 && per !== 2 && per !== 4 && per !== 8) return null;
    // Without colors of its own, from black to white.
    const last = (1 << bits) - 1;
    const colors: Rgb[] = h.colors.length
      ? h.colors
      : Array.from({ length: last + 1 }, (_, i): Rgb => [0, 1, 2].map(() => (i * 255) / last) as never);
    for (let y = 0; y < height; y++) {
      const from = row(y);
      if (from + stride > rows.length && from + Math.ceil((width * per) / 8) > rows.length) continue;
      for (let x = 0; x < width; x++) {
        const bit = x * per;
        const index = (rows[from + (bit >> 3)] >> (8 - per - (bit & 7))) & ((1 << per) - 1);
        const color = colors[index] ?? colors[0];
        const p = (y * width + x) * 4;
        data[p] = color[0];
        data[p + 1] = color[1];
        data[p + 2] = color[2];
        data[p + 3] = 255;
      }
    }
    return out;
  }
  const bytes = bits / 8;
  if (bytes !== 2 && bytes !== 3 && bytes !== 4) return null;
  const masks = h.masks?.some(Boolean) ? h.masks : bytes === 2 ? [0x7c00, 0x3e0, 0x1f] : null;
  const [red, green, blue] = masks ? masks.map(channel) : [];
  const solid = masks?.[3] ? channel(masks[3]) : undefined;
  const alpha = bytes === 4 ? new Uint8Array(width * height) : undefined;
  let clear = false;
  let some = false;
  for (let y = 0; y < height; y++) {
    const from = row(y);
    if (from + width * bytes > rows.length) continue;
    for (let x = 0; x < width; x++) {
      const at = from + x * bytes;
      const p = (y * width + x) * 4;
      if (masks) {
        const value =
          bytes === 2
            ? rows[at] | (rows[at + 1] << 8)
            : (rows[at] | (rows[at + 1] << 8) | (rows[at + 2] << 16) | (rows[at + 3] << 24)) >>> 0;
        data[p] = red(value);
        data[p + 1] = green(value);
        data[p + 2] = blue(value);
        if (alpha) alpha[y * width + x] = solid ? solid(value) : bytes === 4 ? rows[at + 3] : 255;
      } else {
        data[p] = rows[at + 2];
        data[p + 1] = rows[at + 1];
        data[p + 2] = rows[at];
        if (alpha) alpha[y * width + x] = rows[at + 3];
      }
      data[p + 3] = 255;
      if (alpha) {
        const a = alpha[y * width + x];
        if (a !== 255) clear = true;
        if (a) some = true;
      }
    }
  }
  // All zeros is a file that left the byte empty, not a picture that can't be seen.
  if (alpha && clear && some) out.alpha = alpha;
  return out;
}

/**
 * A bitmap from before Windows 3, in the screen's own colors: its size, then its dots from the top
 * row down. One of black and white takes the two colors it's drawn in.
 */
export function readOldBitmap(bytes: Uint8Array, ink: Rgb, paper: Rgb): Pixels | null {
  const r = new Reader(bytes);
  r.u16();
  const [width, height, stride] = [r.i16(), r.i16(), r.i16()];
  const [planes, bits] = [r.u8(), r.u8()];
  return oldBitmap(bytes.subarray(10), { width, height, stride, planes, bits }, ink, paper);
}

interface OldBitmap {
  width: number;
  height: number;
  stride: number;
  planes: number;
  bits: number;
}

export function oldBitmap(dots: Uint8Array, { width, height, stride, planes, bits }: OldBitmap, ink: Rgb, paper: Rgb): Pixels | null {
  const out = blankPixels(width, height);
  if (!out || stride <= 0 || planes !== 1) return null;
  const depth = bits === 24 || bits === 32 ? bits / 8 : bits === 16 ? 2 : 0;
  if (bits !== 1 && !depth) return null;
  for (let y = 0; y < height; y++) {
    const from = y * stride;
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      if (bits === 1) {
        const at = from + (x >> 3);
        if (at >= dots.length) continue;
        const color = (dots[at] >> (7 - (x & 7))) & 1 ? paper : ink;
        out.data.set(color, p);
      } else {
        const at = from + x * depth;
        if (at + depth > dots.length) continue;
        if (depth === 2) {
          const v = dots[at] | (dots[at + 1] << 8);
          out.data.set([((v >> 11) & 31) * 8.226, ((v >> 5) & 63) * 4.048, (v & 31) * 8.226], p);
        } else out.data.set([dots[at + 2], dots[at + 1], dots[at]], p);
      }
      out.data[p + 3] = 255;
    }
  }
  return out;
}
