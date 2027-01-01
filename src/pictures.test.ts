import { gzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestCanvas, TestImageData } from './metafile/testCanvas';
import { i16, i32, old, wmf } from './metafile/testFiles';
import {
  canvasBlob,
  canvasFile,
  decodeImage,
  decodePicture,
  picturesInTurn,
  pictureShelf,
  releaseImage,
  withoutTurn,
  type Drawing,
} from './pictures';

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

describe('pictures shared by the slides being edited', () => {
  /** Pictures of 100 × 100 dots, which take 40,000 bytes each, on a shelf for three of them. */
  const shelf = () => {
    const [decoded, freed]: string[][] = [[], []];
    const kept = pictureShelf(120_000, (p) => void freed.push((p as unknown as { name: string }).name));
    const take = (name: string) =>
      kept.take(name, async () => {
        decoded.push(name);
        return { name, width: 100, height: 100 } as unknown as CanvasImageSource;
      });
    return { ...kept, decoded, freed, take };
  };
  const settle = () => new Promise((done) => setTimeout(done));

  it('are decoded once while they’re kept', async () => {
    const s = shelf();
    const [one, again] = [s.take('a'), s.take('a')];
    expect(await one.image).toBe(await again.image);
    one.done();
    again.done();
    expect(await s.take('a').image).toEqual({ name: 'a', width: 100, height: 100 });
    expect(s.decoded).toEqual(['a']);
  });

  it('go once there’s no more room, the ones used longest ago first', async () => {
    const s = shelf();
    for (const name of ['a', 'b', 'c', 'a', 'd', 'e']) {
      const { image, done } = s.take(name);
      await image;
      done();
    }
    await settle();
    expect(s.freed).toEqual(['b', 'c']);
    // One that went is decoded again.
    await s.take('b').image;
    expect(s.decoded).toEqual(['a', 'b', 'c', 'd', 'e', 'b']);
  });

  it('stay as long as a slide is drawn with them, however large they are', async () => {
    const s = shelf();
    const slide = ['a', 'b', 'c', 'd', 'e'].map(s.take);
    await Promise.all(slide.map((p) => p.image));
    await settle();
    s.clear();
    await settle();
    expect(s.freed).toEqual([]);
    // The next slide has two of them, and takes those before the first lets go.
    const next = ['d', 'a'].map(s.take);
    for (const p of slide) p.done();
    await settle();
    expect(s.freed).toEqual(['b', 'c']);
    for (const p of next) p.done();
    s.clear();
    await settle();
    expect(s.freed.sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('that couldn’t be read are tried again, and ones nobody can read aren’t', async () => {
    const s = pictureShelf(1000);
    let tries = 0;
    const failing = () => Promise.reject(new Error(`try ${++tries}`));
    await expect(s.take('gone', failing).image).rejects.toThrow('try 1');
    await expect(s.take('gone', failing).image).rejects.toThrow('try 2');
    const none = async () => (tries++, null);
    expect(await s.take('pict', none).image).toBeNull();
    expect(await s.take('pict', none).image).toBeNull();
    expect(tries).toBe(3);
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

describe('a phone’s photo, lying on its side with a note to turn it', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A JPEG as far as its EXIF data, which has the note third of four: as an iPhone (MM) or a Windows program (II) writes it. */
  const photo = (turn: number, order: 'II' | 'MM' = 'MM') => {
    const little = order === 'II';
    const u16 = (n: number, le = little) => (le ? [n & 255, n >> 8] : [n >> 8, n & 255]);
    const u32 = (n: number) => (little ? [...u16(n), 0, 0] : [0, 0, ...u16(n)]);
    const entry = (tag: number, value: number) => [...u16(tag), ...u16(3), ...u32(1), ...u16(value), 0, 0];
    const list = [...u16(4), ...entry(0x10f, 9), ...entry(0x110, 9), ...entry(0x112, turn), ...entry(0x128, 2), ...u32(0)];
    const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...[...order].map((c) => c.charCodeAt(0)), ...u16(42), ...u32(8), ...list];
    const jfif = [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
    return new Uint8Array([0xff, 0xd8, ...jfif, 0xff, 0xe1, ...u16(exif.length + 2, false), ...exif, 0xff, 0xda, 0, 2, 1, 2, 3]);
  };

  it('is as the camera kept it in a PowerPoint file, which turns the picture itself', () => {
    for (const order of ['II', 'MM'] as const) expect(withoutTurn(photo(6, order))).toEqual(photo(1, order));
    // In a file whose pictures are parts of one stretch of memory.
    const whole = new Uint8Array([9, 9, 9, ...photo(3)]);
    expect(withoutTurn(whole.subarray(3))).toEqual(photo(1));
    expect([...whole.subarray(0, 3)]).toEqual([9, 9, 9]);
  });

  it('is left alone when it says nothing of it, is cut short, or is no photo', () => {
    const plain = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xda, 0, 2, 1, 0x12, 3]);
    for (const bytes of [plain, new Uint8Array(0), new Uint8Array(300).fill(0xff), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])])
      expect(withoutTurn(bytes.slice())).toEqual(bytes);
    const turned = photo(6);
    for (let length = 0; length < turned.length; length++) {
      const cut = turned.slice(0, length);
      expect(withoutTurn(cut.slice()).length).toBe(length);
    }
  });

  it('stands upright in an older Safari too, whose quicker way to read a picture leaves it lying', async () => {
    const lying = { lying: true };
    vi.stubGlobal('createImageBitmap', async () => lying);
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        decode = async () => {};
      },
    );
    const blob = (turn: number) => new Blob([photo(turn) as BlobPart], { type: 'image/jpeg' });
    vi.stubGlobal('OffscreenCanvas', undefined);
    expect(await decodeImage(blob(6))).toBeInstanceOf(Image);
    expect(await decodeImage(blob(1))).toBe(lying);
    // From Safari 16.4 on, and in Chromium, it turns it as well.
    vi.stubGlobal('OffscreenCanvas', class {});
    expect(await decodeImage(blob(6))).toBe(lying);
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

  it('is emptied after, when it was made just for that', async () => {
    quietPage();
    const canvas = { width: 1920, height: 1080, toBlob: (done: (blob: Blob | null) => void) => done(new Blob(['picture'])) };
    const file = canvasFile(canvas as unknown as HTMLCanvasElement, 'image/jpeg');
    expect([canvas.width, canvas.height]).toEqual([1920, 1080]);
    expect((await file)?.size).toBe(7);
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
  });

  it('that can’t be made is said to be missing, and stops asking for frames', async () => {
    const page = quietPage();
    const canvas = { toBlob: (done: (blob: null) => void) => done(null) } as unknown as HTMLCanvasElement;
    expect(await canvasBlob(canvas, 'image/png')).toBeNull();
    page.frame();
    expect(page.waiting()).toBe(0);
  });
});
