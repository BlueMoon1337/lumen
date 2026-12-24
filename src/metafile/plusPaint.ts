/** What EMF+ fills shapes and draws lines with, as a canvas has it: colors, gradients, hatching and pictures. */
import { joined, moved, type Box, type Matrix, type Point } from './geometry';
import { between, type Argb, type PlusBrush, type PlusImage, type Stop } from './plusObjects';
import { ACROSS, DOWN, FALLING, hatched, newCanvas, RISING, type Paint, type Surface } from './surface';

type Kind<K extends PlusBrush['is']> = Extract<PlusBrush, { is: K }>;
export type Picture = HTMLCanvasElement | HTMLImageElement | ImageBitmap;

const css = (c: Argb) => `rgba(${(c >> 16) & 255}, ${(c >> 8) & 255}, ${c & 255}, ${(c >>> 24) / 255})`;

/** Hatched brushes made of lines, by number: which ways they go, how far apart, how wide, and how much of each is there. */
const LINES: Record<number, [ways: number, apart: number, wide: number, dash?: number]> = {
  0: [ACROSS, 8, 1],
  1: [DOWN, 8, 1],
  2: [FALLING, 8, 1],
  3: [RISING, 8, 1],
  4: [ACROSS | DOWN, 8, 1],
  5: [FALLING | RISING, 8, 1],
  18: [FALLING, 4, 1],
  19: [RISING, 4, 1],
  20: [FALLING, 4, 2],
  21: [RISING, 4, 2],
  22: [FALLING, 8, 3],
  23: [RISING, 8, 3],
  24: [DOWN, 4, 1],
  25: [ACROSS, 4, 1],
  26: [DOWN, 2, 1],
  27: [ACROSS, 2, 1],
  28: [DOWN, 4, 2],
  29: [ACROSS, 4, 2],
  30: [FALLING, 8, 1, 0.5],
  31: [RISING, 8, 1, 0.5],
  32: [ACROSS, 8, 1, 0.5],
  33: [DOWN, 8, 1, 0.5],
  43: [ACROSS | DOWN, 8, 1, 0.25],
  44: [FALLING | RISING, 8, 1, 0.25],
  48: [ACROSS | DOWN, 4, 1],
  51: [FALLING | RISING, 8, 1],
};
/**
 * How much of the others is in their first color, from number 6 on: dots, confetti, bricks and the
 * like, too fine to tell from a mix of the two colors from where people sit.
 */
const MIXED = [5, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90];
const FIGURES: Record<number, number> = { 34: 20, 35: 40, 36: 25, 37: 25, 38: 25, 39: 35, 40: 45, 41: 45, 42: 15, 45: 35, 46: 70, 47: 55 };
const shareOf = (style: number) => (MIXED[style - 6] ?? FIGURES[style] ?? 50) / 100;

/** What there is at a place between others: `mix` goes from one to the next. */
function valueAt<T>(stops: readonly (readonly [number, T])[], at: number, mix: (a: T, b: T, share: number) => T): T {
  let before = stops[0];
  for (const stop of stops) {
    if (stop[0] >= at) return stop[0] > before[0] ? mix(before[1], stop[1], (at - before[0]) / (stop[0] - before[0])) : stop[1];
    before = stop;
  }
  return before[1];
}
const colorAt = (stops: readonly Stop[], at: number) => valueAt(stops, at, between);

/** A brush as a single color, for what can't be drawn in more. */
export function plainColor(brush: PlusBrush): string {
  if (brush.is === 'solid') return css(brush.color);
  if (brush.is === 'hatch') return css(LINES[brush.style] ? brush.ink : between(brush.paper, brush.ink, shareOf(brush.style)));
  if (brush.is === 'linear') return css(colorAt(brush.stops, 0.5));
  return brush.is === 'burst' ? css(between(brush.edge[0] ?? brush.color, brush.color, 0.5)) : 'black';
}

/**
 * A brush, for filling something inside of `area` on the canvas. `m` takes the drawing's
 * coordinates there. Null if there's nothing to see of it.
 */
export function paintOf(
  brush: PlusBrush,
  m: Matrix,
  area: Box,
  surface: Surface,
  picture: (image: PlusImage) => Picture | null,
): Paint | null {
  const { ctx } = surface;
  if (brush.is === 'solid') return brush.color >>> 24 ? css(brush.color) : null;
  if (!ctx) return 'black';
  if (brush.is === 'hatch') {
    const lines = LINES[brush.style];
    if (!lines) return plainColor(brush);
    const [ways, apart, wide, dash] = lines;
    const scale = Math.max(1, surface.scale);
    return ctx.createPattern(hatched(ways, Math.round(apart * scale), wide * scale, css(brush.ink), css(brush.paper), dash), 'repeat');
  }
  if (brush.is === 'linear') return linear(brush, joined(brush.m, m), area, ctx);
  if (brush.is === 'burst') return burst(brush, joined(brush.m, m), area, surface);
  const image = picture(brush.image);
  return image && placed(ctx.createPattern(flipped(image, brush.wrap), brush.wrap === CLAMP ? 'no-repeat' : 'repeat'), joined(brush.m, m));
}

