/**
 * The canvas a metafile is drawn on: its clips, and Windows' raster operations, which mix what's
 * drawn with what's below bit by bit. Everything here is in the canvas's own dots.
 */
import { blankPixels, type Pixels, type Rgb } from './bitmap';
import { isUpright, Outline, type Box, type Matrix } from './geometry';
import type { Piece } from './text';

export type Paint = string | CanvasGradient | CanvasPattern;
type Ctx = CanvasRenderingContext2D;

export interface Clip {
  outline: Outline;
  rule: CanvasFillRule;
}

/** How clips go together: what's in both, in either, in just one of them, or in the first but not the second. */
export const [AND, OR, XOR, DIFF, REPLACE] = [1, 2, 3, 4, 5];

export interface Line {
  width: number;
  cap: CanvasLineCap;
  join: CanvasLineJoin;
  miter: number;
  dash: number[];
  /** How far into its dashes it starts. */
  offset?: number;
}

/**
 * What comes of drawing a bit P on a bit D, as four bits: for P and D both 0, for D 1, for P 1, and
 * for both 1. Drawing just P, nothing else, is COPY.
 */
export const COPY = 0b1100;
export const LEAVE = 0b1010;

export const css = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;

export function newCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/** Dots as a canvas, to draw from. */
export function canvasOf({ width, height, data }: Pixels): HTMLCanvasElement {
  const canvas = newCanvas(width, height);
  canvas.getContext('2d')?.putImageData(new ImageData(data, width, height), 0, 0);
  return canvas;
}

/** The four bits of `table` for whole numbers: each of their bits is mixed on its own. */
const mixed = (table: number, p: number, d: number) =>
  (table & 1 ? ~p & ~d : 0) | (table & 2 ? ~p & d : 0) | (table & 4 ? p & ~d : 0) | (table & 8 ? p & d : 0);

const ALL = 0xffffff;
const packed = ([r, g, b]: Rgb) => r | (g << 8) | (b << 16);

/** Boxes on whole dots, so ones side by side touch: at least one dot, unless it's nothing at all. */
export function onDots({ l, t, r, b }: Box): Box {
  const [l1, t1] = [Math.round(l), Math.round(t)];
  return { l: l1, t: t1, r: r === l ? l1 : Math.max(l1 + 1, Math.round(r)), b: b === t ? t1 : Math.max(t1 + 1, Math.round(b)) };
}

/** Which ways the lines of a hatched brush go: they can be added together. */
export const [ACROSS, DOWN, FALLING, RISING] = [1, 2, 4, 8];

/**
 * A tile of lines, to repeat: `size` dots big, with a line every `size`, `thick` dots wide. `dash`
 * is how much of each line is there.
 */
export function hatched(ways: number, size: number, thick: number, ink: string, paper: string, dash = 1): HTMLCanvasElement {
  const tile = newCanvas(size, size);
  const on = tile.getContext('2d');
  if (!on) return tile;
  if (paper) {
    on.fillStyle = paper;
    on.fillRect(0, 0, size, size);
  }
  on.strokeStyle = ink;
  on.lineWidth = thick;
  // As long as the line is from one tile to the next.
  const long = ways & (FALLING | RISING) ? size * Math.SQRT2 : size;
  if (dash < 1) on.setLineDash([long * dash, long * (1 - dash)]);
  const middle = Math.floor(size / 2) + (Math.round(thick) % 2) / 2;
  on.beginPath();
  if (ways & ACROSS) {
    on.moveTo(0, middle);
    on.lineTo(size, middle);
  }
  if (ways & DOWN) {
    on.moveTo(middle, 0);
    on.lineTo(middle, size);
  }
  // Slanted ones go on past the corners, where the next tile's begin.
  for (const from of [-size, 0, size]) {
    if (ways & FALLING) {
      on.moveTo(from - size, -size);
      on.lineTo(from + 2 * size, 2 * size);
    }
    if (ways & RISING) {
      on.moveTo(from - size, 2 * size);
      on.lineTo(from + 2 * size, -size);
    }
  }
  on.stroke();
  return tile;
}

