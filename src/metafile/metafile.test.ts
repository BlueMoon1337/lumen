import { gzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isMetafile, readMetafile } from './index';
import type { Decoded } from './pictures';
import { TestCanvas, TestImageData, type Rgba, type Source } from './testCanvas';
import { lettersIn } from './text';
import { ascii, cmd, comment, dib, emf, f32, i16, i32, old, plus, PLUS_START, wide, wmf } from './testFiles';

const [RED, GREEN, BLUE, BLACK, WHITE]: Rgba[] = [
  [255, 0, 0, 255],
  [0, 255, 0, 255],
  [0, 0, 255, 255],
  [0, 0, 0, 255],
  [255, 255, 255, 255],
];
const CLEAR: Rgba = [0, 0, 0, 0];
/** A color as the files have it. */
const rgb = ([r, g, b]: Rgba) => [r, g, b, 0];

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => new TestCanvas() });
  vi.stubGlobal('ImageData', TestImageData);
});
afterEach(() => vi.unstubAllGlobals());

const noFiles = async () => null;
const open = async (file: Uint8Array, decode: (blob: Blob) => Promise<Decoded | null> = noFiles) => (await readMetafile(file, decode))!;
/** What a file looks like, `size` dots across and as many down unless told otherwise. */
const drawn = async (file: Uint8Array, width = 100, height = width, decode?: (blob: Blob) => Promise<Decoded | null>) =>
  (await open(file, decode)).at(width, height) as unknown as TestCanvas;

