import { describe, expect, it } from 'vitest';
import { picturesInTurn } from './pictures';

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