/** Several clips as one: exactly if they're boxes, else the smallest. Null for none at all. */
function single(clips: readonly Clip[]): Clip | null {
  if (clips.length < 2) return clips[0] ?? null;
  const boxes = clips.map(({ outline }) => outline.upright());
  if (boxes.every((b) => b !== null)) {
    const [l, t] = [Math.max(...boxes.map((b) => b.l)), Math.max(...boxes.map((b) => b.t))];
    const [r, b] = [Math.min(...boxes.map((b) => b.r)), Math.min(...boxes.map((b) => b.b))];
    return { outline: r > l && b > t ? new Outline().box(l, t, r, b) : new Outline(), rule: 'nonzero' };
  }
  const size = ({ outline }: Clip) => {
    const box = outline.bounds();
    return box ? (box.r - box.l) * (box.b - box.t) : 0;
  };
  return clips.reduce((a, b) => (size(b) < size(a) ? b : a));
}

/** Two lists of clips put together: `how` is one of the ways above. */
export function combined(a: readonly Clip[], b: readonly Clip[], how: number, everything: Outline): readonly Clip[] {
  if (how === REPLACE) return b;
  if (how === AND) return [...a, ...b];
  const [first, second] = [single(a), single(b)];
  const nothing: Clip = { outline: new Outline(), rule: 'nonzero' };
  const without = (c: Clip | null): Clip => (c ? { outline: everything.with(c.outline), rule: 'evenodd' } : nothing);
  if (how === DIFF) return [...a, without(second)];
  if (!first || !second) return how === OR ? [] : [without(first ?? second)];
  return [{ outline: new Outline().with(first.outline).with(second.outline), rule: how === OR ? 'nonzero' : 'evenodd' }];
}

/**
 * A picture being drawn with raster operations: what it makes of dots below it that are black
 * (`black`), and white (`white`). Several drawn on the same place, as a mask and then its picture,
 * come together in it. Where both are the same, that's just the color; where black stays black and
 * white white, nothing's drawn there. Only for the rest does what's below matter.
 */
export interface Blend {
  width: number;
  height: number;
  black: Int32Array;
  white: Int32Array;
  /** How many pictures are in it. */
  layers: number;
}

/** `eight` (a raster operation's bits for pattern, source and what's below) of these dots, on `below` if there's something already. */
export function blended(eight: number, source: Pixels, pattern: Rgb, below?: Blend): Blend {
  const { width, height, data } = source;
  const n = width * height;
  const out: Blend = { width, height, black: new Int32Array(n), white: new Int32Array(n), layers: (below?.layers ?? 0) + 1 };
  const p = packed(pattern);
  // With the pattern known, it's two tables of source and below: one for the pattern's 0 bits, one for its 1 bits.
  const [off, on] = [eight & 15, (eight >> 4) & 15];
  for (let i = 0, at = 0; i < n; i++, at += 4) {
    const s = data[at] | (data[at + 1] << 8) | (data[at + 2] << 16);
    const [d0, d1] = below ? [below.black[i], below.white[i]] : [0, ALL];
    // A dot the file didn't have draws nothing.
    if (!data[at + 3]) {
      out.black[i] = d0;
      out.white[i] = d1;
      continue;
    }
    out.black[i] = ((mixed(off, s, d0) & ~p) | (mixed(on, s, d0) & p)) & ALL;
    out.white[i] = ((mixed(off, s, d1) & ~p) | (mixed(on, s, d1) & p)) & ALL;
  }
  return out;
}

