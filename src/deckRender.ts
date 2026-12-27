/**
 * Draws slides from Lumen's deck model (src/deck.ts) onto a canvas: backgrounds, shapes (their
 * outlines are in src/deckShapes.ts), pictures with their crops and color changes, lines with
 * their arrowheads, shadows, and text set in its boxes, as PowerPoint lays it out (wrapping,
 * alignment, bullets and numbers, tabs, columns, spacing, anchoring, autofit). Imported PowerPoint
 * slides show as these pictures.
 */
import type {
  Deck,
  DeckArrow,
  DeckElement,
  DeckFill,
  DeckParagraph,
  DeckPath,
  DeckRecolor,
  DeckRun,
  DeckShadow,
  DeckSlide,
  DeckStroke,
  DeckText,
} from './deck';
import { type Box, growRows } from './deckEdit';
import { hasText } from './deckNumbers';
import { parsePptx } from './import/pptx';
import { geometryIn, isBox, textFrame } from './deckShapes';
import { loadFamilies } from './fonts';
import { isRtl, isSpace, leftToRight, linePieces, startsWord, wordEnd } from './lineBreaks';
import { canvasBlob, type Picture } from './pictures';

type Ctx = CanvasRenderingContext2D;
export type Images = Map<string, Picture | null>;
type Size = Pick<Deck, 'width' | 'height'> & { transparent?: boolean };

/** What a slide's elements are drawn with. */
interface Scene extends Size {
  images: Images;
  background: DeckFill | null;
  /** Where the slide itself is on the canvas. */
  base: DOMMatrix;
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jfif: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  // A Mac's web view shows these.
  tif: 'image/tiff',
  tiff: 'image/tiff',
  // Lumen draws these itself (src/metafile).
  wmf: 'image/x-wmf',
  emf: 'image/x-emf',
  wmz: 'image/x-wmz',
  emz: 'image/x-emz',
};

/** The paths of the pictures slides use (pictures, picture fills, picture backgrounds). */
export function deckImagePaths(slides: DeckSlide[]): Set<string> {
  const paths = new Set<string>();
  const walk = (els: DeckElement[]) =>
    els.forEach((e) => {
      if (e.kind === 'group') return walk(e.children);
      if (e.kind === 'picture') paths.add(e.image);
      if (e.fill?.kind === 'image') paths.add(e.fill.image);
    });
  for (const s of slides) {
    if (s.background?.kind === 'image') paths.add(s.background.image);
    walk(s.elements);
  }
  return paths;
}

