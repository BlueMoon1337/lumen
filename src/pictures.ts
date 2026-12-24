/** Pictures decoded for drawing on a canvas: slide exports, the capture, PowerPoint slides. */

/** A picture made of shapes rather than dots, which is drawn at the size it's shown (src/metafile). */
export interface Drawing {
  /** Its natural size. */
  width: number;
  height: number;
  /** It, drawn for this many dots. */
  at(width: number, height: number): CanvasImageSource;
  /** Lets go of what it's drawn. */
  close(): void;
}

export type Picture = CanvasImageSource | Drawing;

/**
 * A picture ready to draw, or null if it can't be (PICT, say). An SVG, and a format the web view
 * only knows in a page (TIFF, on a Mac), is decoded by an <img>.
 */
export async function decodeImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  if (blob.type !== 'image/svg+xml')
    try {
      return await createImageBitmap(blob);
    } catch {
      // Tried as an <img>, below.
    }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    return null;
  } finally {
    // The decoded picture stays drawable; only the blob's address goes.
    URL.revokeObjectURL(url);
  }
}

/**
 * As `decodeImage`, and the clip art of old Windows programs (WMF, EMF) too. PowerPoint slides are
 * drawn with these. It's told by what's in the file, which old presentations don't always name right.
 */
export async function decodePicture(blob: Blob): Promise<ImageBitmap | HTMLImageElement | Drawing | null> {
  const image = await decodeImage(blob);
  if (image) return image;
  try {
    const { readMetafile } = await import('./metafile');
    return await readMetafile(new Uint8Array(await blob.arrayBuffer()), decodeImage);
  } catch {
    return null;
  }
}

/**
 * The same picture as pixels, for drawing frame after frame: an <img> of an SVG is drawn from its
 * shapes every time. Sharp enough to fill `width` × `height`.
 */
export function asPixels(image: ImageBitmap | HTMLImageElement, width: number, height: number): ImageBitmap | HTMLCanvasElement {
  if (!(image instanceof HTMLImageElement)) return image;
  const [w, h] = [image.naturalWidth || width, image.naturalHeight || height];
  const scale = Math.max(width / w, height / h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Frees a decoded picture's memory now, rather than when the browser gets round to it. */
export const releaseImage = (image: Picture | null | undefined) => {
  if (!image) return;
  if ('at' in image || (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap)) image.close();
};

/**
 * The pictures for drawing slides one after another, `used` naming each slide's: a picture is
 * decoded for the first slide with it and let go after the last. A photo takes some 50 MB decoded,
 * so a presentation of a hundred of them would run out of memory with all of them open at once.
 */
export function picturesInTurn(used: string[][], load: (key: string) => Promise<Picture | null>) {
  const images = new Map<string, Picture | null>();
  const last = new Map<string, number>();
  used.forEach((keys, i) => keys.forEach((k) => last.set(k, i)));
  return {
    images,
    /** Decodes the pictures slide `i` needs. */
    ready: async (i: number) => {
      const wanted = [...new Set(used[i])].filter((k) => !images.has(k));
      await Promise.all(wanted.map(async (k) => images.set(k, await load(k))));
    },
    /** Slide `i` is drawn: lets go of the pictures no slide after it has. */
    done: (i: number) => {
      for (const k of new Set(used[i]))
        if (last.get(k) === i) {
          releaseImage(images.get(k));
          images.delete(k);
        }
    },
  };
}

/**
 * A canvas as a picture file. Chromium (Lumen on Windows) makes it bit by bit in the time left over
 * after a frame, and with nothing on the page changing there may be no frame for seconds. So frames
 * are asked for until it's made.
 */
export function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    let made = false;
    const frame = () => {
      if (!made) requestAnimationFrame(frame);
    };
    canvas.toBlob(
      (blob) => {
        made = true;
        resolve(blob);
      },
      type,
      quality,
    );
    frame();
  });
}