describe('WMF clip art', () => {
  const size = (w: number, h: number) => [old(0x020b, ...i16(0, 0)), old(0x020c, ...i16(h, w))];
  const brush = (color: Rgba) => old(0x02fc, ...i16(0), ...rgb(color), ...i16(0));
  const pen = (color: Rgba, width: number, style = 0) => old(0x02fa, ...i16(style, width, 0), ...rgb(color));
  const select = (n: number) => old(0x012d, ...i16(n));
  const box = (l: number, t: number, r: number, b: number) => old(0x041b, ...i16(b, r, t, l));
  const NO_PEN = 5;

  it('is as big as it says, and drawn as large as it’s shown, with its pens and brushes', async () => {
    const file = wmf(
      [...size(1000, 500), brush(RED), pen(BLUE, 20), select(0), select(1), box(100, 100, 900, 400)],
      [0, 0, 1000, 500, 500],
    );
    const drawing = await open(file);
    // Two inches by one.
    expect([drawing.width, drawing.height]).toEqual([192, 96]);
    const small = await drawn(file, 100, 50);
    expect([small.width, small.height]).toEqual([100, 50]);
    expect(small.dot(50, 25)).toEqual(RED);
    expect(small.dot(9, 25)).toEqual(BLUE);
    expect(small.dot(10, 25)).toEqual(BLUE);
    expect(small.dot(12, 25)).toEqual(RED);
    // Nothing's behind it.
    expect(small.dot(5, 25)).toEqual(CLEAR);
    const big = await drawn(file, 1000, 500);
    expect(big.dot(105, 250)).toEqual(BLUE);
    expect(big.dot(115, 250)).toEqual(RED);
  });

  it('without its size in the file goes by its window, or by what it draws', async () => {
    const shape = [brush(GREEN), pen(BLACK, 0, NO_PEN), select(0), select(1), box(200, 100, 400, 200)];
    const windowed = await open(wmf([...size(800, 400), ...shape]));
    expect(windowed.width / windowed.height).toBe(2);
    expect((await drawn(wmf([...size(800, 400), ...shape]), 80, 40)).dot(30, 15)).toEqual(GREEN);
    const bare = await open(wmf(shape));
    expect([bare.width, bare.height]).toEqual([200, 100]);
    expect((await drawn(wmf(shape), 20, 10)).dot(0, 0)).toEqual(GREEN);
  });

  it('can count up from the bottom', async () => {
    // A quarter at the bottom left, which is where 0,0 is.
    const file = wmf([
      old(0x020b, ...i16(100, 0)),
      old(0x020c, ...i16(-100, 100)),
      brush(RED),
      pen(RED, 0, NO_PEN),
      select(0),
      select(1),
      box(0, 50, 50, 0),
    ]);
    const picture = await drawn(file);
    expect(picture.dot(25, 75)).toEqual(RED);
    expect(picture.dot(25, 25)).toEqual(CLEAR);
  });

  it('counts up from the bottom when its units do', async () => {
    const [TENTHS_OF_A_MILLIMETER, letters] = [2, font('Arial', -20, 0, 900)];
    const file = wmf(
      [
        old(0x0103, ...i16(TENTHS_OF_A_MILLIMETER)),
        brush(RED),
        pen(RED, 0, NO_PEN),
        select(0),
        select(1),
        box(0, 50, 50, 0),
        letters,
        select(2),
        write(50, 50, ascii('A')),
      ],
      [0, 0, 100, 100, 96],
    );
    const picture = await drawn(file);
    expect([picture.dot(25, 75), picture.dot(25, 25)]).toEqual([RED, CLEAR]);
    // Angles go the other way around then.
    expect(picture.context.texts[0].turn).toBe(90);
  });

  it('puts a new brush where an old one was let go', async () => {
    const letGo = old(0x01f0, ...i16(0));
    const file = wmf([
      ...size(100, 100),
      brush(RED),
      brush(GREEN),
      pen(RED, 0, NO_PEN),
      select(2),
      letGo,
      brush(BLUE),
      select(0),
      box(0, 0, 50, 100),
      select(1),
      box(50, 0, 100, 100),
    ]);
    const picture = await drawn(file);
    expect(picture.dot(25, 50)).toEqual(BLUE);
    expect(picture.dot(75, 50)).toEqual(GREEN);
  });

  /** Two dots by two: blue and white over red and green. */
  const FOUR = dib(2, 2, 24, [0, 0, 255, 0, 255, 0, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0]);

  it('has pictures stored from the bottom row up', async () => {
    const file = wmf([...size(100, 100), old(0x0f43, ...i32(0xcc0020), ...i16(0, 2, 2, 0, 0, 100, 100, 0, 0), ...FOUR)]);
    const picture = await drawn(file);
    expect([picture.dot(25, 25), picture.dot(75, 25), picture.dot(25, 75), picture.dot(75, 75)]).toEqual([BLUE, WHITE, RED, GREEN]);
  });

  it('has parts of pictures, with their rows counted from where each command does', async () => {
    const part = i16(1, 1, 0, 0, 100, 50);
    const [fromBottom, fromTop] = [
      old(0x0f43, ...i32(0xcc0020), ...i16(0), ...part, ...i16(0, 0), ...FOUR),
      old(0x0b41, ...i32(0xcc0020), ...part, ...i16(0, 50), ...FOUR),
    ];
    const picture = await drawn(wmf([...size(100, 100), fromBottom, fromTop]));
    expect([picture.dot(25, 50), picture.dot(75, 50)]).toEqual([RED, BLUE]);
  });

  it('has PNGs, which the web view reads', async () => {
    const [PNG, decode] = [5, vi.fn(async (_: Blob) => ({ width: 1, height: 1, dot: () => GREEN }) as unknown as ImageBitmap)];
    const file = wmf([
      ...size(100, 100),
      old(0x0f43, ...i32(0xcc0020), ...i16(0, 1, 1, 0, 0, 100, 100, 0, 0), ...dib(1, 1, 0, new Array(60).fill(9), [], PNG)),
    ]);
    expect((await drawn(file, 100, 100, decode)).dot(50, 50)).toEqual(GREEN);
    expect(decode.mock.calls[0][0].size).toBe(60);
  });

  it('draws an icon and its mask as one see-through picture', async () => {
    const BLACK_AND_WHITE = [0, 0, 0, 0, 255, 255, 255, 0];
    const stretched = (rop: number, picture: number[]) => old(0x0b41, ...i32(rop), ...i16(1, 2, 0, 0, 50, 100, 0, 0), ...picture);
    // The mask is black where the icon is, and white around it, where the icon itself is black.
    const mask = stretched(0x8800c6, dib(2, 1, 1, [0b01000000, 0, 0, 0], BLACK_AND_WHITE));
    const icon = stretched(0xee0086, dib(2, 1, 24, [0, 0, 255, 0, 0, 0, 0, 0]));
    const picture = await drawn(wmf([...size(100, 100), mask, icon]));
    expect(picture.dot(25, 25)).toEqual(RED);
    expect(picture.dot(75, 25)).toEqual(CLEAR);
  });

  it('mixes a picture with what’s below it', async () => {
    const all = dib(1, 1, 24, [255, 255, 255, 0]);
    const inverted = old(0x0b41, ...i32(0x660046), ...i16(1, 1, 0, 0, 100, 100, 0, 0), ...all);
    const picture = await drawn(
      wmf([...size(100, 100), brush(RED), pen(RED, 0, NO_PEN), select(0), select(1), box(0, 0, 50, 100), inverted]),
    );
    // Turned into its opposite; where the slide shows through, as if that's white.
    expect(picture.dot(25, 50)).toEqual([0, 255, 255, 255]);
    expect(picture.dot(75, 50)).toEqual(BLACK);
  });

  const font = (name: string, height: number, charset = 0, turn = 0) =>
    old(0x02fb, ...i16(height, 0, turn, turn, 700), 1, 0, 0, charset, 0, 0, 0, 0, ...ascii(name), ...new Array(32 - name.length).fill(0));
  const write = (x: number, y: number, text: number[], steps: number[] = []) =>
    old(0x0a32, ...i16(y, x, text.length, 0), ...text, ...(text.length % 2 ? [0] : []), ...i16(...steps));

  it('has text in the font, size and color it says, with words where they were', async () => {
    const file = wmf([
      ...size(100, 100),
      old(0x0102, ...i16(1)),
      old(0x0209, ...rgb(BLUE)),
      font('Arial', -20),
      select(0),
      write(10, 10, ascii('Hi you'), [10, 10, 12, 10, 10, 10]),
    ]);
    const { texts } = (await drawn(file)).context;
    // Its top is at 10, and the line its letters stand on 18 further down.
    expect(texts).toMatchObject([
      { text: 'Hi', x: 10, y: 28, size: 20, wide: 1, color: 'rgb(0, 0, 255)' },
      { text: 'you', x: 42, y: 28, size: 20, wide: 1 },
    ]);
    expect(texts[0].font).toMatch(/^italic 700 20px .*Arial/);
  });

  it('fits words of a wider font in the place they had', async () => {
    const file = wmf([...size(100, 100), font('Arial', -20), select(0), write(0, 0, ascii('long'), [8, 8, 8, 8])]);
    expect((await drawn(file)).context.texts).toMatchObject([{ text: 'long', x: 0, wide: 0.8 }]);
  });

  it('has text that runs up the page', async () => {
    const file = wmf([...size(100, 100), old(0x012e, ...i16(24)), font('Arial', -10, 0, 900), select(0), write(50, 90, ascii('Up'))]);
    expect((await drawn(file)).context.texts).toMatchObject([{ text: 'Up', x: 50, y: 90, turn: -90, size: 10 }]);
  });

  it('shows letters of symbol fonts as the symbols they stand for', async () => {
    const file = wmf([
      ...size(100, 100),
      font('Wingdings', -20, 2),
      font('Symbol', -20, 2),
      select(0),
      write(0, 0, [0x6c]),
      write(0, 20, [0xe0]),
      select(1),
      write(0, 40, [0x61]),
    ]);
    const { texts } = (await drawn(file)).context;
    expect(texts.map((t) => t.text)).toEqual(['●', '→', 'α']);
    // A font that any computer has.
    expect(texts[0].font).toContain('Times New Roman');
  });

  it('reads text of other languages by its character set', async () => {
    const file = wmf([
      ...size(100, 100),
      font('Arial', -20, 204),
      font('Arial', -20, 128),
      select(0),
      write(0, 0, [0xcf, 0xf0, 0xe8]),
      select(1),
      write(0, 40, [0x93, 0xfa, 0x96, 0x7b, 0xb1, 0x41]),
    ]);
    expect((await drawn(file)).context.texts.map((t) => t.text)).toEqual(['При', '日本ｱA']);
    // How many bytes each letter took says which widths are its.
    expect(lettersIn(Uint8Array.from([0x93, 0xfa, 0xb1, 0x41]), 128)).toEqual([
      { text: '日', units: 2 },
      { text: 'ｱ', units: 1 },
      { text: 'A', units: 1 },
    ]);
  });

  it('uses the newer drawing that Office keeps inside of it', async () => {
    const inside = emf([cmd(37, ...i32(0x80000004)), cmd(43, ...i32(0, 0, 100, 100))]);
    const half = 120;
    const piece = (from: number, to: number) => {
      const data = [...inside.slice(from, to)];
      const about = [...i32(0x43464d57, 1, 0x10000), ...i16(0), ...i32(0, 2, data.length, inside.length - to, inside.length)];
      return old(0x0626, ...i16(15, about.length + data.length), ...about, ...data);
    };
    const file = wmf([piece(0, half), piece(half, inside.length), ...size(100, 100), brush(RED), select(0), box(0, 0, 100, 100)]);
    expect((await drawn(file)).dot(50, 50)).toEqual(BLACK);
  });
});

