import { gzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestCanvas, TestImageData } from './metafile/testCanvas';
import { i16, i32, old, wmf } from './metafile/testFiles';
import { canvasBlob, decodePicture, picturesInTurn, releaseImage, type Drawing } from './pictures';

describe('pictures for slides drawn one after another', () => {
  const picture = (name: string) => ({ name }) as unknown as CanvasImageSource;

  it('are decoded for the first slide with them, and let go after the last', async () => {
    const loaded: string[] = [];
    const slides = [['bg', 'a'], ['bg', 'b', 'b'], [], ['c'], ['b']];
    const pictures = picturesInTurn(slides, async (key) => {
      loaded.push(key);
      return picture(key);
    });
    const open: string[][] = [];
    for (const [i, keys] of slides.entries()) {
      await pictures.ready(i);
      for (const k of keys) expect(pictures.images.get(k)).toEqual({ name: k });
      open.push([...pictures.images.keys()]);
      pictures.done(i);
    }
    // Each was read once, though two slides share one, and only what's still to come stayed open.
    expect(loaded).toEqual(['bg', 'a', 'b', 'c']);
    expect(open).toEqual([['bg', 'a'], ['bg', 'b'], ['b'], ['b', 'c'], ['b']]);
    expect(pictures.images.size).toBe(0);
  });

  it('that can’t be read are left out, without trying again for each slide', async () => {
    let tries = 0;
    const pictures = picturesInTurn([['pict'], ['pict']], async () => {
      tries++;
      return null;
    });
    await pictures.ready(0);
    pictures.done(0);
    await pictures.ready(1);
    expect(pictures.images.get('pict')).toBeNull();
    expect(tries).toBe(1);
  });
});

describe('opening a picture for a slide', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Clip art of two inches by one: a red box over all of it. */
  const clipArt = wmf(
    [
      old(0x020b, ...i16(0, 0)),
      old(0x020c, ...i16(100, 200)),
      old(0x02fc, ...i16(0), ...[255, 0, 0, 0], ...i16(0)),
      old(0x02fa, ...i16(5, 0, 0), ...i32(0)),
      old(0x012d, ...i16(0)),
      old(0x012d, ...i16(1)),
      old(0x041b, ...i16(100, 200, 0, 0)),
    ],
    [0, 0, 200, 100, 100],
  );
  const blobOf = (bytes: Uint8Array, type = 'image/x-wmf') => new Blob([bytes as BlobPart], { type });

  it('that the web view knows is left to it', async () => {
    const bitmap = { width: 3, height: 2 };
    vi.stubGlobal('createImageBitmap', async () => bitmap);
    expect(await decodePicture(blobOf(clipArt, 'image/png'))).toBe(bitmap);
  });

  it('that’s clip art is drawn by Lumen, at the size it’s shown', async () => {
    vi.stubGlobal('document', { createElement: () => new TestCanvas() });
    vi.stubGlobal('ImageData', TestImageData);
    // Old presentations name some wrong, and there's a packed kind.
    for (const file of [blobOf(clipArt), blobOf(clipArt, 'image/png'), blobOf(gzipSync(clipArt), 'image/x-wmz')]) {
      const art = (await decodePicture(file)) as Drawing;
      expect([art.width, art.height]).toEqual([192, 96]);
      const large = art.at(1000, 500) as unknown as TestCanvas;
      expect([large.width, large.height, large.dot(999, 499)]).toEqual([1000, 500, [255, 0, 0, 255]]);
      releaseImage(art);
    }
  });

  it('that nothing can read is none', async () => {
    const rubbish = [new Uint8Array(0), new Uint8Array(3), new Uint8Array(4000).fill(7), Uint8Array.from([0x1f, 0x8b, 8, 0, 1, 2, 3])];
    for (const bytes of rubbish) expect(await decodePicture(blobOf(bytes))).toBeNull();
    // Or whose file is gone by now.
    const gone = blobOf(clipArt);
    gone.arrayBuffer = () => Promise.reject(new Error('Its file is gone.'));
    expect(await decodePicture(gone)).toBeNull();
  });

  it('is let go when it’s done with', async () => {
    class FakeBitmap {
      close = vi.fn();
    }
    vi.stubGlobal('ImageBitmap', FakeBitmap);
    const [bitmap, art, img] = [new FakeBitmap(), { at: () => {}, close: vi.fn() }, { close: vi.fn() }];
    for (const one of [bitmap, art, img, null]) releaseImage(one as unknown as Drawing | null);
    expect(bitmap.close).toHaveBeenCalledOnce();
    expect(art.close).toHaveBeenCalledOnce();
    // An <img> has nothing to let go of.
    expect(img.close).not.toHaveBeenCalled();
  });
});

describe('a canvas as a picture file', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A page where nothing changes: a frame comes only when it's asked for. */
  const quietPage = () => {
    let asked: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => asked.push(run));
    return {
      waiting: () => asked.length,
      frame: () => {
        const now = asked;
        asked = [];
        for (const run of now) run();
      },
    };
  };

  it('gets frames until it’s made, however many that takes, and none after', async () => {
    const page = quietPage();
    let made: (blob: Blob | null) => void = () => {};
    const toBlob = vi.fn((done: (blob: Blob | null) => void) => (made = done));
    const file = canvasBlob({ toBlob } as unknown as HTMLCanvasElement, 'image/jpeg', 0.9);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.9);
    // Chromium makes a part of it after each frame, so there has to be a next one every time.
    for (let i = 0; i < 12; i++) {
      expect(page.waiting()).toBe(1);
      page.frame();
    }
    const blob = new Blob(['picture']);
    made(blob);
    expect(await file).toBe(blob);
    page.frame();
    expect(page.waiting()).toBe(0);
  });

  it('that can’t be made is said to be missing, and stops asking for frames', async () => {
    const page = quietPage();
    const canvas = { toBlob: (done: (blob: null) => void) => done(null) } as unknown as HTMLCanvasElement;
    expect(await canvasBlob(canvas, 'image/png')).toBeNull();
    page.frame();
    expect(page.waiting()).toBe(0);
  });
});
