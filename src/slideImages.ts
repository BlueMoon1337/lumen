/**
 * Export ▸ Slide Images…: each slide drawn as the screens show it (its background or media,
 * the text box shrunk to fit, the caption) onto a canvas, then saved as a JPEG or PNG.
 */
import { captionBoxTheme, CANVAS_H, CANVAS_W, wholePlace } from './components/Canvas';
import { safeFileName } from './fileFormats';
import { isRtl, leftToRight, linePieces, startsWord, wordEnd } from './lineBreaks';
import { getSequence } from './lyrics';
import { getMediaBlob, isWhole, loadMedia } from './media';
import { canvasBlob, decodeImage, picturesInTurn } from './pictures';
import type { AppState } from './store';
import { resolveTheme, slideTheme } from './theme';
import { bolder, joinRuns, parseRich, type Run } from './richText';
import type { Slide, Theme, ThemeBackground } from './types';
import { capitalizationOf, caseRuns, linesFill, LINES_PADDING_EM, scrollPxPerSecond, shadowOf, shapeText } from './textEffects';

export type ImageFormat = 'jpeg' | 'png';

export interface SlideImageOptions {
  format: ImageFormat;
  /** Width in pixels; the height follows 16:9. */
  width: number;
}

export const IMAGE_SIZES = [
  { width: 1280, label: '1280 × 720' },
  { width: 1920, label: '1920 × 1080' },
  { width: 3840, label: '3840 × 2160' },
];

type Ctx = CanvasRenderingContext2D;

const smallCaps = (t: Theme) => (capitalizationOf(t) === 'smallCaps' ? 'small-caps ' : '');
const fontOf = (t: Theme, size: number, weight = t.fontWeight) =>
  `${t.italic ? 'italic ' : ''}${smallCaps(t)}${weight} ${size}px ${t.fontFamily}`;