/** Its colors and where it's see-through, if what's below doesn't matter to it. */
function plainly({ width, height, black, white, layers }: Blend): Pixels | null {
  const out = blankPixels(width, height);
  if (!out) return null;
  for (let i = 0, at = 0; i < black.length; i++, at += 4) {
    const color = black[i];
    if (color === white[i]) {
      out.data[at] = color & 255;
      out.data[at + 1] = (color >> 8) & 255;
      out.data[at + 2] = color >> 16;
      out.data[at + 3] = 255;
    } else if (color === ALL && !white[i] && layers > 1) {
      // Around an icon, where its mask says to leave what's there, some have white, not black. That
      // would turn what's below into its opposite, which nobody means.
    } else if (color || white[i] !== ALL) return null;
  }
  return out;
}

export class Surface {
  /** What to draw inside of: a change is a new list. */
  clips: readonly Clip[] = [];
  /** Something was to be mixed with what's below, on a canvas that has nothing below. */
  wantsBelow = false;
  /** While measuring: where everything drawn so far is. */
  seen: Box | null = null;
  private clipped: readonly Clip[] = [];

  /**
   * `scale` is how many of the canvas's dots one at the picture's natural size takes (96 to an
   * inch). `opaque`: it was filled first, so there's something below to mix with. Without a canvas
   * it only measures.
   */
  constructor(
    readonly ctx: Ctx | null,
    readonly width: number,
    readonly height: number,
    readonly scale: number,
    readonly opaque: boolean,
  ) {
    ctx?.save();
  }

  /** Whether this drawing is no good any more, and has to be done again on something. */
  get useless() {
    return this.wantsBelow && !this.opaque;
  }

  /** The canvas, clipped to what's to be drawn in; null while only measuring, which notes `box`. */
  private on(box: Box | null, clips = this.clips): Ctx | null {
    const { ctx } = this;
    if (!ctx) {
      if (box && [box.l, box.t, box.r, box.b].every(Number.isFinite))
        this.seen = this.seen
          ? {
              l: Math.min(this.seen.l, box.l),
              t: Math.min(this.seen.t, box.t),
              r: Math.max(this.seen.r, box.r),
              b: Math.max(this.seen.b, box.b),
            }
          : box;
      return null;
    }
    if (clips !== this.clipped) {
      ctx.restore();
      ctx.save();
      for (const { outline, rule } of clips) {
        ctx.beginPath();
        // Clips on whole dots leave no faint edge between things drawn side by side.
        const box = outline.upright();
        if (box) {
          const { l, t, r, b } = onDots(box);
          ctx.rect(l, t, r - l, b - t);
        } else outline.trace(ctx);
        ctx.clip(rule);
      }
      this.clipped = clips;
    }
    return ctx;
  }

  /** The part of a box that's on the canvas, on whole dots; null if none is. */
  private within(box: Box): { x: number; y: number; w: number; h: number } | null {
    const x = Math.max(0, Math.floor(box.l));
    const y = Math.max(0, Math.floor(box.t));
    const w = Math.min(this.width, Math.ceil(box.r)) - x;
    const h = Math.min(this.height, Math.ceil(box.b)) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }

  /**
   * Draws `draw` as `table` says to mix it. `color` is what it draws in, if it's only one: black and
   * white need nothing of what's below more often than not.
   */
  private mixing(table: number, color: Rgb | null, box: Box | null, draw: (ctx: Ctx, color?: string) => void) {
    if (table === LEAVE) return;
    if (table === COPY) {
      const ctx = this.on(box);
      if (ctx) draw(ctx);
      return;
    }
    if (color || table === 0 || table === 15) {
      const p = color ? packed(color) : 0;
      const [d0, d1] = [mixed(table, p, 0) & ALL, mixed(table, p, ALL) & ALL];
      if (d0 === 0 && d1 === ALL) return;
      if (d0 === d1) {
        const ctx = this.on(box);
        if (ctx) draw(ctx, css([d0 & 255, (d0 >> 8) & 255, d0 >> 16]));
        return;
      }
    }
    const ctx = this.on(box);
    const part = ctx && box && this.within(box);
    if (!part) return;
    this.wantsBelow = true;
    if (!this.opaque) return;
    const { x, y, w, h } = part;
    const layer = newCanvas(w, h).getContext('2d', { willReadFrequently: true });
    if (!layer) return;
    layer.translate(-x, -y);
    draw(layer);
    const drawn = layer.getImageData(0, 0, w, h);
    const below = ctx.getImageData(x, y, w, h).data;
    const { data } = drawn;
    for (let at = 0; at < data.length; at += 4) {
      const cover = data[at + 3] / 255;
      if (!cover) continue;
      for (let c = at; c < at + 3; c++) data[c] = below[c] + ((mixed(table, data[c], below[c]) & 255) - below[c]) * cover;
      data[at + 3] = 255;
    }
    this.putBack(ctx, drawn, x, y);
  }