describe('EMF clip art', () => {
  const brush = (n: number, color: Rgba) => cmd(39, ...i32(n, 0), ...rgb(color), ...i32(0));
  const pen = (n: number, color: Rgba, width: number, style = 0) => cmd(38, ...i32(n, style, width, 0), ...rgb(color));
  const select = (n: number) => cmd(37, ...i32(n));
  const box = (l: number, t: number, r: number, b: number) => cmd(43, ...i32(l, t, r, b));
  /** Ones that Windows always has. */
  const [NO_BRUSH, NO_PEN] = [0x80000005, 0x80000008];
  const filled = (color: Rgba) => [brush(1, color), select(1), select(NO_PEN)];

  it('is as big as its frame, whatever it draws there', async () => {
    const drawing = await open(emf([...filled(RED), box(10, 10, 50, 30)], [0, 0, 100, 50], [10, 10, 50, 30]));
    // 100 mm by 50, at 96 dots to an inch.
    expect([Math.round(drawing.width), Math.round(drawing.height)]).toEqual([378, 189]);
    const picture = drawing.at(100, 50) as unknown as TestCanvas;
    expect([picture.dot(30, 20), picture.dot(60, 20)]).toEqual([RED, CLEAR]);
  });

  it('whose frame has nothing of the drawing is as big as that', async () => {
    const picture = await drawn(emf([...filled(RED), box(500, 500, 600, 600)], [0, 0, 100, 100], [500, 500, 599, 599]));
    expect(picture.dot(50, 50)).toEqual(RED);
  });

  it('that’s upside down in its frame is turned over', async () => {
    // Enterprise Architect's: it counts up from the bottom, and leaves that out.
    const file = emf([...filled(RED), box(0, -100, 100, -50), ...filled(BLUE), box(0, -50, 100, 0)], [0, 0, 100, 100], [0, -100, 99, -1]);
    const picture = await drawn(file);
    expect([picture.dot(50, 25), picture.dot(50, 75)]).toEqual([BLUE, RED]);
  });

  it('fills shapes with holes as it says', async () => {
    const boxes = cmd(
      8,
      ...i32(0, 0, 100, 100),
      ...i32(2, 8, 4, 4),
      ...i32(0, 0, 100, 0, 100, 100, 0, 100),
      ...i32(25, 25, 75, 25, 75, 75, 25, 75),
    );
    const rule = (n: number) => cmd(19, ...i32(n));
    const holed = await drawn(emf([...filled(GREEN), rule(1), boxes]));
    expect([holed.dot(10, 50), holed.dot(50, 50)]).toEqual([GREEN, CLEAR]);
    const whole = await drawn(emf([...filled(GREEN), rule(2), boxes]));
    expect(whole.dot(50, 50)).toEqual(GREEN);
  });

  it('closes a path that’s filled and drawn along, but not one that’s only drawn along', async () => {
    const corner = [cmd(59), cmd(27, ...i32(10, 10)), cmd(54, ...i32(90, 10)), cmd(54, ...i32(90, 90)), cmd(60)];
    const both = await drawn(emf([brush(1, RED), pen(2, BLUE, 4), select(1), select(2), ...corner, cmd(63)]));
    expect([both.dot(70, 40), both.dot(50, 50)]).toEqual([RED, BLUE]);
    // Each of its figures.
    const small = [cmd(27, ...i32(10, 60)), cmd(54, ...i32(10, 90)), cmd(54, ...i32(40, 90))];
    const two = await drawn(emf([pen(2, BLUE, 4), select(2), select(NO_BRUSH), ...corner.slice(0, -1), ...small, cmd(60), cmd(63)]));
    expect([two.dot(50, 50), two.dot(25, 75), two.dot(10, 75)]).toEqual([BLUE, BLUE, BLUE]);
    const along = await drawn(emf([pen(2, BLUE, 4), select(2), ...corner, cmd(64)]));
    expect([along.dot(50, 10), along.dot(70, 40), along.dot(50, 50)]).toEqual([BLUE, CLEAR, CLEAR]);
  });

  it('keeps to its clips until they’re given back', async () => {
    const clip = (l: number, t: number, r: number, b: number) => cmd(30, ...i32(l, t, r, b));
    const file = emf([
      ...filled(RED),
      cmd(33),
      clip(20, 20, 80, 80),
      // Not in the middle.
      cmd(29, ...i32(40, 40, 60, 60)),
      box(0, 0, 100, 100),
      cmd(34, ...i32(-1)),
      ...filled(BLUE),
      box(0, 0, 10, 10),
    ]);
    const picture = await drawn(file);
    expect([picture.dot(5, 5), picture.dot(15, 50), picture.dot(30, 50), picture.dot(50, 50)]).toEqual([BLUE, CLEAR, RED, CLEAR]);
  });

  it('can have clips that stay when the others go', async () => {
    const [clip, keep, REPLACE] = [cmd(30, ...i32(0, 0, 50, 100)), cmd(28), 5];
    const picture = await drawn(
      emf([...filled(RED), clip, keep, cmd(30, ...i32(0, 0, 10, 10)), cmd(75, ...i32(0, REPLACE)), box(0, 0, 100, 100)]),
    );
    expect([picture.dot(25, 50), picture.dot(75, 50)]).toEqual([RED, CLEAR]);
  });

  it('scales, moves and turns what it draws', async () => {
    // A quarter turn around 50,50.
    const turn = cmd(35, ...f32(0, 1, -1, 0, 100, 0));
    const picture = await drawn(emf([...filled(RED), turn, box(0, 0, 20, 100)]));
    expect([picture.dot(50, 10), picture.dot(10, 50)]).toEqual([RED, CLEAR]);
    const doubled = await drawn(
      emf([...filled(RED), cmd(17, ...i32(8)), cmd(9, ...i32(50, 50)), cmd(11, ...i32(100, 100)), box(20, 20, 40, 40)]),
    );
    expect([doubled.dot(30, 30), doubled.dot(70, 70), doubled.dot(90, 90)]).toEqual([CLEAR, RED, CLEAR]);
  });

  it('draws round shapes, and parts of them', async () => {
    const circle = await drawn(emf([...filled(RED), cmd(42, ...i32(0, 0, 100, 100))]));
    expect([circle.dot(50, 2), circle.dot(5, 5), circle.dot(20, 20)]).toEqual([RED, CLEAR, RED]);
    // A quarter from three o'clock to twelve: the other way around from a clock's hands.
    const pie = await drawn(emf([...filled(RED), cmd(47, ...i32(0, 0, 100, 100, 100, 50, 50, 0))]));
    expect([pie.dot(70, 30), pie.dot(30, 30), pie.dot(70, 70)]).toEqual([RED, CLEAR, CLEAR]);
  });

  it('dashes thin lines only, and none thinner than a dot', async () => {
    const line = [cmd(27, ...i32(0, 50)), cmd(54, ...i32(100, 50))];
    const file = emf([pen(1, BLUE, 0, 1), select(1), ...line, pen(2, BLUE, 10, 1), select(2), ...line]);
    expect((await drawn(file)).context.lines).toMatchObject([
      { width: 1, dash: [18, 6] },
      { width: 10, dash: [] },
    ]);
  });

  /** A pen that says how its dashes and ends are. */
  it('has wide lines with ends and dashes of their own', async () => {
    const wideDashes = 0x10000 | 0x200 | 0x2000 | 1;
    const own = cmd(95, ...i32(1, 0, 0, 0, 0, wideDashes, 10, 0), ...rgb(RED), ...i32(0, 0));
    const file = emf([own, select(1), cmd(27, ...i32(0, 50)), cmd(54, ...i32(100, 50))]);
    expect((await drawn(file)).context.lines).toEqual([{ width: 10, cap: 'butt', join: 'miter', dash: [30, 10] }]);
  });

  const font = (n: number, name: string, height: number) =>
    cmd(82, ...i32(n, height, 0, 0, 0, 400), 0, 1, 0, 0, 0, 0, 0, 0, ...wide(name.padEnd(32, '\0')));
  const write = (x: number, y: number, text: string, options = 0, around = [0, 0, 0, 0]) =>
    cmd(84, ...i32(0, 0, 0, 0, 1), ...f32(1, 1), ...i32(x, y, text.length, 76, options, ...around, 0), ...wide(text));

  it('has text on its line, around the middle, and underlined', async () => {
    // Centered, with its line at the height given.
    const align = cmd(22, ...i32(24 | 6));
    const file = emf([cmd(18, ...i32(1)), align, cmd(24, ...rgb(GREEN)), font(1, 'Georgia', -20), select(1), write(50, 60, 'Amén')]);
    const picture = await drawn(file);
    expect(picture.context.texts).toMatchObject([{ text: 'Amén', x: 30, y: 60, size: 20, color: 'rgb(0, 255, 0)' }]);
    expect([picture.dot(50, 62), picture.dot(20, 62)]).toEqual([GREEN, CLEAR]);
  });

  it('colors in the box behind text', async () => {
    const [opaque, clipped] = [2, 4];
    const file = emf([cmd(25, ...rgb(BLUE)), font(1, 'Arial', -20), select(1), write(10, 10, 'A', opaque | clipped, [0, 0, 40, 40])]);
    const picture = await drawn(file);
    expect([picture.dot(35, 35), picture.dot(45, 45)]).toEqual([BLUE, CLEAR]);
  });

  /** A command with a picture `at` 100: AlphaBlend (114) or TransparentBlt (116), drawn over everything. */
  const shown = (what: number, how: number, picture: number[], header: number, w: number, h: number) =>
    cmd(
      what,
      ...i32(0, 0, 0, 0, 0, 0, 100, 100, how, 0, 0),
      ...f32(1, 0, 0, 1, 0, 0),
      ...i32(0, 0, 108, header, 108 + header, picture.length - header, w, h),
      ...picture,
    );

  it('has pictures that are see-through, all over or in places', async () => {
    const half = await drawn(emf([shown(114, 0x00800000, dib(1, 1, 24, [0, 0, 255, 0]), 40, 1, 1)]));
    expect(half.dot(50, 50)).toEqual([255, 0, 0, 128]);
    // Each dot says how solid it is, with its color less for it already.
    const own = await drawn(emf([shown(114, 0x01ff0000, dib(2, 1, 32, [0, 0, 128, 128, 0, 255, 0, 255]), 40, 2, 1)]));
    expect([own.dot(25, 50), own.dot(75, 50)]).toEqual([[255, 0, 0, 128], GREEN]);
    // One color stands for nothing.
    const without = await drawn(emf([shown(116, 0x00ff00, dib(2, 1, 24, [0, 255, 0, 0, 0, 255, 0, 0]), 40, 2, 1)]));
    expect([without.dot(25, 50), without.dot(75, 50)]).toEqual([CLEAR, RED]);
  });

  it('stays see-through around what’s mixed with the slide', async () => {
    const WITH_WHAT_IS_BELOW = 0x660046;
    const white = dib(1, 1, 24, [255, 255, 255, 0]);
    const inverted = cmd(81, ...i32(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 80, 40, 120, 4, 0, WITH_WHAT_IS_BELOW, 50, 50), ...white);
    const half = shown(114, 0x00800000, dib(1, 1, 24, [0, 0, 255, 0]), 40, 1, 1);
    const picture = await drawn(emf([inverted, cmd(30, ...i32(50, 50, 100, 100)), half]));
    expect([picture.dot(25, 25), picture.dot(75, 25)]).toEqual([BLACK, CLEAR]);
    const [r, g, b, a] = picture.dot(75, 75);
    expect(a).toBeGreaterThan(126);
    expect(a).toBeLessThan(130);
    expect(r).toBeGreaterThan(250);
    expect(g + b).toBeLessThan(6);
  });

  it('has colors that run into each other', async () => {
    const corner = (x: number, y: number, [r, g, b]: Rgba) => [...i32(x, y), ...i16(r << 8, g << 8, b << 8, 0)];
    const run = (how: number) =>
      emf([cmd(118, ...i32(0, 0, 100, 100, 2, 1, how), ...corner(0, 0, RED), ...corner(100, 100, BLUE), ...i32(0, 1))]);
    const across = await drawn(run(0));
    expect([across.dot(0, 50), across.dot(99, 50)]).toEqual([
      [254, 0, 1, 255],
      [1, 0, 254, 255],
    ]);
    const down = await drawn(run(1));
    expect([down.dot(50, 0), down.dot(50, 99)]).toEqual([
      [254, 0, 1, 255],
      [1, 0, 254, 255],
    ]);
  });

  it('keeps going past a command that’s damaged, and stops where the file does', async () => {
    const shapes = [...filled(RED), box(0, 0, 50, 100)];
    // Points it doesn't have, a picture that's not there, a brush that isn't either.
    const broken = [cmd(3, ...i32(0, 0, 0, 0, 1_000_000)), cmd(81, ...i32(0, 0, 0, 0)), select(77), cmd(61), cmd(63), cmd(34, ...i32(-5))];
    const whole = emf([...shapes, ...broken, box(50, 0, 100, 50), box(50, 50, 100, 100)]);
    const picture = await drawn(whole);
    expect([picture.dot(25, 50), picture.dot(75, 25), picture.dot(75, 75)]).toEqual([RED, RED, RED]);
    // Without its end, and half of the last box.
    const cut = await drawn(whole.slice(0, whole.length - 30));
    expect([cut.dot(25, 50), cut.dot(75, 25), cut.dot(75, 75)]).toEqual([RED, RED, CLEAR]);
  });

  /** One picture, 2 by 1, drawn over everything as the file (a PNG) it's kept as. */
  const kept = (file: number[]) =>
    cmd(81, ...i32(0, 0, 0, 0, 0, 0, 0, 0, 2, 1, 80, 40, 120, file.length, 0, 0xcc0020, 100, 100), ...dib(2, 1, 0, [], [], 5), ...file);

  it('draws the rest when one of its pictures can’t be', async () => {
    const gone = {
      get width(): number {
        throw new Error('closed');
      },
    };
    const file = emf([...filled(RED), kept([1, 2, 3, 4]), box(0, 0, 100, 100)]);
    expect((await drawn(file, 100, 100, async () => gone as ImageBitmap)).dot(50, 50)).toEqual(RED);
    expect((await drawn(file, 100, 100, noFiles)).dot(50, 50)).toEqual(RED);
  });

  it('gets the pictures it keeps whole decoded once, and lets go of them', async () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];
    const picture = { width: 2, height: 1, dot: (x: number) => (x ? BLUE : GREEN), close: vi.fn() };
    vi.stubGlobal('ImageBitmap', Object);
    const decode = vi.fn(async (_: Blob) => picture as unknown as ImageBitmap);
    const drawing = await open(emf([kept(png)]), decode);
    expect([...new Uint8Array(await decode.mock.calls[0][0].arrayBuffer())]).toEqual(png);
    const at = (size: number) => drawing.at(size, size) as unknown as TestCanvas;
    expect([at(100).dot(25, 50), at(100).dot(75, 50), at(50).dot(40, 20)]).toEqual([GREEN, BLUE, BLUE]);
    expect(decode).toHaveBeenCalledTimes(1);
    drawing.close();
    expect(picture.close).toHaveBeenCalledTimes(1);
  });
});