/** Splits text into the lines CSS would show: at line breaks, and between words where a line gets too wide. */
export function wrapLines(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const part of linePieces(paragraph)) {
      const next = line + part;
      if (line.trim() && /\S/.test(part) && measure(next.trimEnd()) > maxWidth) {
        lines.push(line.trimEnd());
        line = part;
      } else line = next;
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Where a line is in its paragraph: at its end (a justified paragraph's last line isn't spread out), and whether that reads from the right. */
interface LineIn {
  end: boolean;
  rtl: boolean;
}

interface Block {
  lines: Run[][];
  about: LineIn[];
  /** Character Spacing for the words; the caption keeps its own, as on the screens (.slide-caption). */
  spacing: string;
  size: number;
  weight: number;
  alpha: number;
  gapBefore: number;
}

/** A run's font: the theme's, made bold or italic as the run is. */
const runFont = (t: Theme, size: number, weight: number, r: Pick<Run, 'b' | 'i'>) =>
  `${t.italic || r.i ? 'italic ' : ''}${smallCaps(t)}${r.b ? bolder(weight) : weight} ${size}px ${t.fontFamily}`;

/**
 * Splits formatted text into the lines CSS would show, as wrapLines does, keeping each word's
 * formatting: a line is a list of runs.
 */
export function wrapRuns(runs: Run[], maxWidth: number, measure: (r: Run) => number, about: LineIn[] = []): Run[][] {
  const width = (line: Run[]) => line.reduce((sum, r) => sum + measure(r), 0);
  const trimEnd = (line: Run[]) => {
    const out = [...line];
    while (out.length) {
      const last = out[out.length - 1];
      const text = last.text.trimEnd();
      if (text) {
        out[out.length - 1] = { ...last, text };
        break;
      }
      out.pop();
    }
    return out;
  };
  const paragraphs: Run[][] = [[]];
  for (const r of runs)
    r.text.split('\n').forEach((part, k) => {
      if (k > 0) paragraphs.push([]);
      for (const text of linePieces(part)) paragraphs[paragraphs.length - 1].push({ ...r, text });
    });
  const lines: Run[][] = [];
  for (const words of paragraphs) {
    let line: Run[] = [];
    words.forEach((part, i) => {
      const filled = line.some((r) => r.text.trim());
      if (filled && startsWord(words, i) && width([...line, ...words.slice(i, wordEnd(words, i))]) > maxWidth) {
        lines.push(trimEnd(line));
        line = [part];
      } else line.push(part);
    });
    lines.push(trimEnd(line));
    const rtl = isRtl(words.map((r) => r.text).join(''));
    while (about.length < lines.length) about.push({ end: about.length === lines.length - 1, rtl });
  }
  return lines;
}

/** The text and caption at a font size, laid out in the box; whether they fit. */
function layout(ctx: Ctx, t: Theme, text: string, caption: string | undefined, size: number, w: number, h: number) {
  const blocks: Block[] = [];
  const measure = (px: number, weight: number, spacing: string) => (r: Run) => {
    ctx.font = runFont(t, px, weight, r);
    ctx.letterSpacing = spacing;
    return ctx.measureText(r.text).width;
  };
  const add = (runs: Run[], px: number, weight: number, spacing: string, alpha: number, gapBefore: number) => {
    const about: LineIn[] = [];
    blocks.push({ lines: wrapRuns(runs, w, measure(px, weight, spacing), about), about, spacing, size: px, weight, alpha, gapBefore });
  };
  add(caseRuns(parseRich(text), capitalizationOf(t)), size, t.fontWeight, `${t.letterSpacing ?? 0}px`, 1, 0);
  if (caption) {
    const px = size * t.captionScale;
    add([{ text: caption, b: false, i: false, u: false }], px, 400, `${px * 0.02}px`, 0.85, px * 0.5);
  }
  let height = 0;
  let widest = 0;
  for (const b of blocks) {
    height += b.gapBefore + b.lines.length * b.size * t.lineHeight;
    const m = measure(b.size, b.weight, b.spacing);
    for (const line of b.lines)
      widest = Math.max(
        widest,
        line.reduce((sum, r) => sum + m(r), 0),
      );
  }
  return { blocks, height, widest, fits: height <= h + 1 && widest <= w + 1 };
}

/** Largest font size scaling text up (or up or down) gives, as on the screens. */
const MAX_FIT = 1000;

/**
 * Draws text in a theme's box as the screens do: at its size, or scaled to fit (Scaling), or, given
 * how long it has been up (`scrolledMs`), scrolling by (Scrolling).
 */
function drawText(ctx: Ctx, t: Theme, words: string, caption?: string, scrolledMs?: number) {
  const text = shapeText(words, t);
  const pad = t.boxColor ? { x: 48, y: 24 } : { x: 0, y: 0 };
  const box = {
    x: (t.inset.left / 100) * CANVAS_W,
    y: (t.inset.top / 100) * CANVAS_H,
    w: ((100 - t.inset.left - t.inset.right) / 100) * CANVAS_W,
    h: ((100 - t.inset.top - t.inset.bottom) / 100) * CANVAS_H,
  };
  if (t.boxColor) {
    ctx.fillStyle = t.boxColor;
    ctx.fillRect(box.x, box.y, box.w, box.h);
  }
  ctx.save();
  const inner = { x: box.x + pad.x, y: box.y + pad.y, w: box.w - pad.x * 2, h: box.h - pad.y * 2 };
  const scroll = !!t.scrolling && scrolledMs !== undefined;
  const direction = t.scrollDirection ?? 'left';
  const across = direction === 'left' || direction === 'right';
  // Scrolling across, each line stays whole.
  const wrapAt = scroll && across ? Infinity : inner.w;
  const at = (px: number) => layout(ctx, t, text, caption, px, wrapAt, inner.h);
  const largest = (lo: number, hi: number) => {
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (at(mid).fits) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const scaling = scroll ? 'none' : (t.scaling ?? 'down');
  let fitted = at(t.fontSize);
  if (scaling !== 'none') {
    if (!fitted.fits && scaling !== 'up') fitted = at(largest(8, t.fontSize));
    else if (fitted.fits && scaling !== 'down') fitted = at(largest(t.fontSize, MAX_FIT));
  }

  // As on the screens: only scrolling text, and text not made smaller to fit, is cut at the box's edges.
  if (scaling !== 'down' && scaling !== 'fit') {
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
  }
  // Where the words are: in the box as aligned, or, scrolling, as far along as they've gone.
  let dx = 0;
  let top = inner.y + { top: 0, middle: (inner.h - fitted.height) / 2, bottom: inner.h - fitted.height }[t.verticalAlign];
  let width = inner.w;
  if (scroll) {
    const room = across ? inner.w : inner.h;
    const length = across ? fitted.widest : fitted.height;
    const travel = room + length;
    const pxPerMs = scrollPxPerSecond(t) / 1000;
    let gone = scrolledMs * pxPerMs;
    gone = t.scrollRepeat === false ? Math.min(gone, travel) : gone % travel;
    const forward = direction === 'left' || direction === 'up';
    const offset = forward ? room - gone : -length + gone;
    if (across) {
      dx = offset;
      width = fitted.widest;
    } else top = inner.y + offset;
  }
  let y = top;
  const scale = ctx.getTransform().a || 1;
  const shadow = shadowOf(t);
  const lines = linesFill(t);
  // Each line is placed by its width, and its runs drawn one after another from its left end.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  for (const b of fitted.blocks) {
    y += b.gapBefore;
    ctx.font = fontOf(t, b.size, b.weight);
    ctx.letterSpacing = b.spacing;
    ctx.globalAlpha = b.alpha;
    const lineH = b.size * t.lineHeight;
    const m = ctx.measureText('Hg');
    const ascent = m.fontBoundingBoxAscent ?? b.size * 0.8;
    const descent = m.fontBoundingBoxDescent ?? b.size * 0.2;
    // Canvas shadows are measured in the canvas's own pixels, not the scaled 1920 × 1080 ones.
    const withShadow = () => {
      if (!shadow) return;
      ctx.shadowColor = shadow.color;
      ctx.shadowOffsetX = shadow.x * scale;
      ctx.shadowOffsetY = shadow.y * scale;
      ctx.shadowBlur = shadow.blur * scale;
    };
    const noShadow = () => {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    };
    b.lines.forEach((line, li) => {
      // CSS centres the glyphs in each line box.
      const baseline = y + (lineH - ascent - descent) / 2 + ascent;
      const { end, rtl } = b.about[li];
      // Justified: the room left over goes between the words, except on a paragraph's last line.
      const gaps = t.textAlign === 'justify' && !end && !scroll ? line.filter((r) => !r.text.trim()).length : 0;
      // The words between two changes of formatting are drawn together, so the browser puts Hebrew and Arabic in order.
      const parts = leftToRight(gaps ? line : joinRuns(line), rtl);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      const widths = parts.map((r) => {
        ctx.font = runFont(t, b.size, b.weight, r);
        return ctx.measureText(r.text).width;
      });
      const total = widths.reduce((sum, w) => sum + w, 0);
      const spread = gaps && (width - total) / gaps;
      const left = inner.x + dx;
      let x = {
        left,
        // A paragraph's last line begins at its own side.
        justify: rtl && !gaps ? left + width - total : left,
        center: left + (width - total) / 2,
        right: left + width - total,
      }[t.textAlign];
      if (lines && b.alpha === 1 && total > 0) {
        const padX = b.size * LINES_PADDING_EM;
        ctx.fillStyle = lines;
        ctx.fillRect(x - padX, baseline - ascent, total + spread * gaps + padX * 2, ascent + descent);
      }
      parts.forEach((r, k) => {
        ctx.font = runFont(t, b.size, b.weight, r);
        // A justified line's spaces take their share of the room left over (and their underline with them).
        const w = widths[k] + (r.text.trim() ? 0 : spread);
        // Underlined and struck through words, about where CSS draws the lines.
        const decorate = () => {
          const thick = Math.max(1, b.size * 0.06);
          if (r.u || t.underline) ctx.fillRect(x, baseline + b.size * 0.1, w, thick);
          if (t.strike) ctx.fillRect(x, baseline - b.size * 0.3, w, thick);
        };
        // The outline goes under the fill (paint-order: stroke fill), so half of it shows.
        if (t.outline) {
          withShadow();
          ctx.lineJoin = 'round';
          ctx.lineWidth = t.outline;
          ctx.strokeStyle = t.outlineColor;
          ctx.strokeText(r.text, x, baseline);
          noShadow();
        } else withShadow();
        ctx.fillStyle = t.color;
        ctx.fillText(r.text, x, baseline);
        decorate();
        noShadow();
        x += w;
      });
      y += lineH;
    });
  }
  ctx.restore();
}

/** How long a video may take to open before a slide is drawn without it. */
const VIDEO_WAIT_MS = 20_000;

/** An image or a frame half a second into a video, ready to draw. */
async function mediaImage(id: string): Promise<CanvasImageSource | null> {
  const media = await loadMedia(id);
  if (!media) return null;
  if (!media.isVideo) {
    const blob = await getMediaBlob(id);
    return blob ? decodeImage(blob) : null;
  }
  // Played from where it is, not read whole: a video can be gigabytes.
  const video = document.createElement('video');
  // A file from Documents ▸ Lumen comes from Lumen's media server; it mustn't taint the picture.
  if (!media.url.startsWith('blob:')) video.crossOrigin = 'anonymous';
  video.muted = true;
  video.preload = 'auto';
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error('It couldn’t be opened.'));
      setTimeout(() => reject(new Error('It took too long to open.')), VIDEO_WAIT_MS);
      video.src = media.url;
    });
    video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
    await new Promise<void>((resolve) => {
      video.onseeked = () => resolve();
      setTimeout(resolve, 3000);
    });
    return await createImageBitmap(video);
  } catch {
    return null;
  } finally {
    // Lets go of the file.
    video.onerror = null;
    video.removeAttribute('src');
    video.load();
  }
}

