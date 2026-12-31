/**
 * Draws the clip art of old Windows programs, which no web view can: WMF and EMF pictures, and
 * their packed kinds (WMZ, EMZ). They're lists of drawing commands rather than dots, so they're
 * drawn at the size they're shown, as sharp as the text around them. Office also keeps the picture
 * of an embedded Excel sheet or equation in one.
 */
import { gunzipSync } from 'fflate';
import { releaseCanvas, type Drawing } from '../pictures';
import { isEmf, openEmf } from './emf';
import type { Box } from './geometry';
import { Pictures, type Decoded, type Inner } from './pictures';
import { newCanvas, Surface } from './surface';
import { isWmf, openWmf, type Metafile } from './wmf';

/** The most dots across or down: more than a slide's own. */
const MOST = 2560;
/** The most a packed file may unpack to. */
const MOST_BYTES = 200_000_000;
/** How many sizes of a drawing to keep: a slide can have it more than once. */
const SIZES = 3;

/** A packed file's bytes: null if it's damaged, or far too large. */
function unpacked(bytes: Uint8Array): Uint8Array | null {
  try {
    // The size it unpacks to is at its end.
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(bytes.length - 4, true);
    return size > MOST_BYTES ? null : gunzipSync(bytes);
  } catch {
    return null;
  }
}

function open(file: Uint8Array): Metafile | null {
  const bytes = file[0] === 0x1f && file[1] === 0x8b ? unpacked(file) : file;
  if (!bytes) return null;
  if (isEmf(bytes)) return openEmf(bytes);
  if (!isWmf(bytes)) return null;
  const wmf = openWmf(bytes);
  // The same drawing in the newer kind, if it's there: it says more.
  return (wmf?.emf && isEmf(wmf.emf) && openEmf(wmf.emf)) || (wmf?.width ? wmf : null);
}

class MetafileDrawing implements Drawing, Inner {
  readonly width: number;
  readonly height: number;
  readonly box: Box;
  /** What it was drawn as last. */
  private drawn: HTMLCanvasElement[] = [];
  /** Whether it mixes what it draws with what's below, which takes drawing it on two backgrounds. */
  private mixes = false;

  constructor(
    private readonly file: Metafile,
    private readonly pictures: Pictures,
  ) {
    // A line has no height, and still can't be drawn on nothing.
    this.width = Math.max(1, file.width);
    this.height = Math.max(1, file.height);
    this.box = file.box;
  }

  private draw(width: number, height: number, background: string | null): HTMLCanvasElement | null {
    const canvas = newCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: !!background });
    if (!ctx) return null;
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, width, height);
    }
    const scale = Math.sqrt((width / this.width) * (height / this.height));
    const surface = new Surface(ctx, width, height, scale, !!background);
    this.file.play(surface, this.pictures);
    surface.finish();
    if (surface.useless) this.mixes = true;
    return surface.useless ? null : canvas;
  }

  at(width: number, height: number): HTMLCanvasElement {
    const shrink = Math.min(1, MOST / Math.max(width, height, 1));
    const [w, h] = [Math.max(1, Math.round(width * shrink)), Math.max(1, Math.round(height * shrink))];
    const kept = this.drawn.find((c) => c.width === w && c.height === h);
    if (kept) return kept;
    const canvas =
      (!this.mixes && this.draw(w, h, null)) || seenThrough(this.draw(w, h, '#ffffff'), this.draw(w, h, '#000000')) || newCanvas(1, 1);
    this.drawn = [...this.drawn, canvas].slice(-SIZES);
    return canvas;
  }

  close() {
    this.drawn.splice(0).forEach(releaseCanvas);
    this.pictures.close();
  }
}

/** One picture from the two of it on white and on black: what differs is how much shows through. */
function seenThrough(onWhite: HTMLCanvasElement | null, onBlack: HTMLCanvasElement | null): HTMLCanvasElement | null {
  const ctx = onWhite?.getContext('2d');
  const other = onBlack?.getContext('2d');
  if (!onWhite || !onBlack || !ctx || !other) return onWhite;
  const { width, height } = onWhite;
  const light = ctx.getImageData(0, 0, width, height);
  const [w, b] = [light.data, other.getImageData(0, 0, width, height).data];
  releaseCanvas(onBlack);
  for (let at = 0; at < w.length; at += 4) {
    const [r, g, blue] = [w[at] - b[at], w[at + 1] - b[at + 1], w[at + 2] - b[at + 2]];
    // Most dots are the same on both.
    if (!r && !g && !blue) continue;
    const least = Math.min(r, g, blue);
    // Where it doesn't show through evenly (a color laid over what's below, say), it's as on white: a slide's usual background.
    if (least < 0 || Math.max(r, g, blue) - least > 6) continue;
    const alpha = 255 - (r + g + blue) / 3;
    w[at + 3] = alpha;
    if (alpha > 0) for (let c = at; c < at + 3; c++) w[c] = (b[c] * 255) / alpha;
  }
  ctx.putImageData(light, 0, 0);
  return onWhite;
}

/** Whether a file is one of these, by how it starts: old presentations don't always name them right. */
export const isMetafile = (bytes: Uint8Array) => isWmf(bytes) || isEmf(bytes);

/** How deep a metafile can be inside of others. */
const DEEPEST = 3;

/**
 * Opens a WMF or EMF picture, packed or not: null if it isn't one, or is too damaged. `decode`
 * reads the PNGs and JPEGs that are kept whole inside of it.
 */
export async function readMetafile(
  bytes: Uint8Array,
  decode: (file: Blob) => Promise<Decoded | null>,
  deep = 0,
): Promise<MetafileDrawing | null> {
  const file = open(bytes);
  if (!file) return null;
  const files = new Map<number, Decoded | null>();
  const drawings = new Map<number, Inner>();
  for (const [at, inside] of file.files) {
    if (!isMetafile(inside)) files.set(at, await decode(new Blob([inside as BlobPart])));
    else if (deep < DEEPEST) {
      const drawing = await readMetafile(inside, decode, deep + 1);
      if (drawing) drawings.set(at, drawing);
    }
  }
  return new MetafileDrawing(file, new Pictures(files, drawings));
}
