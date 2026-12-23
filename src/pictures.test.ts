import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasBlob, picturesInTurn } from './pictures';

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
    const pictures = picturesInTurn([['emf'], ['emf']], async () => {
      tries++;
      return null;
    });
    await pictures.ready(0);
    pictures.done(0);
    await pictures.ready(1);
    expect(pictures.images.get('emf')).toBeNull();
    expect(tries).toBe(1);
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
