import { describe, expect, it } from 'vitest';
import { oldBitmap, pictureFileIn, readDib, readOldBitmap, type Pixels, type Rgb } from './bitmap';
import { dib, i16, i32 } from './testFiles';

const bytes = (...n: number[]) => Uint8Array.from(n);
/** Colors as a bitmap has them: blue first, and a spare byte. */
const table = (...colors: Rgb[]) => colors.flatMap(([r, g, b]) => [b, g, r, 0]);
const [BLACK, WHITE, RED, GREEN, BLUE]: Rgb[] = [
  [0, 0, 0],
  [255, 255, 255],
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
];
const NAMES: [string, Rgb][] = [
  ['.', BLACK],
  ['w', WHITE],
  ['r', RED],
  ['g', GREEN],
  ['b', BLUE],
];
/** Its rows from the top down, a letter for each dot: a space where there's none. */
const look = (p: Pixels | null) =>
  p &&
  Array.from({ length: p.height }, (_, y) =>
    Array.from({ length: p.width }, (_, x) => {
      const [r, g, b, a] = p.data.subarray((y * p.width + x) * 4);
      return a ? (NAMES.find(([, c]) => c[0] === r && c[1] === g && c[2] === b)?.[0] ?? '?') : ' ';
    }).join(''),
  );
const read = (file: number[], usage?: number, palette?: Rgb[]) => readDib(Uint8Array.from(file), null, usage, palette);

