import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckElement, DeckFill, DeckPicture, DeckShape } from './deck';
import { drawDeckSlide, fileImage } from './deckRender';
import { TestCanvas, TestImageData, TestPath, type Rgba } from './metafile/testCanvas';
import type { Picture } from './pictures';

const [RED, BLUE, BLACK, WHITE]: Rgba[] = [
  [255, 0, 0, 255],
  [0, 0, 255, 255],
  [0, 0, 0, 255],
  [255, 255, 255, 255],
];

beforeEach(() => {
  vi.stubGlobal('document', { createElement: () => new TestCanvas() });
  vi.stubGlobal('ImageData', TestImageData);
  vi.stubGlobal('Path2D', TestPath);
});
afterEach(() => vi.unstubAllGlobals());

describe('clip art on a slide', () => {
  /** Clip art of 100 × 50, red on its left and blue on its right, which remembers how large it was asked for. */
  function clipArt() {
    const asked: number[][] = [];
    const at = (w: number, h: number) => {
      const [width, height] = [Math.round(w), Math.round(h)];
      asked.push([width, height]);
      return { width, height, dot: (x: number) => (x < width / 2 ? RED : BLUE) };
    };
    return { asked, art: { width: 100, height: 50, at, close: () => {} } as unknown as Picture };
  }
  /** A white slide of 400 × 200 with these on it, shown at `scale`. */
  function drawn(elements: DeckElement[], art: Picture, scale = 1) {
    const canvas = new TestCanvas();
    [canvas.width, canvas.height] = [400 * scale, 200 * scale];
    canvas.context.scale(scale, scale);
    const slide = { background: null, elements, text: '', notes: '', hidden: false };
    drawDeckSlide(canvas.context as unknown as CanvasRenderingContext2D, { width: 400, height: 200 }, slide, new Map([['art', art]]));
    return canvas;
  }
  const box = {
    x: 100,
    y: 50,
    w: 200,
    h: 100,
    rotation: 0,
    flipH: false,
    flipV: false,
    geometry: { preset: 'rect', adjust: {} },
    stroke: null,
  };
  const picture = (more: Partial<DeckPicture> = {}): DeckPicture => ({ kind: 'picture', image: 'art', ...box, ...more });
  const filled = (fill: Partial<DeckFill>): DeckShape => ({
    kind: 'shape',
    ...box,
    fill: { kind: 'image', image: 'art', ...fill } as DeckFill,
  });

  it('is drawn for just as many dots as it takes there', () => {
    const { art, asked } = clipArt();
    const slide = drawn([picture()], art);
    expect([slide.dot(99, 100), slide.dot(100, 100), slide.dot(199, 100), slide.dot(200, 100), slide.dot(300, 100)]).toEqual([
      WHITE,
      RED,
      RED,
      BLUE,
      WHITE,
    ]);
    // On a screen twice as sharp, and as a small thumbnail.
    drawn([picture()], art, 2);
    drawn([picture()], art, 0.1);
    // Turned and mirrored it's as large as ever.
    const turned = drawn([picture({ rotation: 90, flipH: true })], art);
    expect([turned.dot(200, 10), turned.dot(200, 190), turned.dot(110, 100)]).toEqual([BLUE, RED, WHITE]);
    expect(asked).toEqual([
      [200, 100],
      [400, 200],
      [20, 10],
      [200, 100],
    ]);
  });

  it('that’s cropped is drawn as large as all of it would be', () => {
    const { art, asked } = clipArt();
    // Three quarters of it are left: its blue half, and half of the red one.
    const slide = drawn([picture({ crop: { l: 0.25, t: 0.5, r: 0, b: 0 } })], art);
    expect(asked).toEqual([[267, 200]]);
    expect([slide.dot(100, 60), slide.dot(165, 60), slide.dot(168, 60), slide.dot(299, 140)]).toEqual([RED, RED, BLUE, BLUE]);
    // With space left around it, it's smaller than its box.
    const spaced = drawn([picture({ crop: { l: -0.5, t: 0, r: -0.5, b: 0 } })], art);
    expect(asked[1]).toEqual([100, 100]);
    expect([spaced.dot(149, 100), spaced.dot(151, 100), spaced.dot(249, 100), spaced.dot(251, 100)]).toEqual([WHITE, RED, BLUE, WHITE]);
    // All of it cropped off, there's nothing to draw.
    expect(drawn([picture({ crop: { l: 0.5, t: 0, r: 0.5, b: 0 } })], art).dot(200, 100)).toEqual(WHITE);
    expect(asked).toHaveLength(2);
  });

  it('filling a shape is stretched over it, or repeated in its own size', () => {
    const { art, asked } = clipArt();
    const stretched = drawn([filled({})], art);
    expect([stretched.dot(110, 60), stretched.dot(290, 60)]).toEqual([RED, BLUE]);
    const tiled = drawn([filled({ tile: { scaleX: 0.5, scaleY: 0.5, x: 0, y: 0, alignX: 0, alignY: 0 } })], art);
    expect(asked).toEqual([
      [200, 100],
      [50, 25],
    ]);
    // Four of them side by side.
    const across = [110, 130, 160, 180, 210, 230].map((x) => tiled.dot(x, 60));
    expect(across).toEqual([RED, BLUE, RED, BLUE, RED, BLUE]);
    drawn([filled({ tile: true })], art);
    expect(asked[2]).toEqual([100, 50]);
  });

  it('has PowerPoint’s color changes made to it, at each size', () => {
    const { art } = clipArt();
    const recolor = { duotone: ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'] as [string, string] };
    const slide = drawn([picture({ recolor }), picture({ y: 0, h: 20, recolor: { clear: 'rgb(255, 0, 0)' } })], art);
    expect(slide.dot(110, 100)).toEqual([76, 76, 76, 255]);
    expect(slide.dot(290, 100)).toEqual([29, 29, 29, 255]);
    expect([slide.dot(110, 10), slide.dot(290, 10)]).toEqual([WHITE, BLUE]);
    // Black and white is what's left of the brightest and darkest.
    expect(drawn([picture({ recolor: { bright: -1 } })], art).dot(110, 100)).toEqual(BLACK);
  });
});

describe('a slide', () => {
  /** A slide of 400 × 200 with a red box in the middle, on a canvas that's blue. */
  function drawn(deck: { transparent?: boolean }, background: DeckFill | null = null) {
    const canvas = new TestCanvas();
    [canvas.width, canvas.height] = [400, 200];
    canvas.context.fillStyle = 'rgb(0, 0, 255)';
    canvas.context.fillRect(0, 0, 400, 200);
    const box: DeckShape = {
      kind: 'shape',
      x: 100,
      y: 50,
      w: 200,
      h: 100,
      rotation: 0,
      flipH: false,
      flipV: false,
      geometry: { preset: 'rect', adjust: {} },
      fill: { kind: 'solid', color: 'rgb(255, 0, 0)' },
      stroke: null,
    };
    const slide = { background, elements: [box], text: '', notes: '', hidden: false };
    drawDeckSlide(canvas.context as unknown as CanvasRenderingContext2D, { width: 400, height: 200, ...deck }, slide, new Map());
    return [canvas.dot(10, 10), canvas.dot(200, 100)];
  }

  it('is on white paper, unless what’s behind it is to show', () => {
    expect(drawn({})).toEqual([WHITE, RED]);
    expect(drawn({ transparent: true })).toEqual([BLUE, RED]);
    // Its own background hides what's behind it either way.
    const black: DeckFill = { kind: 'solid', color: 'rgb(0, 0, 0)' };
    expect(drawn({}, black)).toEqual([BLACK, RED]);
    expect(drawn({ transparent: true }, black)).toEqual([BLACK, RED]);
  });
});

describe('a presentation’s pictures', () => {
  it('are told by their names, clip art too', () => {
    const files = new Map(['png', 'JFIF', 'wmf', 'emz', 'pict'].map((kind) => [`ppt/media/a.${kind}`, new Uint8Array(1)] as const));
    const typeOf = (kind: string) => fileImage(`ppt/media/a.${kind}`, files)?.type;
    expect(['png', 'JFIF', 'wmf', 'emz'].map(typeOf)).toEqual(['image/png', 'image/jpeg', 'image/x-wmf', 'image/x-emz']);
  });
});
