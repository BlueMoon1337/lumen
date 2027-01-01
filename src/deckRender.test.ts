import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckBullet, DeckElement, DeckFill, DeckPicture, DeckRun, DeckShape } from './deck';
import { deckImagePaths, drawDeckSlide, fitWords, renderDeckSlide } from './deckRender';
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

/** A box in the middle of a slide of 400 × 200. */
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
const slideOf = (elements: DeckElement[], background: DeckFill | null = null) => ({
  background,
  elements,
  text: '',
  notes: '',
  hidden: false,
});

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
    const context = canvas.context as unknown as CanvasRenderingContext2D;
    drawDeckSlide(context, { width: 400, height: 200 }, slideOf(elements), new Map([['art', art]]));
    return canvas;
  }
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

describe('a shape on a slide', () => {
  /** A white slide of 400 × 200 with the shape on it. */
  function drawn(e: Partial<DeckShape>) {
    const canvas = new TestCanvas();
    [canvas.width, canvas.height] = [400, 200];
    const shape: DeckShape = { ...box, kind: 'shape', fill: null, ...e };
    drawDeckSlide(canvas.context as unknown as CanvasRenderingContext2D, { width: 400, height: 200 }, slideOf([shape]), new Map());
    return canvas;
  }

  const color = (color: string): DeckFill => ({ kind: 'solid', color });

  it('glows nearly as solid as the light beside it, and no further than it’s to', () => {
    /** How red the white paper is at some dots left of the box, which starts at 100: from 0 to 100. */
    const glow = (light: string) => {
      const canvas = drawn({ fill: color('#000'), glow: { color: light, radius: 40 } });
      return [97, 80, 55].map((x) => Math.round((255 - canvas.dot(x, 100)[1]) / 2.55));
    };
    const [beside, halfway, past] = glow('rgba(255, 0, 0, 1)');
    expect(beside).toBeGreaterThan(90);
    expect(halfway).toBeGreaterThan(35);
    expect(halfway).toBeLessThan(65);
    expect(past).toBeLessThan(5);
    // Light that can be seen through is that much weaker everywhere.
    expect(glow('rgba(255, 0, 0, 0.5)')).toEqual([beside, halfway, past].map((red) => expect.closeTo(red / 2, -0.5)));
  });

  it('casts a shadow as large and as strong as PowerPoint’s', () => {
    const shadow = { color: 'rgba(0, 0, 0, 0.4)', blur: 0, dx: 0, dy: 0 };
    /** How dark the white paper is at some dots, from 0 to 100. The box is from 100 to 300, and 50 to 150. */
    const dark = (e: Partial<DeckShape>, ...dots: [number, number][]) => {
      const canvas = drawn(e);
      return dots.map(([x, y]) => Math.round((255 - canvas.dot(x, y)[0]) / 2.55));
    };
    const white = color('rgba(255, 255, 255, 1)');
    const below = { ...shadow, dy: 20 };
    expect(dark({ fill: white, shadow: below }, [200, 160], [200, 180], [200, 100])).toEqual([40, 0, 0]);
    // Half the fill is half the shadow, which can be seen through it. Lines cast a whole one.
    expect(dark({ fill: color('rgba(255, 255, 255, 0.5)'), shadow: below }, [200, 160], [200, 100])).toEqual([20, 10]);
    expect(dark({ stroke: { color: '#fff', width: 10 }, shadow: below }, [200, 170], [200, 100])).toEqual([40, 0]);
    // A tenth larger, from the middle of its top on.
    const size = { x: 1.1, y: 1.1, at: { x: 0.5, y: 0 } };
    const sides: [number, number][] = [
      [88, 100],
      [92, 100],
      [307, 100],
      [312, 100],
      [200, 48],
      [200, 157],
      [200, 163],
    ];
    expect(dark({ fill: white, shadow: { ...shadow, size } }, ...sides)).toEqual([0, 40, 40, 0, 0, 40, 0]);
  });

  it('has a shadow on it, cast by what’s around it', () => {
    const innerShadow = { color: 'rgba(0, 0, 0, 1)', blur: 0, dx: 20, dy: 0 };
    const red = drawn({ fill: color('rgba(255, 0, 0, 1)'), innerShadow });
    expect([99, 110, 130, 290].map((x) => red.dot(x, 100))).toEqual([WHITE, BLACK, RED, RED]);
    // So is one as large as the slide.
    const all = drawn({ x: 0, y: 0, w: 400, h: 200, fill: color('rgba(255, 0, 0, 1)'), innerShadow });
    expect([10, 30].map((x) => all.dot(x, 100))).toEqual([BLACK, RED]);
    // One that can be seen through is darker all over, as in PowerPoint: here half as light, on the white.
    const half = drawn({ fill: color('rgba(255, 0, 0, 0.5)'), innerShadow });
    expect(half.dot(200, 100).map((c) => Math.round(c / 10))).toEqual([19, 13, 13, 26]);
  });

  it('takes no more room for its effects than they need', () => {
    const sheets: number[][] = [];
    class Watched extends TestCanvas {
      getContext() {
        sheets.push([this.width, this.height]);
        return super.getContext();
      }
    }
    vi.stubGlobal('document', { createElement: () => new Watched() });
    const sheetsOf = (e: Partial<DeckShape>) => {
      sheets.length = 0;
      drawn({ fill: color('#000'), ...e });
      return [...sheets];
    };
    // The box is 200 × 100, in the middle of 400 × 200. Its light goes 10 each way, and fades a little further on.
    const glow = { color: 'rgba(255, 0, 0, 1)', radius: 10 };
    expect(sheetsOf({ glow })).toEqual([[232, 132]]);
    expect(sheetsOf({ glow, rotation: 90 })).toEqual([[132, 200]]);
    // Half of it off the slide, and all of it.
    expect(sheetsOf({ glow, x: 300 })).toEqual([[116, 132]]);
    expect(sheetsOf({ glow, x: 500, innerShadow: { color: '#000', blur: 4, dx: 0, dy: 0 } })).toEqual([]);
  });

  it('lets the slide’s background through at the same place, also with a shadow on it', () => {
    const background: DeckFill = {
      kind: 'gradient',
      angle: 0,
      radial: false,
      stops: [
        { pos: 0, color: 'rgba(255, 0, 0, 1)' },
        { pos: 1, color: 'rgba(0, 0, 255, 1)' },
      ],
    };
    const innerShadow = { color: 'rgba(0, 0, 0, 1)', blur: 0, dx: 20, dy: 0 };
    const dots = (elements: DeckElement[]) => {
      const canvas = new TestCanvas();
      [canvas.width, canvas.height] = [400, 200];
      const context = canvas.context as unknown as CanvasRenderingContext2D;
      drawDeckSlide(context, { width: 400, height: 200 }, slideOf(elements, background), new Map());
      return [110, 130, 200, 290].map((x) => canvas.dot(x, 100));
    };
    const alone = dots([]);
    const shape: DeckShape = { ...box, kind: 'shape', fill: { kind: 'background' }, innerShadow };
    const between = dots([{ ...box, kind: 'shape', fill: color('#fff') }, shape]);
    expect(between).toEqual([BLACK, ...alone.slice(1)]);
  });

  it('has another fill mixed with its own', () => {
    const mixed = (own: string, other: string) =>
      drawn({ fill: color(own), overlay: { fill: color(other), blend: 'multiply' } }).dot(200, 100);
    expect(mixed('rgba(255, 255, 0, 1)', 'rgba(255, 0, 255, 1)')).toEqual(RED);
    // Its own can be seen through: then the other is there by itself.
    expect(mixed('rgba(255, 255, 255, 0.5)', 'rgba(0, 0, 255, 1)')).toEqual(BLUE);
    // A picture in it is one of those the slide needs.
    const picture = (image: string): DeckFill => ({ kind: 'image', image });
    const shape: DeckShape = { ...box, kind: 'shape', fill: picture('own'), overlay: { fill: picture('other'), blend: 'screen' } };
    expect([...deckImagePaths([slideOf([shape])])]).toEqual(['own', 'other']);
  });

  it('has a gradient from corner to corner, its middle going along with the shape if it’s to', () => {
    const fill = (scaled?: boolean): DeckFill => ({
      kind: 'gradient',
      angle: 45,
      radial: false,
      ...(scaled ? { scaled } : {}),
      stops: [
        { pos: 0, color: 'rgba(255, 0, 0, 1)' },
        { pos: 1, color: 'rgba(0, 0, 255, 1)' },
      ],
    });
    const corners = (fill: DeckFill) => {
      const canvas = drawn({ fill });
      return [canvas.dot(100, 50), canvas.dot(299, 50), canvas.dot(100, 149), canvas.dot(299, 149)].map(([r]) => Math.round(r / 10));
    };
    // At 45° the middle is a third across from the lower left corner, or it's between that and the upper right.
    expect(corners(fill())).toEqual([25, 9, 17, 0]);
    expect(corners(fill(true))).toEqual([25, 13, 13, 0]);
  });
});