/** A pattern somewhere else than from the canvas's corner on. */
function placed(pattern: CanvasPattern | null, [a, b, c, d, e, f]: Matrix): CanvasPattern | null {
  pattern?.setTransform({ a, b, c, d, e, f });
  return pattern;
}

/** Past its edge, a brush starts over, each time turned over across, down, or both ways; or stops. */
const CLAMP = 4;
const overAcross = (wrap: number) => wrap === 1 || wrap === 3;
const overDown = (wrap: number) => wrap === 2 || wrap === 3;

/** A picture next to itself turned over, as its brush repeats it. */
function flipped(image: Picture, wrap: number): Picture {
  const [across, down] = [overAcross(wrap), overDown(wrap)];
  if (!across && !down) return image;
  const { width, height } = image;
  const tile = newCanvas(width * (across ? 2 : 1), height * (down ? 2 : 1));
  const on = tile.getContext('2d');
  for (const x of across ? [1, -1] : [1])
    for (const y of down ? [1, -1] : [1]) {
      on?.setTransform(x, 0, 0, y, x < 0 ? 2 * width : 0, y < 0 ? 2 * height : 0);
      on?.drawImage(image, 0, 0);
    }
  return tile;
}

function linear({ box, stops, wrap }: Kind<'linear'>, m: Matrix, area: Box, ctx: CanvasRenderingContext2D): Paint {
  const [x, y] = moved(m, box.x, box.y);
  const [farX, farY] = moved(m, box.x + box.w, box.y);
  // Each color runs straight down the box, which can be slanted here. They change at right angles to that.
  const down = Math.hypot(m[2], m[3]);
  const [nx, ny] = down ? [m[3] / down, -m[2] / down] : [1, 0];
  const length = (farX - x) * nx + (farY - y) * ny;
  if (!Number.isFinite(length) || Math.abs(length) < 1e-6) return css(stops[stops.length - 1]?.[1] ?? 0);
  const places = [area.l, area.r].flatMap((px) => [area.t, area.b].map((py) => ((px - x) * nx + (py - y) * ny) / length));
  // From which time over to which, but for a sliver.
  let [from, to] = [Math.floor(Math.min(...places) + 0.02), Math.ceil(Math.max(...places) - 0.02)];
  if (!(to > from) || to - from > 100 || wrap === CLAMP) [from, to] = [0, 1];
  const at = (n: number): Point => [x + nx * length * n, y + ny * length * n];
  const paint = ctx.createLinearGradient(...at(from), ...at(to));
  for (let i = from; i < to; i++) {
    const over = overAcross(wrap) && i % 2 !== 0;
    for (const [place, color] of over ? stops.map(([p, c]): Stop => [1 - p, c]).reverse() : stops)
      paint.addColorStop(Math.max(0, Math.min(1, (i + place - from) / (to - from))), css(color));
  }
  return paint;
}

/** How many ways out from the middle a burst is measured, and how many steps of color there are on each. */
const WAYS = 4096;
const TURN = (2 * Math.PI) / WAYS;
const LEVELS = 512;
/** The most dots of one worked out; more are drawn from these, bigger. */
const MOST_DOTS = 1_000_000;