describe('EMF+ clip art', () => {
  const select = (n: number) => cmd(37, ...i32(n));
  const black = [select(0x80000004), cmd(43, ...i32(0, 0, 100, 100))];
  /** A color with how solid it is, as these files have it. */
  const argb = ([r, g, b, a]: Rgba) => [b, g, r, a];
  /** A box filled with a color, in whole numbers. */
  const fill = (color: Rgba, x: number, y: number, w: number, h: number) =>
    plus(0x400a, 0xc000, ...argb(color), ...i32(1), ...i16(x, y, w, h));
  const [BRUSH, PEN, PATH, IMAGE, FONT] = [1, 2, 3, 5, 6];
  const object = (kind: number, n: number, ...data: number[]) => plus(0x4008, (kind << 8) | n, ...i32(0xdbc01002), ...data);

  it('is drawn instead of the same drawing in old commands', async () => {
    const picture = await drawn(emf([comment(PLUS_START, fill(RED, 0, 0, 50, 100)), ...black]));
    expect([picture.dot(25, 50), picture.dot(75, 50)]).toEqual([RED, CLEAR]);
  });

  it('is drawn with the old commands where it leaves it to them', async () => {
    const GET_DC = plus(0x4004, 0);
    const file = emf([
      comment(PLUS_START, GET_DC),
      ...black,
      comment(fill(RED, 0, 0, 50, 100)),
      select(0x80000000),
      cmd(43, ...i32(0, 0, 100, 100)),
    ]);
    const picture = await drawn(file);
    expect([picture.dot(25, 50), picture.dot(75, 50)]).toEqual([RED, BLACK]);
  });

  it('has colors that are see-through', async () => {
    const picture = await drawn(emf([comment(PLUS_START, fill([255, 0, 0, 128], 0, 0, 100, 100))]));
    expect(picture.dot(50, 50)).toEqual([255, 0, 0, 128]);
  });

  it('moves, scales and turns what comes after, and goes back', async () => {
    const [save, restore] = [plus(0x4025, 0, ...i32(1)), plus(0x4026, 0, ...i32(1))];
    const [move, scale] = [plus(0x402d, 0, ...f32(50, 0)), plus(0x402e, 0, ...f32(0.5, 0.5))];
    const file = emf([comment(PLUS_START, save, move, scale, fill(RED, 0, 0, 100, 100), restore, fill(BLUE, 0, 50, 50, 50))]);
    const picture = await drawn(file);
    expect([picture.dot(75, 25), picture.dot(75, 75), picture.dot(25, 25), picture.dot(25, 75)]).toEqual([RED, CLEAR, CLEAR, BLUE]);
  });

  it('keeps to its clips', async () => {
    const [set, exclude, reset] = [0, 4, plus(0x4031, 0)];
    const clip = (how: number, ...box: number[]) => plus(0x4032, how << 8, ...f32(...box));
    const file = emf([
      comment(
        PLUS_START,
        clip(set, 0, 0, 50, 100),
        clip(exclude, 0, 0, 50, 50),
        fill(RED, 0, 0, 100, 100),
        reset,
        fill(BLUE, 90, 0, 10, 10),
      ),
    ]);
    const picture = await drawn(file);
    expect([picture.dot(25, 25), picture.dot(25, 75), picture.dot(75, 75), picture.dot(95, 5)]).toEqual([CLEAR, RED, CLEAR, BLUE]);
  });

  it('draws paths with brushes and pens of its own', async () => {
    const solid = (color: Rgba) => [...i32(0xdbc01002, 0), ...argb(color)];
    // A triangle that's closed, in fractions.
    const path = object(PATH, 1, ...i32(3, 0), ...f32(10, 10, 90, 10, 90, 90), 0, 1, 0x81, 0);
    const brush = plus(0x4008, (BRUSH << 8) | 2, ...solid(RED));
    const pen = object(PEN, 3, ...i32(0, 0, 0), ...f32(4), ...solid(BLUE));
    const file = emf([comment(PLUS_START, path, brush, pen, plus(0x4014, 1, ...i32(2)), plus(0x4015, 1, ...i32(3)))]);
    const picture = await drawn(file);
    expect([picture.dot(70, 40), picture.dot(50, 50), picture.dot(30, 70)]).toEqual([RED, BLUE, CLEAR]);
  });

  it('has lines with joins, dashes and widths of their own', async () => {
    const [joins, dashes, MILLIMETERS, ROUND] = [8, 0x100, 6, 2];
    const pen = object(
      PEN,
      1,
      ...i32(0, joins | dashes, MILLIMETERS),
      ...f32(10),
      ...i32(ROUND, 2),
      ...f32(2, 3),
      ...i32(0xdbc01002, 0),
      ...argb(RED),
    );
    const file = emf([comment(PLUS_START, pen, plus(0x400d, 0x4001, ...i32(3), ...i16(0, 50, 100, 50, 100, 90)))]);
    const [line] = (await drawn(file)).context.lines;
    // At its own 96 dots to an inch.
    expect(line).toMatchObject({ cap: 'butt', join: 'round' });
    expect(line.width).toBeCloseTo(37.8, 1);
    expect(line.dash.map((n) => Math.round(n / line.width))).toEqual([2, 3]);
  });

  it('puts an arrow where a line ends, and stops the line there', async () => {
    const [ends, arrow] = [4, 0x14];
    const pen = object(PEN, 1, ...i32(0, ends, 0), ...f32(10), ...i32(arrow), ...i32(0xdbc01002, 0), ...argb(RED));
    const file = emf([comment(PLUS_START, pen, plus(0x400d, 0x4001, ...i32(2), ...i16(0, 50, 100, 50)))]);
    const picture = await drawn(file);
    // Ten wide, and the arrow twice that at its back, which is 17.5 before its point.
    expect([picture.dot(40, 47), picture.dot(40, 42), picture.dot(84, 42), picture.dot(98, 47)]).toEqual([RED, CLEAR, RED, CLEAR]);
  });

  const picture: Source & { close: () => void } = { width: 2, height: 1, dot: (x) => (x ? BLUE : GREEN), close: () => {} };
  const decode = vi.fn(async (_: Blob) => picture as unknown as ImageBitmap);
  const [BITMAP, PACKED] = [1, 1];

  it('has pictures as files in it', async () => {
    decode.mockClear();
    const image = object(IMAGE, 1, ...i32(BITMAP, 0, 0, 0, 0, PACKED), 7, 8, 9, 10);
    const show = plus(0x401a, 0x4001, ...i32(0, 2), ...f32(0, 0, 2, 1), ...i16(0, 0, 100, 100));
    const result = await drawn(emf([comment(PLUS_START, image, show)]), 100, 100, decode);
    expect([...new Uint8Array(await decode.mock.calls[0][0].arrayBuffer())]).toEqual([7, 8, 9, 10]);
    expect([result.dot(25, 50), result.dot(75, 50)]).toEqual([GREEN, BLUE]);
  });

  it('puts together a picture that comes in pieces', async () => {
    decode.mockClear();
    const whole = [...i32(0xdbc01002, BITMAP, 0, 0, 0, 0, PACKED), 1, 2, 3, 4, 5, 6, 7, 8];
    const piece = (from: number, to: number) => plus(0x4008, 0x8000 | (IMAGE << 8) | 1, ...i32(whole.length), ...whole.slice(from, to));
    await drawn(emf([comment(PLUS_START, piece(0, 20)), comment(piece(20, 32)), comment(piece(32, whole.length))]), 100, 100, decode);
    expect([...new Uint8Array(await decode.mock.calls[0][0].arrayBuffer())]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('has text in a box', async () => {
    const font = object(FONT, 1, ...f32(20), ...i32(2, 1, 0, 5), ...wide('Arial'), 0, 0);
    const write = plus(0x401c, 0x8001, ...argb(BLUE), ...i32(0, 6), ...f32(0, 0, 60, 100), ...wide('to you'));
    const { texts } = (await drawn(emf([comment(PLUS_START, font, write)]))).context;
    // Six letters of 10 don't fit in 60 less a sixth of the size on both sides, so it's broken between its words.
    expect(texts).toMatchObject([
      { text: 'to', x: 3.33, y: 18, size: 20, color: 'rgba(0, 0, 255, 1)' },
      { text: 'you', x: 3.33, y: 38 },
    ]);
    expect(texts[0].font).toMatch(/^700 20px .*Arial/);
  });
});

describe('metafiles', () => {
  const RED_BOX = emf([cmd(39, ...i32(1, 0), 255, 0, 0, 0, ...i32(0)), cmd(37, ...i32(1)), cmd(43, ...i32(0, 0, 100, 100))]);

  it('are read packed too', async () => {
    expect((await drawn(gzipSync(RED_BOX))).dot(50, 50)).toEqual(RED);
  });

  it('are told by what’s in them, and anything else isn’t one', async () => {
    expect(isMetafile(RED_BOX)).toBe(true);
    expect(isMetafile(wmf([], [0, 0, 10, 10, 96]))).toBe(true);
    const packed = gzipSync(RED_BOX);
    const others: number[][] = [
      [],
      [1],
      [0x1f, 0x8b],
      [0x1f, 0x8b, 8],
      ascii('%PDF-1.7 and so on, for a while'),
      [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13],
      // Packed, but damaged; or cut short.
      [...packed.slice(0, 20), ...packed.slice(40)],
      [...packed.slice(0, packed.length / 2)],
      // One that says it's 4 GB once it's unpacked.
      [...packed.slice(0, -4), 255, 255, 255, 255],
      [...gzipSync(Uint8Array.from(ascii('not a drawing')))],
      // Nothing in it, not even how big it is.
      [...RED_BOX.slice(0, 40)],
      [...wmf([])],
    ];
    for (const bytes of others) expect(await readMetafile(Uint8Array.from(bytes), noFiles)).toBeNull();
  });

  it('are drawn once for each of the last few sizes, and never larger than a slide needs', async () => {
    const drawing = await open(RED_BOX);
    const [a, b] = [drawing.at(100, 100), drawing.at(50, 50)];
    expect(drawing.at(100.2, 99.8)).toBe(a);
    expect(drawing.at(50, 50)).toBe(b);
    drawing.at(60, 60);
    drawing.at(70, 70);
    expect(drawing.at(100, 100)).not.toBe(a);
    const huge = drawing.at(20_000, 10_000);
    expect([huge.width, huge.height]).toEqual([2560, 1280]);
    const none = drawing.at(0, 0);
    expect([none.width, none.height]).toEqual([1, 1]);
  });

  it('can have another one inside', async () => {
    const object = (n: number, ...data: number[]) => plus(0x4008, (5 << 8) | n, ...i32(0xdbc01002), ...data);
    const METAFILE = 2;
    const show = plus(0x401a, 0x4001, ...i32(0, 2), ...f32(0, 0, 100, 100), ...i16(0, 0, 50, 50));
    const file = emf([comment(PLUS_START, object(1, ...i32(METAFILE, 3, RED_BOX.length), ...RED_BOX), show)]);
    const picture = await drawn(file);
    expect([picture.dot(25, 25), picture.dot(75, 75)]).toEqual([RED, CLEAR]);
  });

  it('inside of each other without end stop somewhere', async () => {
    const METAFILE = 2;
    let file = RED_BOX;
    for (let i = 0; i < 8; i++) {
      const image = plus(
        0x4008,
        (5 << 8) | 1,
        ...i32(0xdbc01002, METAFILE, 3, file.length),
        ...file,
        ...new Array(-file.length & 3).fill(0),
      );
      file = emf([comment(PLUS_START, image, plus(0x401a, 0x4001, ...i32(0, 2), ...f32(0, 0, 100, 100), ...i16(0, 0, 100, 100)))]);
    }
    expect((await drawn(file)).dot(50, 50)).toEqual(CLEAR);
  });
});