  /** Dots worked out by hand go on the canvas inside its clips, which putting them there directly wouldn't heed. */
  private putBack(ctx: Ctx, dots: ImageData, x: number, y: number) {
    const canvas = newCanvas(dots.width, dots.height);
    canvas.getContext('2d')?.putImageData(dots, 0, 0);
    ctx.drawImage(canvas, x, y);
  }

  /** Fills a shape. `color`: see mixing. */
  fill(shape: Outline, rule: CanvasFillRule, paint: Paint, table = COPY, color: Rgb | null = null) {
    const upright = shape.upright();
    const box = upright ? onDots(upright) : shape.bounds();
    if (!box) return;
    this.mixing(table, color, this.ctx || !upright ? box : upright, (ctx, only) => {
      ctx.fillStyle = only ?? paint;
      if (upright) return ctx.fillRect(box.l, box.t, box.r - box.l, box.b - box.t);
      ctx.beginPath();
      shape.trace(ctx);
      ctx.fill(rule);
    });
  }

  /** Draws along an outline. */
  stroke(shape: Outline, paint: Paint, line: Line, table = COPY, color: Rgb | null = null) {
    const box = shape.bounds();
    if (!box) return;
    const reach = (line.width / 2) * (line.join === 'miter' ? Math.max(1, Math.min(line.miter, 4)) : 1.5);
    const around = { l: box.l - reach, t: box.t - reach, r: box.r + reach, b: box.b + reach };
    // Dashes too many to see are a line, and could take forever.
    const step = line.dash.reduce((a, b) => a + b, 0);
    const far = box.r - box.l + (box.b - box.t);
    const dash = step > 0.5 && far / step < 20_000 ? line.dash : [];
    this.mixing(table, color, this.ctx ? around : box, (ctx, only) => {
      ctx.strokeStyle = only ?? paint;
      ctx.lineWidth = line.width;
      ctx.lineCap = line.cap;
      ctx.lineJoin = line.join;
      ctx.miterLimit = line.miter;
      ctx.setLineDash(dash);
      ctx.lineDashOffset = line.offset ?? 0;
      ctx.beginPath();
      shape.trace(ctx);
      ctx.stroke();
    });
  }

  /**
   * Draws a line of text, or with `line` its outlines, that wide. `m` takes the start of the line
   * to where it is and turns it; `font` is for a canvas, and `size` how big it is.
   */
  letters(m: Matrix, font: string, size: number, pieces: Piece[], color: string, line = 0) {
    // Where it is only matters for measuring, and there its start will do.
    this.with({ l: m[4], t: m[5], r: m[4], b: m[5] }, (ctx) => {
      ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.font = font;
      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';
      ctx.fillStyle = ctx.strokeStyle = color;
      ctx.lineWidth = line;
      for (const { text, x, wide, up, big = 1 } of pieces) {
        ctx.save();
        // A bigger symbol grows from its middle, a third of a letter up.
        ctx.translate(x, big === 1 ? -up : (big - 1) * 0.36 * size - up);
        ctx.scale(wide * big, big);
        if (line) ctx.strokeText(text, 0, 0);
        else ctx.fillText(text, 0, 0);
        ctx.restore();
      }
    });
  }

  /** An outline around the whole canvas, and some more. */
  everything(): Outline {
    const { width, height } = this;
    return new Outline().box(-width - 1, -height - 1, 2 * width + 1, 2 * height + 1);
  }