/** How far it is from the middle to the edge each way, and the edge's color there. */
function edgeOf({ path: { points, kinds }, edge }: Kind<'burst'>, m: Matrix, [cx, cy]: Point) {
  const far = new Float64Array(WAYS);
  const colors = new Uint32Array(WAYS);
  const at = points.map(([x, y]) => moved(m, x, y));
  const colorOf = (i: number) => edge[Math.min(i, edge.length - 1)] ?? 0;
  const side = (a: Point, b: Point, from: Argb, to: Argb) => {
    const [ax, ay, bx, by] = [a[0] - cx, a[1] - cy, b[0] - cx, b[1] - cy];
    const start = Math.atan2(ay, ax);
    let turn = Math.atan2(by, bx) - start;
    if (turn > Math.PI) turn -= 2 * Math.PI;
    if (turn < -Math.PI) turn += 2 * Math.PI;
    const [low, high] = [Math.min(start, start + turn), Math.max(start, start + turn)];
    for (let i = Math.ceil(low / TURN); i <= high / TURN; i++) {
      const [dx, dy] = [Math.cos(i * TURN), Math.sin(i * TURN)];
      const across = (bx - ax) * dy - (by - ay) * dx;
      const share = across ? Math.max(0, Math.min(1, (ay * dx - ax * dy) / across)) : 0;
      const out = (ax + (bx - ax) * share) * dx + (ay + (by - ay) * share) * dy;
      const way = i & (WAYS - 1);
      if (out <= far[way]) continue;
      far[way] = out;
      colors[way] = from === to ? from : between(from, to, share);
    }
  };
  let first = 0;
  for (let i = 1; i <= at.length; i++) {
    // Each figure goes back to where it started.
    if (i === at.length || !(kinds[i] & 7)) {
      side(at[i - 1], at[first], colorOf(i - 1), colorOf(first));
      first = i;
    } else if ((kinds[i] & 7) === 3 && i + 2 < at.length) {
      const [a, b, c, d] = [at[i - 1], at[i], at[i + 1], at[i + 2]];
      let before: Point = a;
      for (let n = 1; n <= 16; n++) {
        const [t, u] = [n / 16, 1 - n / 16];
        const on = [0, 1].map((k) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k]);
        const here: Point = [on[0], on[1]];
        const [from, to] = [colorOf(i - 1), colorOf(i + 2)];
        side(before, here, between(from, to, t - 1 / 16), between(from, to, t));
        before = here;
      }
      i += 2;
    } else side(at[i - 1], at[i], colorOf(i - 1), colorOf(i));
  }
  // Ways no side is in, by a hair, are as the one before.
  for (let i = 1; i < 2 * WAYS; i++) {
    const way = i & (WAYS - 1);
    if (far[way]) continue;
    far[way] = far[(way + WAYS - 1) & (WAYS - 1)];
    colors[way] = colors[(way + WAYS - 1) & (WAYS - 1)];
  }
  return { far, colors };
}

/** Colors running from an outline in to its middle: worked out dot by dot, as a canvas only has round ones. */
function burst(brush: Kind<'burst'>, m: Matrix, area: Box, surface: Surface): Paint | null {
  const { ctx, width, height } = surface;
  const [l, t] = [Math.max(0, Math.floor(area.l)) - 1, Math.max(0, Math.floor(area.t)) - 1];
  const [w, h] = [Math.min(width, Math.ceil(area.r)) + 1 - l, Math.min(height, Math.ceil(area.b)) + 1 - t];
  if (!ctx || !(w > 2) || !(h > 2)) return null;
  // Going around an outline with this many points could take forever.
  if (brush.path.points.length > 20_000) return plainColor(brush);
  const middle = moved(m, ...brush.center);
  const { far, colors } = edgeOf(brush, m, middle);
  const size = Math.max(1, Math.sqrt((w * h) / MOST_DOTS));
  const tile = newCanvas(w / size, h / size);
  const on = tile.getContext('2d');
  if (!on) return null;
  const dots = on.createImageData(tile.width, tile.height);
  const { data } = dots;
  // The colors on the way in, if the edge's is the same all around or doesn't matter; else how much of them is the middle's.
  const inwards = (i: number) => Math.min(1, i / LEVELS / (1 - brush.focus));
  const share = Array.from({ length: LEVELS + 1 }, (_, i) =>
    brush.stops ? 0 : valueAt(brush.shares, inwards(i), (a, b, part) => a + (b - a) * part),
  );
  const same = brush.stops || brush.edge.length < 2;
  const steps = Uint32Array.from(share, (part, i) =>
    brush.stops ? colorAt(brush.stops, inwards(i)) : between(brush.edge[0] ?? 0, brush.color, part),
  );
  for (let y = 0, p = 0; y < tile.height; y++) {
    const dy = t + (y + 0.5) * size - middle[1];
    for (let x = 0; x < tile.width; x++, p += 4) {
      const dx = l + (x + 0.5) * size - middle[0];
      const out = Math.sqrt(dx * dx + dy * dy);
      const way = Math.round(Math.atan2(dy, dx) / TURN) & (WAYS - 1);
      const edge = far[way];
      if (brush.wrap === CLAMP && out > edge + 2) continue;
      const level = edge ? Math.max(0, Math.round((1 - out / edge) * LEVELS)) : 0;
      const color = same ? steps[level] : between(colors[way], brush.color, share[level]);
      data[p] = (color >> 16) & 255;
      data[p + 1] = (color >> 8) & 255;
      data[p + 2] = color & 255;
      data[p + 3] = color >>> 24;
    }
  }
  on.putImageData(dots, 0, 0);
  return placed(ctx.createPattern(tile, 'no-repeat'), [w / tile.width, 0, 0, h / tile.height, l, t]);
}