describe('bitmaps in clip art', () => {
  it('are read whatever their colors take', () => {
    const colors = table(BLACK, WHITE, RED, GREEN, BLUE);
    // Each row is filled up to four bytes, and the first is the bottom one.
    expect(look(read(dib(3, 2, 1, [0b01000000, 0, 0, 0, 0b10100000, 0, 0, 0], table(BLACK, WHITE))))).toEqual(['w.w', '.w.']);
    expect(look(read(dib(3, 2, 4, [0x23, 0x40, 0, 0, 0x10, 0x10, 0, 0], colors)))).toEqual(['w.w', 'rgb']);
    expect(look(read(dib(3, 2, 8, [2, 3, 4, 0, 1, 0, 1, 0], colors)))).toEqual(['w.w', 'rgb']);
    expect(look(read(dib(1, 2, 24, [0, 0, 255, 0, 0, 255, 0, 0])))).toEqual(['g', 'r']);
    expect(look(read(dib(1, 2, 32, [0, 0, 255, 0, 0, 255, 0, 0])))).toEqual(['g', 'r']);
    // Five bits for each, as two bytes.
    expect(look(read(dib(3, 1, 16, i16(31 << 10, 31 << 5, 31, 0))))).toEqual(['rgb']);
  });

  it('can say which bits are which color', () => {
    const [ASKED, header] = [3, (bits: number, rows: number[]) => dib(2, 1, bits, rows, [], ASKED)];
    const masked = (bits: number, masks: number[], rows: number[]) => [...header(bits, []), ...i32(...masks), ...rows];
    expect(look(read(masked(16, [31 << 11, 63 << 5, 31], i16(31 << 11, 63 << 5))))).toEqual(['rg']);
    expect(look(read(masked(32, [255, 255 << 8, 255 << 16], i32(255, 255 << 16))))).toEqual(['rb']);
  });

  it('can be stored from the top row down, or with the old short header', () => {
    expect(look(read(dib(1, -2, 24, [0, 0, 255, 0, 0, 255, 0, 0])))).toEqual(['r', 'g']);
    const short = [...i32(12), ...i16(2, 1, 1, 8), 0, 0, 0, 0, 0, 255, ...new Array(254 * 3).fill(0), 1, 0, 0, 0];
    expect(look(read(short))).toEqual(['r.']);
  });

  it('take their colors from the drawing’s palette if they say so', () => {
    const [IN_PALETTE, palette] = [1, [BLACK, GREEN, BLUE]];
    // Two colors, each a number of two bytes.
    const file = [...dib(2, 1, 1, [], []), ...i16(2, 1), 0b01000000, 0, 0, 0];
    expect(look(read(file, IN_PALETTE, palette))).toEqual(['bg']);
  });

  it('of one byte a dot can be packed as runs', () => {
    const colors = table(BLACK, WHITE, RED, GREEN, BLUE);
    // Three red; two more as they are, a green and a blue; next row; past one; two white; the end.
    const runs = [3, 2, 0, 3, 3, 4, 4, 0, 0, 0, 0, 2, 1, 0, 2, 1, 0, 1];
    expect(look(read(dib(6, 2, 8, runs, colors, 1)))).toEqual(['.ww...', 'rrrgbb']);
  });

  it('of half a byte a dot can too', () => {
    const colors = table(BLACK, WHITE, RED, GREEN, BLUE);
    // Five that are red and green in turn; then three as they are.
    const runs = [5, 0x23, 0, 3, 0x41, 0x40, 0, 1];
    expect(look(read(dib(8, 1, 4, runs, colors, 2)))).toEqual(['rgrgrbwb']);
  });

  it('say how solid each dot is, unless all of them say nothing', () => {
    expect(read(dib(2, 1, 32, [0, 0, 128, 128, 0, 255, 0, 255]))!.alpha).toEqual(bytes(128, 255));
    expect(read(dib(2, 1, 32, [0, 0, 255, 0, 0, 255, 0, 0]))!.alpha).toBeUndefined();
  });

  it('that are cut short have the rows that are there', () => {
    // Three rows, and only the first two of them: the ones at the bottom.
    expect(look(read(dib(1, 3, 24, [0, 0, 255, 0, 0, 255, 0, 0])))).toEqual([' ', 'g', 'r']);
    expect(look(read(dib(4, 2, 8, [1, 0, 1, 0], table(BLACK, WHITE))))).toEqual(['    ', 'w.w.']);
    // Colors it doesn't have are its first.
    expect(look(read(dib(4, 1, 8, [5, 9, 250, 1], table(RED, WHITE))))).toEqual(['rrrw']);
  });

  it('that can’t be are nothing', () => {
    const dots = [0, 0, 0, 0];
    expect(read(dib(0, 5, 24, dots))).toBeNull();
    expect(read(dib(-3, 5, 24, dots))).toBeNull();
    expect(read(dib(2_000_000_000, 2_000_000_000, 24, dots))).toBeNull();
    expect(read(dib(1, 1, 7, dots))).toBeNull();
    expect(read(dib(1, 1, 24, []))).toBeNull();
    expect(read([1, 2, 3])).toBeNull();
    // Packed in a way Lumen has never heard of.
    expect(read(dib(1, 1, 24, dots, [], 77))).toBeNull();
  });

  it('that hold a whole PNG or JPEG give that', () => {
    const [JPEG, PNG] = [4, 5];
    expect(pictureFileIn(Uint8Array.from(dib(9, 9, 0, [1, 2, 3], [], PNG)), null)).toEqual(bytes(1, 2, 3));
    expect(pictureFileIn(Uint8Array.from(dib(9, 9, 0, [], [], JPEG)), bytes(4, 5))).toEqual(bytes(4, 5));
    expect(pictureFileIn(Uint8Array.from(dib(1, 1, 24, [0, 0, 0, 0])), null)).toBeNull();
  });

  it('from before Windows 3 are in the colors of their time', () => {
    const [kind, planes] = [0, 1];
    // Black and white is drawn in the colors of the text and what's behind it.
    const two = [...i16(kind, 3, 2, 2), planes, 1, 0b01000000, 0, 0b10100000, 0];
    expect(look(readOldBitmap(Uint8Array.from(two), RED, GREEN))).toEqual(['rgr', 'grg']);
    const size = { width: 2, height: 1, stride: 8, planes, bits: 32 };
    expect(look(oldBitmap(bytes(0, 0, 255, 0, 255, 0, 0, 0), size, BLACK, WHITE))).toEqual(['rb']);
    expect(oldBitmap(bytes(1), { ...size, planes: 4 }, BLACK, WHITE)).toBeNull();
  });
});