  /** The box on the canvas that `m` makes of the square from 0,0 to 1,1. */
  private boxOf(m: Matrix): Box {
    const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
    const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
    return { l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) };
  }

  /**
   * Draws part of a picture where `m` takes the square from 0,0 to 1,1. Upright, it goes on whole
   * dots: pictures cut into strips (as many files have them) come together without a line between.
   */
  image(source: CanvasImageSource, from: { x: number; y: number; w: number; h: number }, m: Matrix, alpha = 1, clips = this.clips) {
    const box = this.boxOf(m);
    const ctx = this.on(box, clips);
    if (!ctx || from.w <= 0 || from.h <= 0) return;
    ctx.globalAlpha = alpha;
    this.place(ctx, source, from, m, box);
    ctx.globalAlpha = 1;
  }

  private place(ctx: Ctx, source: CanvasImageSource, from: { x: number; y: number; w: number; h: number }, m: Matrix, box: Box) {
    ctx.save();
    let to = m;
    if (isUpright(m)) {
      const { l, t, r, b } = onDots(box);
      // The same corner of the picture, on whole dots.
      const across = (n: number) => (n > (box.l + box.r) / 2 ? r : l);
      const down = (n: number) => (n > (box.t + box.b) / 2 ? b : t);
      const [x0, y0] = [across(m[4]), down(m[5])];
      const [xa, ya] = [across(m[4] + m[0]), down(m[5] + m[1])];
      const [xb, yb] = [across(m[4] + m[2]), down(m[5] + m[3])];
      to = [xa - x0, ya - y0, xb - x0, yb - y0, x0, y0];
    }
    ctx.transform(to[0], to[1], to[2], to[3], to[4], to[5]);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, from.x, from.y, from.w, from.h, 0, 0, 1, 1);
    ctx.restore();
  }

  /** Draws what raster operations made of a picture (or a mask and its picture), where `m` takes the square from 0,0 to 1,1. */
  blend(what: Blend, m: Matrix, clips = this.clips) {
    const { width: w, height: h } = what;
    const plain = plainly(what);
    if (plain) return this.image(canvasOf(plain), { x: 0, y: 0, w, h }, m, 1, clips);
    const box = this.boxOf(m);
    const ctx = this.on(box, clips);
    const part = ctx && this.within(onDots(box));
    if (!part) return;
    this.wantsBelow = true;
    if (!this.opaque) return;
    // Both ways it comes out, each at the size it's drawn, dot by dot.
    const [on0, on1] = [what.black, what.white].map((from) => {
      const dots = blankPixels(w, h)!;
      const all = new Int32Array(dots.data.buffer);
      for (let i = 0; i < from.length; i++) all[i] = from[i] | (255 << 24);
      const layer = newCanvas(part.w, part.h).getContext('2d', { willReadFrequently: true });
      if (!layer) return new Uint8ClampedArray(part.w * part.h * 4);
      layer.translate(-part.x, -part.y);
      layer.imageSmoothingEnabled = false;
      this.place(layer, canvasOf(dots), { x: 0, y: 0, w, h }, m, box);
      return layer.getImageData(0, 0, part.w, part.h).data;
    });
    const out = ctx.getImageData(part.x, part.y, part.w, part.h);
    const { data } = out;
    for (let at = 0; at < data.length; at += 4) {
      data[at + 3] = on0[at + 3];
      for (let c = at; c < at + 3; c++) data[c] = (data[c] & on1[c]) | (~data[c] & on0[c]);
    }
    this.putBack(ctx, out, part.x, part.y);
  }

  /** Runs `draw` on the canvas, clipped, with `box` where it draws. */
  with(box: Box, draw: (ctx: Ctx) => void) {
    const ctx = this.on(box);
    if (!ctx) return;
    ctx.save();
    draw(ctx);
    ctx.restore();
  }

  /** Lets go of the clips, at the end. */
  finish() {
    this.ctx?.restore();
  }
}