/** Fills the canvas with an image, cropped to cover it (object-fit: cover). */
export function drawCover(ctx: Ctx, image: CanvasImageSource) {
  const iw = (image as { width: number }).width;
  const ih = (image as { height: number }).height;
  if (!iw || !ih) return;
  const scale = Math.max(CANVAS_W / iw, CANVAS_H / ih);
  const w = iw * scale;
  const h = ih * scale;
  ctx.drawImage(image, (CANVAS_W - w) / 2, (CANVAS_H - h) / 2, w, h);
}

/**
 * Draws a GIF whole, as the screens show it: the screen's color fills the sides of one that isn't
 * 16:9, so it hides what's behind it just as a picture filling the screen does.
 */
export function drawWhole(ctx: Ctx, image: CanvasImageSource, sides: string) {
  const { width, height } = image as { width: number; height: number };
  if (!width || !height) return;
  const { x, y, w, h } = wholePlace(width, height);
  ctx.fillStyle = sides;
  if (x > 0) {
    ctx.fillRect(0, 0, x, CANVAS_H);
    ctx.fillRect(x + w, 0, x, CANVAS_H);
  }
  if (y > 0) {
    ctx.fillRect(0, 0, CANVAS_W, y);
    ctx.fillRect(0, y + h, CANVAS_W, y);
  }
  ctx.drawImage(image, x, y, w, h);
}