describe('a slide', () => {
  /** A slide of 400 × 200 with a red box in the middle, on a canvas that's blue. */
  function drawn(deck: { transparent?: boolean }, background: DeckFill | null = null) {
    const canvas = new TestCanvas();
    [canvas.width, canvas.height] = [400, 200];
    canvas.context.fillStyle = 'rgb(0, 0, 255)';
    canvas.context.fillRect(0, 0, 400, 200);
    const slide = slideOf([{ kind: 'shape', ...box, fill: { kind: 'solid', color: 'rgb(255, 0, 0)' } }], background);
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

describe('the words on a slide', () => {
  const run = (text: string, more: Partial<DeckRun> = {}): DeckRun => ({
    text,
    font: 'Cinzel, serif',
    size: 40,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: '#fff',
    caps: false,
    baseline: 0,
    ...more,
  });
  const words = (runs: DeckRun[], bullet?: DeckBullet): DeckShape => ({
    kind: 'shape',
    ...box,
    fill: null,
    text: {
      paragraphs: [
        { align: 'left', marginLeft: 0, indent: 0, lineSpacing: { factor: 1 }, spaceBefore: 0, spaceAfter: 0, bullet, runs, emptySize: 40 },
      ],
      insets: { l: 0, t: 0, r: 0, b: 0 },
      anchor: 'top',
      wrap: true,
      fontScale: 1,
      lineReduction: 0,
    },
  });
  /** A canvas in a browser with some web fonts, which take a moment to load once they're asked for. */
  function browser(loaded: (family: string) => void) {
    const canvas = Object.assign(new TestCanvas(), { toBlob: (done: BlobCallback) => done(new Blob(['picture'])) });
    const face = (family: string) => ({
      family,
      load: async () => {
        await new Promise((done) => setTimeout(done, 5));
        loaded(family);
      },
    });
    vi.stubGlobal('document', { createElement: () => canvas, fonts: new Set(['Cinzel', 'Harvest', 'Symbols', 'Unused'].map(face)) });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    return canvas.context;
  }

  it('are drawn once all their fonts have loaded', async () => {
    /** Each font, and how much had been drawn when it came. */
    const loaded: [string, number][] = [];
    const context = browser((family) => loaded.push([family, context.texts.length]));
    const slide = slideOf([
      words([run('Alone')], { text: '•', font: 'Symbols', scale: 1 }),
      { kind: 'group', ...box, children: [words([run('Together', { font: '"Harvest", serif' })])] },
    ]);
    await renderDeckSlide({ width: 400, height: 200 }, slide, new Map(), 400, 200);
    expect(loaded).toEqual([
      ['Cinzel', 0],
      ['Harvest', 0],
      ['Symbols', 0],
    ]);
    expect(context.texts.map((t) => t.text)).toEqual(['•', 'Alone', 'Together']);
  });

  it('come right after a bullet wider than its indent, and at their margin after another', () => {
    /** Where the words start, from the bullet on. */
    const from = (bullet: string, marginLeft: number) => {
      const shape = words([run('Alone')], { text: bullet, scale: 1 });
      Object.assign(shape.text!.paragraphs[0], { marginLeft, indent: -marginLeft });
      const { context } = new TestCanvas();
      drawDeckSlide(context as unknown as CanvasRenderingContext2D, { width: 400, height: 200 }, slideOf([shape]), new Map());
      expect(context.texts.map((t) => t.text)).toEqual([bullet, 'Alone']);
      return context.texts[1].x - context.texts[0].x;
    };
    const { context } = new TestCanvas();
    context.font = '40px Cinzel, serif';
    const { width } = context.measureText('10.');
    expect([from('10.', 0), from('10.', width - 10), from('10.', width + 30)]).toEqual([width, width, width + 30]);
  });

  it('have their shadow where it’s to be, also one that’s to be larger', () => {
    const shadow = { color: '#000', blur: 0, dx: 3, dy: 0, size: { x: 2, y: 2, at: { x: 0.5, y: 0.5 } } };
    const { context } = new TestCanvas();
    const shape = { ...words([run('Luz')]), shadow };
    drawDeckSlide(context as unknown as CanvasRenderingContext2D, { width: 400, height: 200 }, slideOf([shape]), new Map());
    // The one that's only there for its shadow is out of sight.
    const [cast, shown] = context.texts;
    expect(cast).toEqual({ ...shown, x: shown.x - 1e4 });
  });

  it('that glow alike do it together', () => {
    const canvases: TestCanvas[] = [];
    vi.stubGlobal('document', {
      createElement: () => {
        canvases.push(new TestCanvas());
        return canvases.at(-1);
      },
    });
    const glow = (color: string) => ({ glow: { color, radius: 10 } });
    const shape = words([run('Luz', glow('#ff0')), run('y'), run('Paz', glow('#ff0')), run('Amor', glow('#f0f'))]);
    drawDeckSlide(
      new TestCanvas().context as unknown as CanvasRenderingContext2D,
      { width: 400, height: 200 },
      slideOf([shape]),
      new Map(),
    );
    expect(canvases.map((c) => c.context.texts.map((t) => t.text))).toEqual([['Luz', 'Paz'], ['Amor']]);
  });

  it('make a table’s rows as tall as they are in their font, once it has loaded', async () => {
    let narrow = true;
    const context = browser(() => (narrow = false));
    const measured = context.measureText.bind(context);
    // The font used until then has letters half as wide.
    context.measureText = (text) => ({ ...measured(text), width: measured(text).width / (narrow ? 2 : 1) });
    const table: DeckElement = { kind: 'group', ...box, table: true, children: [words([run('Songs of the Morning Light')])] };
    const [fitted] = await fitWords([table]);
    // Four lines of 48; in the other font, two.
    expect(fitted.h).toBe(4 * 48);
  });
});
