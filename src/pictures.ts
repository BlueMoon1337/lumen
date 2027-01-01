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
 * Where a photo (JPEG) notes how it's to be turned to stand upright, from 1 (as it is) to 8, or null
 * if it doesn't: a camera, or a phone held upright, keeps what it saw lying on its side, with a note
 * ("Orientation", in its EXIF data) for whoever shows it.
 */
function turnNote(photo: Uint8Array): { turn: number; at: number; little: boolean } | null {
  const view = new DataView(photo.buffer, photo.byteOffset, photo.byteLength);
  const end = photo.length;
  if (end < 4 || view.getUint16(0) !== 0xffd8) return null;
  // Its parts, each with a mark and its length, until the picture itself.
  for (let i = 2; i + 4 <= end && photo[i] === 0xff && photo[i + 1] !== 0xda; i += 2 + view.getUint16(i + 2)) {
    const exif = photo[i + 1] === 0xe1 && i + 18 <= end && view.getUint32(i + 4) === 0x45786966;
    if (!exif) continue;
    const start = i + 10;
    const little = view.getUint16(start) === 0x4949;
    const list = start + view.getUint32(start + 4, little);
    const count = list + 2 <= end ? view.getUint16(list, little) : 0;
    for (let at = list + 2; at < list + 2 + count * 12 && at + 12 <= end; at += 12)
      if (view.getUint16(at, little) === 0x112) return { turn: view.getUint16(at + 8, little), at: at + 8, little };
    return null;
  }
  return null;
}

/**
 * A picture out of a PowerPoint file, which shows a photo as its camera kept it, whatever its note
 * says (PowerPoint turns the picture on the slide instead): without the note, which the web view
 * would go by, and turn the photo twice. It's changed in place.
 */
export function withoutTurn(picture: Uint8Array): Uint8Array {
  const note = turnNote(picture);
  if (note) new DataView(picture.buffer, picture.byteOffset).setUint16(note.at, 1, note.little);
  return picture;
}

/** Whether the web view has to be asked with an <img> for a photo upright: Safari's other way leaves it lying before 16.4 (which has the first OffscreenCanvas, too). */
const needsTurning = async (blob: Blob) =>
  typeof OffscreenCanvas === 'undefined' && (turnNote(new Uint8Array(await blob.slice(0, 1 << 18).arrayBuffer()))?.turn ?? 1) !== 1;

/**
 * A picture ready to draw, or null if it can't be (PICT, say). An SVG, and a format the web view
 * only knows in a page (TIFF, on a Mac), is decoded by an <img>.
 */
export async function decodeImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement | null> {
  if (blob.type !== 'image/svg+xml')
    try {
      if (!(await needsTurning(blob))) return await createImageBitmap(blob);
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

/** Frees a canvas's memory now too (one as large as the screen takes 8 MB). It's empty after. */
export const releaseCanvas = (canvas: HTMLCanvasElement) => {
  canvas.width = canvas.height = 0;
};

/** Whether any of a picture is see-through, from a small copy of it. */
export function seeThrough(image: CanvasImageSource): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(image, 0, 0, 256, 256);
  const { data } = ctx.getImageData(0, 0, 256, 256);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 250) return true;
  return false;
}

/** What a decoded picture takes in memory, in bytes: four for each of its dots. */
const memoryOf = (image: Picture | null) => {
  const { width, height } = (image ?? { width: 0, height: 0 }) as { width: number; height: number };
  return width * height * 4;
};

/**
 * Decoded pictures shared by what draws with them. Those in use stay, and of the rest the ones used
 * last, as the next slide often has them too: `most` bytes in all. A photo takes some 50 MB decoded,
 * and a presentation can have a hundred.
 */
export function pictureShelf(most: number, release = releaseImage) {
  interface Kept {
    image: Promise<Picture | null>;
    memory: number;
    users: number;
  }
  /** By key, the one used last at the end. */
  const kept = new Map<string, Kept>();
  /** Lets go of those out of use: the ones used longest ago, until the rest take no more than `limit`. */
  const letGo = (limit: number) => {
    let memory = [...kept.values()].reduce((sum, k) => sum + k.memory, 0);
    for (const [key, k] of [...kept]) {
      if (memory <= limit) return;
      if (k.users) continue;
      kept.delete(key);
      memory -= k.memory;
      void k.image.then(release, () => {});
    }
  };
  return {
    /** The picture kept under `key`, decoded if it isn't there. It's in use until `done`. */
    take(key: string, decode: () => Promise<Picture | null>): { image: Promise<Picture | null>; done: () => void } {
      let one = kept.get(key);
      if (!one) {
        const made: Kept = { image: decode(), memory: 0, users: 0 };
        made.image.then(
          (image) => {
            made.memory = memoryOf(image);
            letGo(most);
          },
          // One that couldn't be read is tried again next time, not remembered as failed.
          () => kept.get(key) === made && kept.delete(key),
        );
        one = made;
      }
      kept.delete(key);
      kept.set(key, one);
      const taken = one;
      taken.users++;
      return {
        image: taken.image,
        done: () => {
          taken.users--;
          letGo(most);
        },
      };
    },
    /** Lets go of all that aren't in use. */
    clear: () => letGo(0),
  };
}

/**
 * The pictures for drawing slides one after another, `used` naming each slide's: a picture is
 * decoded for the first slide with it and let go after the last. A photo takes some 50 MB decoded,
 * so a presentation of a hundred of them would run out of memory with all of them open at once.
 */
export function picturesInTurn(used: string[][], load: (key: string) => Promise<Picture | null>, release = releaseImage) {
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
          release(images.get(k));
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

/** The same for a canvas made just for it, whose memory is freed after. */
export async function canvasFile(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  try {
    return await canvasBlob(canvas, type, quality);
  } finally {
    releaseCanvas(canvas);
  }
}