type Images = Map<string, CanvasImageSource | null>;
type Drawn = Pick<Slide, 'text' | 'caption' | 'background' | 'media' | 'source'>;

/** What shows behind a slide's words: its media cue, as in its thumbnail, else the media its background is. */
const backgroundMedia = (bg: ThemeBackground, media?: string) => media ?? (bg.type === 'media' ? bg.mediaId : undefined);

/** The pictures a slide is drawn with: what's behind it, and its own if it was imported. */
const picturesOf = (theme: Theme, slide: Drawn) =>
  [backgroundMedia(slide.background ?? theme.background, slide.media), slide.source?.picture].filter((id): id is string => !!id);

function drawBackground(ctx: Ctx, bg: ThemeBackground, media: string | undefined, images: Images) {
  const mediaId = backgroundMedia(bg, media);
  if (mediaId) {
    const img = images.get(mediaId);
    if (img && isWhole(mediaId)) drawWhole(ctx, img, '#000');
    else if (img) drawCover(ctx, img);
  } else if (bg.type === 'color') {
    ctx.fillStyle = bg.color;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  } else if (bg.type === 'gradient') {
    // CSS linear-gradient(135deg, …) on a 16:9 box.
    const half = ((CANVAS_W + CANVAS_H) * Math.SQRT1_2) / 2;
    const [cx, cy, d] = [CANVAS_W / 2, CANVAS_H / 2, Math.SQRT1_2 * half];
    const g = ctx.createLinearGradient(cx - d, cy - d, cx + d, cy + d);
    g.addColorStop(0, bg.color);
    g.addColorStop(1, bg.color2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }
}

/** Waits for the fonts the slides use, so they're drawn in them rather than a fallback. */
export async function loadFonts(themes: Theme[]) {
  if (!document.fonts) return;
  // Bold and italic words too (src/richText.ts), in the faces they're drawn in.
  const wanted = new Set(
    themes.flatMap((t) => [
      fontOf(t, 40),
      fontOf(t, 40, 400),
      runFont(t, 40, t.fontWeight, { b: true, i: false }),
      runFont(t, 40, t.fontWeight, { b: false, i: true }),
      runFont(t, 40, t.fontWeight, { b: true, i: true }),
    ]),
  );
  await Promise.all([...wanted].map((f) => document.fonts.load(f).catch(() => [])));
}

/** Draws a slide, with its pictures (picturesOf) in `images`. */
function drawSlide(ctx: Ctx, theme: Theme, slide: Drawn, images: Images) {
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  drawBackground(ctx, slide.background ?? theme.background, slide.media, images);
  // An imported slide is its picture.
  const picture = slide.source && images.get(slide.source.picture);
  if (picture) drawCover(ctx, picture);
  else drawWords(ctx, theme, slide.text, slide.caption);
}

/** A slide's words and caption, in their boxes, on a 1920 × 1080 canvas. */
export function drawWords(ctx: Ctx, theme: Theme, text: string, caption?: string, scrolledMs?: number) {
  if (theme.captionBox) {
    drawText(ctx, theme, text, undefined, scrolledMs);
    if (caption) drawText(ctx, captionBoxTheme(theme, theme.captionBox), caption);
  } else drawText(ctx, theme, text, caption, scrolledMs);
}

/** Images of a presentation's slides, in the order they're shown, named "Title 01.jpg" and so on. */
export async function slideImages(
  s: Pick<AppState, 'presentations' | 'themes' | 'settings'>,
  presentationId: string,
  { format, width }: SlideImageOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<{ name: string; data: Uint8Array }[]> {
  const p = s.presentations[presentationId];
  if (!p) return [];
  const base = resolveTheme(s, p);
  const sequence = getSequence(p);
  const themes = sequence.map((e) => slideTheme(base, p, e.slide));
  await loadFonts(themes);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.round((width * CANVAS_H) / CANVAS_W);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas to draw on.');
  ctx.scale(width / CANVAS_W, width / CANVAS_W);
  const pictures = picturesInTurn(
    sequence.map((e, i) => picturesOf(themes[i], e.slide)),
    mediaImage,
  );
  const digits = Math.max(2, String(sequence.length).length);
  const title = safeFileName(p.title);
  const out: { name: string; data: Uint8Array }[] = [];
  for (const [i, entry] of sequence.entries()) {
    if (format === 'jpeg') {
      // JPEG has no transparency: a slide without a background is on black.
      ctx.fillStyle = '#000';
    }
    await pictures.ready(i);
    drawSlide(ctx, themes[i], entry.slide, pictures.images);
    pictures.done(i);
    if (format === 'jpeg') {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      ctx.globalCompositeOperation = 'source-over';
    }
    const blob = await canvasBlob(canvas, `image/${format}`, 0.92);
    if (!blob) throw new Error('A slide image could not be made.');
    out.push({
      name: `${title} ${String(i + 1).padStart(digits, '0')}.${format === 'jpeg' ? 'jpg' : 'png'}`,
      data: new Uint8Array(await blob.arrayBuffer()),
    });
    onProgress?.(i + 1, sequence.length);
  }
  return out;
}
