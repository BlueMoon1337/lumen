/** The pictures inside a metafile, each decoded once however often it's drawn. */
import { releaseImage } from '../pictures';
import type { Pixels } from './bitmap';
import type { Box } from './geometry';
import { canvasOf } from './surface';

/** A picture kept whole in the file (a PNG or JPEG), which the web view has decoded. */
export type Decoded = ImageBitmap | HTMLImageElement;

/** A metafile inside of another one. */
export interface Inner {
  box: Box;
  at(width: number, height: number): HTMLCanvasElement;
  close(): void;
}

/** How many dots of them to keep: some 100 MB. The rest are decoded every time. */
const KEEP = 25_000_000;

export class Pictures {
  private readonly dots = new Map<number, Pixels | null>();
  private readonly canvases = new WeakMap<Pixels, HTMLCanvasElement>();
  private kept = 0;

  /** `files` has the PNGs and JPEGs, decoded already, and `drawings` other metafiles: by where they are in this one, as everything here. */
  constructor(
    readonly files: ReadonlyMap<number, Decoded | null> = new Map(),
    readonly drawings: ReadonlyMap<number, Inner> = new Map(),
  ) {}

  /** Lets go of them all. */
  close() {
    this.files.forEach(releaseImage);
    this.drawings.forEach((drawing) => drawing.close());
    this.dots.clear();
  }

  at(where: number, read: () => Pixels | null): Pixels | null {
    let pixels = this.dots.get(where);
    if (pixels === undefined) {
      pixels = read();
      const size = pixels ? pixels.width * pixels.height : 0;
      if (this.kept + size <= KEEP) {
        this.kept += size;
        this.dots.set(where, pixels);
      }
    }
    return pixels;
  }

  /** Ready to draw. */
  readonly ready = (pixels: Pixels): HTMLCanvasElement => {
    let canvas = this.canvases.get(pixels);
    if (!canvas) this.canvases.set(pixels, (canvas = canvasOf(pixels)));
    return canvas;
  };
}