/** A picture in the file, by its path, as a typed Blob; null for a kind that can't be drawn. */
export function fileImage(path: string, files: Map<string, Uint8Array>): Blob | null {
  const bytes = files.get(path);
  const type = MIME[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
  return bytes && type ? new Blob([bytes as BlobPart], { type }) : null;
}

// ---- Outlines ---------------------------------------------------------------------------------

const TURN = Math.PI * 2;

/** An end of a line, and the way it points. */
interface End {
  x: number;
  y: number;
  angle: number;
}

interface Outline {
  path: Path2D;
  fill: boolean;
  stroke: boolean;
  shade?: number;
  /** Where an open line starts and ends, for its arrowheads. */
  ends?: [End, End];
}

function outlineOf(dp: DeckPath, w: number, h: number): Outline {
  const sx = dp.w ? w / dp.w : 1;
  const sy = dp.h ? h / dp.h : 1;
  const path = new Path2D();
  let at = [0, 0];
  let from = at;
  let first: End | undefined;
  let last: End | undefined;
  /** Moves on to the last of these points, a curve's own on the way giving its direction. */
  const along = (...points: number[][]) => {
    const all = [at, ...points];
    const end = all[all.length - 1];
    const apart = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.01;
    const next = all.find((p) => apart(p, at));
    const before = [...all].reverse().find((p) => apart(p, end));
    if (next) first ??= { x: at[0], y: at[1], angle: Math.atan2(at[1] - next[1], at[0] - next[0]) };
    if (before) last = { x: end[0], y: end[1], angle: Math.atan2(end[1] - before[1], end[0] - before[0]) };
    at = end;
  };
  for (const c of dp.commands) {
    switch (c.op) {
      case 'M':
        at = from = [c.x * sx, c.y * sy];
        path.moveTo(at[0], at[1]);
        break;
      case 'L':
        along([c.x * sx, c.y * sy]);
        path.lineTo(at[0], at[1]);
        break;
      case 'C':
        path.bezierCurveTo(c.x1 * sx, c.y1 * sy, c.x2 * sx, c.y2 * sy, c.x * sx, c.y * sy);
        along([c.x1 * sx, c.y1 * sy], [c.x2 * sx, c.y2 * sy], [c.x * sx, c.y * sy]);
        break;
      case 'Q':
        path.quadraticCurveTo(c.x1 * sx, c.y1 * sy, c.x * sx, c.y * sy);
        along([c.x1 * sx, c.y1 * sy], [c.x * sx, c.y * sy]);
        break;
      case 'A': {
        // An arc of an ellipse on from here. Its angles are those seen from its middle; the canvas's
        // are a circle's before it's stretched into the ellipse.
        const seen = (degrees: number) => {
          const a = (degrees / 360) * TURN;
          const t = Math.atan2(c.wR * Math.sin(a), c.hR * Math.cos(a));
          return t + Math.round((a - t) / TURN) * TURN;
        };
        const [t1, t2] = [seen(c.stAng), seen(c.stAng + c.swAng)];
        const [rx, ry] = [Math.abs(c.wR * sx), Math.abs(c.hR * sy)];
        const [ox, oy] = [at[0] - rx * Math.cos(t1), at[1] - ry * Math.sin(t1)];
        const point = (t: number, on = 0) => [
          ox + rx * Math.cos(t) - on * Math.sin(t) * rx * Math.sign(c.swAng),
          oy + ry * Math.sin(t) + on * Math.cos(t) * ry * Math.sign(c.swAng),
        ];
        const end = point(t2);
        if (rx && ry) path.ellipse(ox, oy, rx, ry, 0, t1, t2, c.swAng < 0);
        else path.lineTo(end[0], end[1]);
        along(point(t1, 1), point(t2, -1), end);
        break;
      }
      case 'Z':
        path.closePath();
        at = from;
        break;
    }
  }
  const open = first && last && !dp.commands.some((c) => c.op === 'Z');
  return { path, fill: dp.fill, stroke: dp.stroke, shade: dp.shade, ...(open ? { ends: [first!, last!] } : {}) };
}

/** The outline a picture is cut to. */
function cutOf(shapes: Outline[]): Path2D {
  const filled = shapes.filter((s) => s.fill);
  if (filled.length === 1) return filled[0].path;
  const all = new Path2D();
  filled.forEach((s) => all.addPath(s.path));
  return all;
}

// ---- Fills ------------------------------------------------------------------------------------

const sizeOf = (img: Picture) => img as { width: number; height: number };

/** A picture as dots, for drawing it this large: one that's made of shapes is drawn for just that size. */
function dotsOf(ctx: Ctx, picture: Picture, w: number, h: number): CanvasImageSource {
  if (!('at' in picture)) return picture;
  const m = ctx.getTransform();
  return picture.at(w * Math.hypot(m.a, m.b), h * Math.hypot(m.c, m.d));
}

/** Draws a picture in a w × h box, less what's cropped off its sides and with its colors changed. */
function drawImageInto(
  ctx: Ctx,
  picture: Picture,
  w: number,
  h: number,
  crop?: { l: number; t: number; r: number; b: number },
  change?: DeckRecolor,
) {
  const c = crop ?? { l: 0, t: 0, r: 0, b: 0 };
  const [across, down] = [1 - c.l - c.r, 1 - c.t - c.b];
  if (across <= 0 || down <= 0) return;
  const img = recolored(dotsOf(ctx, picture, w / across, h / down), change);
  const { width: iw, height: ih } = sizeOf(img);
  if (!iw || !ih) return;
  const sx = iw * c.l;
  const sy = ih * c.t;
  const sw = iw * across;
  const sh = ih * down;
  // A crop beyond the picture (negative) leaves space around it.
  const dx = c.l < 0 ? (-c.l / across) * w : 0;
  const dy = c.t < 0 ? (-c.t / down) * h : 0;
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  const csx = clamp(sx, iw);
  const csy = clamp(sy, ih);
  const csw = Math.min(iw - csx, sw - (csx - sx));
  const csh = Math.min(ih - csy, sh - (csy - sy));
  if (csw > 0 && csh > 0) ctx.drawImage(img, csx, csy, csw, csh, dx, dy, (csw / sw) * w, (csh / sh) * h);
}

const recolorings = new WeakMap<object, Map<string, HTMLCanvasElement>>();

/** A picture with PowerPoint's color changes made to it, kept for the next time it's drawn. */
function recolored(img: CanvasImageSource, change: DeckRecolor | undefined): CanvasImageSource {
  if (!change) return img;
  const kept = recolorings.get(img) ?? new Map<string, HTMLCanvasElement>();
  recolorings.set(img, kept);
  const key = JSON.stringify(change);
  const made = kept.get(key);
  if (made) return made;
  const { width, height } = sizeOf(img);
  // As large as the screens can use.
  const scale = Math.min(1, 2560 / Math.max(1, width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return img;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = pixels.data;
  const parts = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
  const { bright = 0, contrast = 0 } = change;
  const slope = contrast > 0 ? 1 / (1 - Math.min(0.99, contrast)) : 1 + contrast;
  const level = Array.from({ length: 256 }, (_, v) => Math.max(0, Math.min(255, (v - 127.5) * slope + 127.5 + bright * 255)));
  const clear = change.clear && parts(change.clear);
  const tones = change.duotone?.map(parts);
  for (let i = 0; i < px.length; i += 4) {
    if (clear && [0, 1, 2].every((k) => Math.abs(px[i + k] - clear[k]) <= 9)) px[i + 3] = 0;
    for (let k = 0; k < 3; k++) px[i + k] = level[px[i + k]];
    if (tones) {
      const light = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
      for (let k = 0; k < 3; k++) px[i + k] = tones[0][k] + (tones[1][k] - tones[0][k]) * light;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  kept.set(key, canvas);
  return canvas;
}

/** Fills a path, or without one the whole w × h box. */
function applyFill(ctx: Ctx, fill: DeckFill, w: number, h: number, scene: Scene, path?: Path2D) {
  if (fill.kind === 'solid' || fill.kind === 'gradient') {
    if (fill.kind === 'solid') ctx.fillStyle = fill.color;
    else {
      let g: CanvasGradient;
      if (fill.radial) {
        const x = (fill.center?.x ?? 0.5) * w;
        const y = (fill.center?.y ?? 0.5) * h;
        g = ctx.createRadialGradient(x, y, 0, x, y, Math.hypot(Math.max(x, w - x), Math.max(y, h - y)));
      } else {
        const a = (fill.angle * Math.PI) / 180;
        const half = (Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / 2;
        const dx = Math.cos(a) * half;
        const dy = Math.sin(a) * half;
        g = ctx.createLinearGradient(w / 2 - dx, h / 2 - dy, w / 2 + dx, h / 2 + dy);
      }
      for (const s of fill.stops) g.addColorStop(Math.max(0, Math.min(1, s.pos)), s.color);
      ctx.fillStyle = g;
    }
    if (path) ctx.fill(path);
    else ctx.fillRect(0, 0, w, h);
    return;
  }
  const img = fill.kind === 'image' ? scene.images.get(fill.image) : undefined;
  if (fill.kind === 'image' && !img) return;
  ctx.save();
  if (path) ctx.clip(path);
  if (fill.kind === 'background') {
    ctx.setTransform(scene.base);
    drawBackground(ctx, scene);
  } else {
    if (fill.alpha !== undefined) ctx.globalAlpha *= fill.alpha;
    const tile = typeof fill.tile === 'object' ? fill.tile : fill.tile && { scaleX: 1, scaleY: 1, x: 0, y: 0, alignX: 0, alignY: 0 };
    const own = sizeOf(img!);
    const piece = tile && recolored(dotsOf(ctx, img!, own.width * tile.scaleX, own.height * tile.scaleY), fill.recolor);
    const pattern = piece && ctx.createPattern(piece, 'repeat');
    if (pattern) {
      // Its own size, or what's left of it after it was made smaller to change its colors.
      const { width, height } = sizeOf(piece);
      const [sx, sy] = [(tile.scaleX * own.width) / width || 1, (tile.scaleY * own.height) / height || 1];
      const x = tile.x + (w - width * sx) * tile.alignX;
      const y = tile.y + (h - height * sy) * tile.alignY;
      ctx.translate(x, y);
      ctx.scale(sx, sy);
      ctx.fillStyle = pattern;
      ctx.fillRect(-x / sx, -y / sy, w / sx, h / sy);
    } else drawImageInto(ctx, img!, w, h, fill.crop, fill.recolor);
  }
  ctx.restore();
}

/** The slide's background, on white paper: some can be seen through. */
function drawBackground(ctx: Ctx, scene: Scene) {
  if (!scene.transparent) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, scene.width, scene.height);
  }
  if (scene.background) applyFill(ctx, scene.background, scene.width, scene.height, scene);
}

/** Draws only the shadow of what `draw` draws: that itself is moved out of sight, and its shadow back. */
function castShadow(ctx: Ctx, shadow: DeckShadow | undefined, draw: () => void) {
  if (!shadow) return;
  const far = 1e4;
  const m = ctx.getTransform();
  // A canvas leaves its shadows as they are when it's scaled.
  const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  ctx.save();
  ctx.shadowColor = shadow.color;
  ctx.shadowBlur = shadow.blur * scale;
  ctx.shadowOffsetX = shadow.dx * scale + far;
  ctx.shadowOffsetY = shadow.dy * scale;
  ctx.fillStyle = '#000';
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e - far, m.f);
  draw();
  ctx.restore();
}

/** What's drawn in a w × h box, as a picture on its own: what's cut to a shape casts its shadow as one. */
function layerOf(ctx: Ctx, w: number, h: number, draw: (layer: Ctx) => void): () => void {
  const m = ctx.getTransform();
  const scale = Math.min(2, Math.hypot(m.a, m.b));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(w * scale));
  canvas.height = Math.max(1, Math.ceil(h * scale));
  const layer = canvas.getContext('2d');
  layer?.scale(canvas.width / w, canvas.height / h);
  if (layer) draw(layer);
  return () => ctx.drawImage(canvas, 0, 0, w, h);
}

// ---- Lines ------------------------------------------------------------------------------------

/** Arrowheads, pointing right with their tip at the line's end, one across and one long. */
const HEADS: Record<DeckArrow['type'], number[][]> = {
  triangle: [
    [0, 0],
    [-1, 0.5],
    [-1, -0.5],
  ],
  stealth: [
    [0, 0],
    [-1, 0.5],
    [-0.65, 0],
    [-1, -0.5],
  ],
  arrow: [
    [-1, 0.5],
    [0, 0],
    [-1, -0.5],
  ],
  diamond: [
    [0.5, 0],
    [0, 0.5],
    [-0.5, 0],
    [0, -0.5],
  ],
  oval: Array.from({ length: 24 }, (_, i) => [Math.cos((i / 24) * TURN) / 2, Math.sin((i / 24) * TURN) / 2]),
};

function applyStroke(ctx: Ctx, stroke: DeckStroke, { path, ends }: Pick<Outline, 'path' | 'ends'>) {
  const { width, cap, dash } = stroke;
  ctx.save();
  ctx.lineWidth = width;
  ctx.strokeStyle = ctx.fillStyle = stroke.color;
  ctx.lineJoin = stroke.join ?? 'round';
  ctx.lineCap = cap ?? 'butt';
  // A thin line's arrowheads are made for one 2 points wide.
  const thick = Math.max(width, 4);
  const heads = [stroke.start, stroke.end].flatMap((arrow, i) => {
    if (!arrow || !ends) return [];
    const { x, y, angle } = ends[i];
    const place = ([along, across]: number[]) => {
      const [u, v] = [along * arrow.l * thick, across * arrow.w * thick];
      return [x + u * Math.cos(angle) - v * Math.sin(angle), y + u * Math.sin(angle) + v * Math.cos(angle)];
    };
    const drawn = new Path2D();
    const trace = (points: number[][], on = drawn) =>
      points.map(place).forEach(([px, py], k) => (k ? on.lineTo(px, py) : on.moveTo(px, py)));
    return [{ arrow, drawn, trace }];
  });
  ctx.save();
  // The line stops inside a pointed head, so its square end doesn't stick out past the tip.
  const pointed = heads.filter((h) => h.arrow.type === 'triangle' || h.arrow.type === 'stealth');
  if (pointed.length) {
    const visible = new Path2D();
    visible.rect(-1e5, -1e5, 2e5, 2e5);
    for (const h of pointed) {
      h.trace(
        [
          [-0.6, 1],
          [1, 1],
          [1, -1],
          [-0.6, -1],
        ],
        visible,
      );
      visible.closePath();
    }
    ctx.clip(visible, 'evenodd');
  }
  // A dash's round or square ends are part of its length.
  if (dash) ctx.setLineDash(cap ? dash.map((d, i) => Math.max(0.01, i % 2 ? d + width : d - width)) : dash);
  ctx.stroke(path);
  ctx.restore();
  for (const { arrow, drawn, trace } of heads) {
    trace(HEADS[arrow.type]);
    if (arrow.type === 'arrow') ctx.stroke(drawn);
    else ctx.fill(drawn);
  }
  ctx.restore();
}

// ---- Text -------------------------------------------------------------------------------------

const fontOf = (r: Pick<DeckRun, 'italic' | 'bold' | 'font'>, size: number) =>
  `${r.italic ? 'italic ' : ''}${r.bold ? 700 : 400} ${size}px ${r.font}`;

/** A piece of a line: some text in one run's style, measured. */
interface Piece {
  run: DeckRun;
  text: string;
  width: number;
  /** The size it's drawn at: raised or lowered words and small capitals are smaller than their run. */
  size: number;
  /** The run's own size, which its line is made for. */
  full: number;
  /** Extra space after each letter. */
  spacing: number;
  space: boolean;
}

interface Line {
  pieces: Piece[];
  width: number;
  size: number;
  /** Where it starts, from the box's text area's left edge. */
  x: number;
  avail: number;
  last: boolean;
}

/** Text letter by letter, each with its accents. */
const lettersOf = (text: string): string[] => text.match(/[^][\p{M}\u200d\ufe0f]*/gu) ?? [];

/** The width of some text in a piece's style. The canvas has its font. */
const widthOf = (ctx: Ctx, text: string, spacing: number) => ctx.measureText(text).width + (spacing && spacing * lettersOf(text).length);

/** A paragraph's words and spaces, each measured, and the line breaks before each. */
function piecesOf(ctx: Ctx, para: DeckParagraph, scale: number) {
  const tokens: Piece[] = [];
  // Two breaks in a row (Shift-Return twice) make a blank line, of the second one's size.
  const breaks = new Map<number, DeckRun[]>();
  for (const run of para.runs) {
    if (run.br) {
      breaks.set(tokens.length, [...(breaks.get(tokens.length) ?? []), run]);
      continue;
    }
    const full = run.size * scale;
    const add = (text: string, k = 1) => {
      const size = full * k * (run.baseline ? 2 / 3 : 1);
      // Letters that join up (Arabic) can't be spaced out.
      const spacing = run.spacing && !isRtl(text) ? run.spacing * scale : 0;
      ctx.font = fontOf(run, size);
      for (const part of text.split(/(\t)/).flatMap((p) => (p === '\t' ? [p] : linePieces(p))))
        tokens.push({ run, text: part, width: widthOf(ctx, part, spacing), size, full, spacing, space: isSpace(part) });
    };
    if (run.caps) add(run.text.toUpperCase());
    else if (run.smallCaps) run.text.split(/(\p{Ll}+)/u).forEach((part, i) => add(part.toUpperCase(), i % 2 ? 0.8 : 1));
    else add(run.text);
  }
  return { tokens, breaks };
}

/** Splits a paragraph into lines that fit `width`, the first line from `firstX` and the rest from `restX`. */
function layoutParagraph(
  ctx: Ctx,
  para: DeckParagraph,
  width: number,
  firstX: number,
  restX: number,
  scale: number,
  wrap: boolean,
): Line[] {
  const { tokens, breaks } = piecesOf(ctx, para, scale);
  const lines: Line[] = [];
  const newLine = (): Line => {
    const x = lines.length === 0 ? firstX : restX;
    return { pieces: [], width: 0, size: 0, x, avail: width - x, last: false };
  };
  let line = newLine();
  const put = (piece: Piece) => {
    line.pieces.push(piece);
    line.width += piece.width;
    line.size = Math.max(line.size, piece.full);
  };
  const push = () => {
    // Spaces at the end of a line don't take room; an underlined tab there is a line to write on.
    for (let last = line.pieces.at(-1); last?.space && !(last.text === '\t' && last.run.underline); last = line.pieces.at(-1))
      line.width -= line.pieces.pop()!.width;
    lines.push(line);
    line = newLine();
  };
  const breakLines = (at: number) => {
    for (const br of breaks.get(at) ?? []) {
      line.size ||= br.size * scale;
      push();
    }
  };
  // A word can run on in another style (PowerPoint puts the comma after a word it doesn't know in one
  // of its own): the line breaks before it, not in it.
  const widthNeeded = (i: number) => {
    let end = startsWord(tokens, i) ? wordEnd(tokens, i) : i + 1;
    for (let j = i + 1; j < end; j++) if (breaks.has(j)) end = j;
    return tokens.slice(i, end).reduce((sum, t) => sum + t.width, 0);
  };
  /** How wide tab `i` is: up to the next stop, where the words after it start, end or have their middle. */
  const tabWidth = (i: number) => {
    const x = line.x + line.width;
    let after = 0;
    for (let j = i + 1; j < tokens.length && tokens[j].text !== '\t' && !breaks.has(j); j++) after += tokens[j].width;
    const stops = [...(para.tabs ?? []), { x: para.marginLeft, align: 'left' }].filter((s) => s.x > x + 0.5).sort((a, b) => a.x - b.x);
    // Past the last of its own, they're all the same distance apart.
    const every = para.tabSize || 144;
    const stop = stops[0] ?? { x: (Math.floor((x + 0.5) / every) + 1) * every, align: 'left' };
    return Math.max(0, stop.x - x - (stop.align === 'right' ? after : stop.align === 'center' ? after / 2 : 0));
  };
  tokens.forEach((t, i) => {
    breakLines(i);
    if (t.text === '\t') return put({ ...t, width: tabWidth(i) });
    if (wrap && !t.space && line.pieces.length && line.width + widthNeeded(i) > line.avail + 0.5) push();
    // A word longer than the line breaks between letters.
    if (wrap && !t.space && t.width > line.avail && !line.pieces.length) {
      ctx.font = fontOf(t.run, t.size);
      let chunk = '';
      for (const ch of lettersOf(t.text)) {
        if (chunk && widthOf(ctx, chunk + ch, t.spacing) > line.avail) {
          put({ ...t, text: chunk, width: widthOf(ctx, chunk, t.spacing) });
          push();
          chunk = ch;
        } else chunk += ch;
      }
      return put({ ...t, text: chunk, width: widthOf(ctx, chunk, t.spacing) });
    }
    put(t);
  });
  breakLines(tokens.length);
  push();
  lines[lines.length - 1].last = true;
  for (const l of lines) if (!l.size) l.size = para.emptySize * scale;
  return lines;
}

/** A line's words in the same style as one piece, so the browser puts those in Hebrew and Arabic in order. */
function joinPieces(pieces: Piece[]): Piece[] {
  const joined: Piece[] = [];
  for (const p of pieces) {
    const last = joined[joined.length - 1];
    if (last?.run === p.run && last.size === p.size && last.text !== '\t' && p.text !== '\t')
      joined[joined.length - 1] = { ...last, text: last.text + p.text, width: last.width + p.width, space: last.space && p.space };
    else joined.push(p);
  }
  return joined;
}

/** The height of a line: PowerPoint's single spacing is about 1.2 times the font size. */
function lineHeight(para: DeckParagraph, size: number, reduction: number) {
  return 'px' in para.lineSpacing ? para.lineSpacing.px : size * 1.2 * para.lineSpacing.factor * (1 - reduction);
}

/** A bullet's font: its first words' style, in its own size and typeface. */
function bulletFont(para: DeckParagraph, scale: number) {
  const run = para.runs.find((r) => r.text) ?? para.runs[0];
  const size = (run?.size ?? para.emptySize) * scale * para.bullet!.scale;
  const font = para.bullet!.font ?? run?.font ?? 'sans-serif';
  return {
    size,
    font: fontOf({ bold: !!run?.bold, italic: !!run?.italic, font }, size),
    color: para.bullet!.color ?? run?.color ?? '#000',
  };
}

/** The fonts of the words and bullets in some elements, as CSS family lists. */
const fontsIn = (elements: DeckElement[]): string[] =>
  elements.flatMap((e) => {
    if (e.kind === 'group') return fontsIn(e.children);
    const paragraphs = (e.kind === 'shape' && e.text?.paragraphs) || [];
    return paragraphs.flatMap((p) => [p.bullet?.font ?? '', ...p.runs.map((r) => r.font)]);
  });

/** A box's text in lines, one under the other and then on in the next column, from the top left of its text area. */
function layoutText(ctx: Ctx, text: DeckText, w: number, h: number) {
  const { insets, fontScale: scale, columns = 1, columnGap = 0 } = text;
  const all = Math.max(1, w - insets.l - insets.r);
  const width = Math.max(1, (all - columnGap * (columns - 1)) / columns);
  const room = h - insets.t - insets.b;
  const placed: { para: DeckParagraph; line: Line; x: number; y: number; height: number; starts: boolean }[] = [];
  let column = 0;
  let y = 0;
  let total = 0;
  text.paragraphs.forEach((para, i) => {
    let firstX = para.marginLeft + para.indent;
    if (para.bullet && hasText(para)) {
      const { font, size } = bulletFont(para, scale);
      ctx.font = font;
      firstX = Math.max(para.marginLeft, firstX + ctx.measureText(para.bullet.text).width + size * 0.3);
    }
    if (i) y += (text.paragraphs[i - 1].spaceAfter + para.spaceBefore) * scale;
    const lines = layoutParagraph(ctx, para, width, Math.max(0, firstX), Math.max(0, para.marginLeft), scale, text.wrap);
    lines.forEach((line, k) => {
      const height = lineHeight(para, line.size, text.lineReduction);
      if (column < columns - 1 && y > 0 && y + height > room + 1) {
        column++;
        y = 0;
      }
      placed.push({ para, line, x: column * (width + columnGap), y, height, starts: k === 0 });
      y += height;
      total = Math.max(total, y);
    });
  });
  if (text.centered) {
    // All of it in the middle: lines are aligned within the widest one.
    const block = Math.max(...placed.map((p) => p.line.x + p.line.width));
    for (const p of placed) {
      p.x += (width - block) / 2;
      p.line.avail = block - p.line.x;
    }
  }
  return { placed, total, room };
}

function drawText(ctx: Ctx, text: DeckText, w: number, h: number, shadow?: DeckShadow) {
  const { placed, total, room } = layoutText(ctx, text, w, h);
  const top = text.insets.t + (text.anchor === 'middle' ? (room - total) / 2 : text.anchor === 'bottom' ? room - total : 0);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const drawn: { piece: Piece; x: number; width: number; baseline: number; rtl: boolean }[] = [];
  for (const { para, line, x: column, y, height, starts } of placed) {
    const left = text.insets.l + column;
    const rtl = isRtl(para.runs.map((r) => r.text).join(''));
    // The text sits at the bottom of its line, as PowerPoint puts extra spacing above it.
    const baseline = top + y + height - line.size * 0.24;
    let x = left + line.x;
    const free = line.avail - line.width;
    let gap = 0;
    if (para.align === 'center') x += free / 2;
    else if (para.align === 'right') x += free;
    else if (para.align === 'justify' && !line.last) {
      const spaces = line.pieces.filter((p) => p.space).length;
      if (spaces) gap = free / spaces;
    }
    if (starts && para.bullet && hasText(para)) {
      const { font, color } = bulletFont(para, text.fontScale);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.fillText(para.bullet.text, left + Math.max(0, para.marginLeft + para.indent), baseline);
    }
    for (const piece of leftToRight(gap ? line.pieces : joinPieces(line.pieces), rtl)) {
      const width = piece.width + (piece.space ? gap : 0);
      drawn.push({ piece, x, width, baseline: baseline - piece.run.baseline * piece.full, rtl });
      x += width;
    }
  }
  const paint = ({ piece, x, width, baseline, rtl }: (typeof drawn)[number]) => {
    const { run, size } = piece;
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.font = fontOf(run, size);
    ctx.fillStyle = run.color;
    if (!piece.space) {
      let at = x;
      for (const part of piece.spacing ? lettersOf(piece.text) : [piece.text]) {
        ctx.fillText(part, at, baseline);
        if (run.outline) {
          ctx.lineWidth = run.outline.width;
          ctx.strokeStyle = run.outline.color;
          ctx.strokeText(part, at, baseline);
        }
        at += piece.spacing && widthOf(ctx, part, piece.spacing);
      }
    }
    for (const below of [run.underline && 0.1, run.strike && -0.3])
      if (below) ctx.fillRect(x, baseline + size * below, width, Math.max(1, size / 18));
  };
  for (const { piece, x, width, baseline } of drawn)
    if (piece.run.highlight) {
      ctx.fillStyle = piece.run.highlight;
      ctx.fillRect(x, baseline - piece.size * 0.96, width, piece.size * 1.2);
    }
  for (const d of drawn) castShadow(ctx, d.piece.run.shadow ?? shadow, () => paint(d));
  drawn.forEach(paint);
}

let measuring: Ctx | null | undefined;

/** An element whose tables' rows are as tall as their words need, as PowerPoint makes them when it opens a file or a table's changed. */
export function fitTables(e: DeckElement): DeckElement {
  if (e.kind !== 'group') return e;
  if (!e.table) return { ...e, children: e.children.map(fitTables) };
  return growRows(e, ({ text, w }) => {
    if (!text || text.turn) return 0;
    measuring ??= document.createElement('canvas').getContext('2d');
    return measuring ? layoutText(measuring, text, w, Infinity).total + text.insets.t + text.insets.b : 0;
  });
}

/** A slide's elements, with the rows of its tables as tall as their words need in their fonts. */
export async function fitWords(elements: DeckElement[]): Promise<DeckElement[]> {
  await loadFamilies(fontsIn(elements));
  return elements.map(fitTables);
}

/** A PowerPoint file's slides, ready to draw. */
export async function readDeck(bytes: Uint8Array): Promise<Deck> {
  const deck = parsePptx(bytes);
  return { ...deck, slides: await Promise.all(deck.slides.map(async (s) => ({ ...s, elements: await fitWords(s.elements) }))) };
}

// ---- Elements ---------------------------------------------------------------------------------

/** Moves the drawing into a box, turned and flipped as it is. */
function enterBox(ctx: Ctx, e: Box & { flipH?: boolean; flipV?: boolean }) {
  ctx.translate(e.x + e.w / 2, e.y + e.h / 2);
  if (e.rotation) ctx.rotate((e.rotation * Math.PI) / 180);
  if (e.flipH || e.flipV) ctx.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1);
  ctx.translate(-e.w / 2, -e.h / 2);
}

function drawElement(ctx: Ctx, e: DeckElement, scene: Scene) {
  ctx.save();
  enterBox(ctx, e);
  if (e.kind === 'group') {
    // The children are placed on the slide already.
    ctx.translate(-e.x, -e.y);
    for (const c of e.children) drawElement(ctx, c, scene);
    ctx.restore();
    return;
  }
  const { w, h, stroke, shadow } = e;
  const shapes = geometryIn(e.geometry, w, h).paths.map((p) => outlineOf(p, w, h));
  const lines = () => stroke && shapes.forEach((s) => s.stroke && applyStroke(ctx, stroke, s));
  if (e.kind === 'picture') {
    const img = scene.images.get(e.image);
    const cut = isBox(e.geometry) ? undefined : cutOf(shapes);
    const picture = (on: Ctx) => {
      if (e.fill) applyFill(on, e.fill, w, h, scene, cut);
      if (!img) return;
      on.save();
      if (cut) on.clip(cut);
      if (e.alpha !== undefined) on.globalAlpha *= e.alpha;
      drawImageInto(on, img, w, h, e.crop, e.recolor);
      on.restore();
    };
    if (shadow && w && h) castShadow(ctx, shadow, cut || e.fill ? layerOf(ctx, w, h, picture) : () => picture(ctx));
    picture(ctx);
    lines();
    ctx.restore();
    return;
  }
  const { fill, text } = e;
  const filled = fill ? shapes.filter((s) => s.fill) : [];
  const silhouette = () => (filled.length ? filled.forEach((s) => ctx.fill(s.path)) : lines());
  const seeThrough = fill?.kind === 'image' && w && h;
  if (shadow)
    castShadow(
      ctx,
      shadow,
      seeThrough ? layerOf(ctx, w, h, (on) => filled.forEach((s) => applyFill(on, fill, w, h, scene, s.path))) : silhouette,
    );
  for (const s of filled) {
    applyFill(ctx, fill!, w, h, scene, s.path);
    if (!s.shade) continue;
    ctx.fillStyle = s.shade > 0 ? `rgba(255, 255, 255, ${s.shade})` : `rgba(0, 0, 0, ${-s.shade})`;
    ctx.fill(s.path);
  }
  lines();
  const corners = { l: [0, 0, 0, h], t: [0, 0, w, 0], r: [w, 0, w, h], b: [0, h, w, h] };
  for (const side of ['l', 't', 'r', 'b'] as const) {
    const border = e.borders?.[side];
    if (!border) continue;
    const [x1, y1, x2, y2] = corners[side];
    const path = new Path2D();
    path.moveTo(x1, y1);
    path.lineTo(x2, y2);
    applyStroke(ctx, border.dash ? border : { ...border, cap: 'square' }, { path });
  }
  ctx.restore();
  if (!text) return;
  ctx.save();
  const frame = textFrame(e);
  enterBox(ctx, frame);
  // Words turn with their shape, but they're never mirrored, not even in a group that is.
  const m = ctx.getTransform();
  if (m.a * m.d - m.b * m.c < 0) {
    ctx.translate(frame.w, 0);
    ctx.scale(-1, 1);
  }
  drawText(ctx, text, frame.w, frame.h, filled.length ? undefined : shadow);
  ctx.restore();
}

/** Draws a slide at the deck's size (1920 wide) onto ctx. */
export function drawDeckSlide(ctx: Ctx, deck: Size, slide: DeckSlide, images: Images) {
  const { width, height, transparent } = deck;
  const scene: Scene = { width, height, transparent, images, background: slide.background, base: ctx.getTransform() };
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  drawBackground(ctx, scene);
  for (const e of slide.elements) drawElement(ctx, e, scene);
  ctx.restore();
}

/**
 * A slide as a 1920 × 1080 JPEG for the screens: a slide of another shape (4:3, say) sits in the
 * middle on black. A transparent one is a PNG, with nothing behind it.
 */
export async function renderDeckSlide(deck: Size, slide: DeckSlide, images: Images, width = 1920, height = 1080): Promise<Blob> {
  await loadFamilies(fontsIn(slide.elements));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas to draw on.');
  if (!deck.transparent) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
  }
  const scale = Math.min(width / deck.width, height / deck.height);
  ctx.translate((width - deck.width * scale) / 2, (height - deck.height * scale) / 2);
  ctx.scale(scale, scale);
  drawDeckSlide(ctx, deck, slide, images);
  const blob = await canvasBlob(canvas, deck.transparent ? 'image/png' : 'image/jpeg', 0.9);
  if (!blob) throw new Error('A slide couldn’t be drawn.');
  return blob;
}
