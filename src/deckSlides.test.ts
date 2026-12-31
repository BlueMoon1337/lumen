import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditableSlide } from './deck';
import { picturesFor, saveEditable } from './deckSlides';
import { clearHistory, installHistory, redo, runHistoryCommand, undo, useHistory } from './history';
import { useStore } from './store';

const drawn = vi.hoisted(() => ({ backgrounds: [] as string[], files: new Map<string, Blob>() }));
vi.mock('./media', async (original) => ({
  ...(await original<typeof import('./media')>()),
  getMediaBlob: async (id: string) => drawn.files.get(id),
  putMediaBlob: async (id: string, blob: Blob) => void drawn.files.set(id, blob),
}));
// A slide's picture takes a moment to draw.
vi.mock('./deckRender', async (original) => ({
  ...(await original<typeof import('./deckRender')>()),
  renderDeckSlide: async (_deck: unknown, slide: EditableSlide['slide']) => {
    await new Promise((done) => setTimeout(done, 5));
    drawn.backgrounds.push(slide.background?.kind === 'solid' ? slide.background.color : 'none');
    return new Blob(['picture']);
  },
}));

installHistory();

const s = () => useStore.getState();
const on = (color: string): EditableSlide => ({
  width: 1920,
  height: 1080,
  slide: { background: { kind: 'solid', color }, elements: [], text: '', notes: '', hidden: false },
});

describe('keeping changes to a PowerPoint slide', () => {
  let p = '';
  let slide = '';
  const background = async () => {
    const { model } = s().presentations[p].groups[0].slides[0].source!;
    const kept = model && (JSON.parse(await drawn.files.get(model)!.text()) as EditableSlide);
    return kept && kept.slide.background?.kind === 'solid' ? kept.slide.background.color : 'as imported';
  };
  beforeEach(() => {
    p = s().createPresentation({ title: 'Retreat' }, '[Slide]\na');
    slide = s().presentations[p].groups[0].slides[0].id;
    s().updateSlide(p, slide, { text: '', source: { picture: 'pic1', text: 'WELCOME', number: 1 } });
    clearHistory();
    drawn.backgrounds.length = 0;
  });

  it('makes each change a step of its own, however quickly they follow', async () => {
    await Promise.all([saveEditable(p, slide, on('red')), saveEditable(p, slide, on('green'))]);
    expect(drawn.backgrounds).toEqual(['red', 'green']);
    undo();
    expect(await background()).toBe('red');
    undo();
    expect(await background()).toBe('as imported');
    expect(useHistory.getState().undo).toBeNull();
  });

  it('draws only the newest of the colors gone through while picking one, as one step', async () => {
    const colors = Array.from({ length: 30 }, (_, i) => `rgb(${i}, 0, 0)`);
    const saves = colors.slice(0, 10).map((c) => saveEditable(p, slide, on(c), 'fill 0'));
    await saves[9];
    for (const c of colors.slice(10)) saves.push(saveEditable(p, slide, on(c), 'fill 0'));
    await Promise.all(saves);
    expect(drawn.backgrounds).toEqual(['rgb(9, 0, 0)', 'rgb(29, 0, 0)']);
    expect(await background()).toBe('rgb(29, 0, 0)');
    // Another control's change is a step of its own.
    await saveEditable(p, slide, on('blue'), 'line 0');
    undo();
    expect(await background()).toBe('rgb(29, 0, 0)');
    undo();
    expect(await background()).toBe('as imported');
    redo();
    expect(await background()).toBe('rgb(29, 0, 0)');
  });

  it('undoes a change that’s still being kept, not the one before it', async () => {
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('document', { activeElement: null });
    const song = s().createPresentation({ title: 'Song' }, '[Verse 1]\nb');
    clearHistory();
    s().updatePresentation(song, { title: 'Renamed' });
    const saved = saveEditable(p, slide, on('red'));
    expect(useHistory.getState().undo).toBe('Edit Slide');
    runHistoryCommand('undo');
    await saved;
    await vi.waitFor(() => expect(useHistory.getState()).toEqual({ undo: 'Rename', redo: 'Edit Slide' }));
    expect(await background()).toBe('as imported');
    expect(s().presentations[song].title).toBe('Renamed');
    vi.unstubAllGlobals();
  });
});

describe('the pictures of slides being edited', () => {
  /** What's decoded: a picture says its file's words, and is as large as a big photo. */
  class Photo {
    width = 4000;
    height = 3000;
    close = vi.fn(() => (this.width = this.height = 0));
    constructor(readonly words: string) {}
  }
  const opened: Photo[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('ImageBitmap', Photo);
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
      opened.push(new Photo(`${blob.type} ${await blob.text()}`));
      return opened.at(-1);
    });
    const photos = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`ppt/media/photo${i}.jpg`, strToU8(`photo ${i}`)]));
    const file = zipSync({ 'ppt/presentation.xml': strToU8('<p:presentation/>'), ...photos });
    drawn.files.set('retreat', new Blob([file as BlobPart]));
    drawn.files.set('sunrise', new Blob(['sunrise'], { type: 'image/png' }));
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    opened.length = 0;
  });
  const slideWith = (image: string) => ({ ...on('red').slide, background: { kind: 'image' as const, image } });
  const open = () => opened.filter((p) => p.width).map((p) => p.words);

  it('are read from the presentation’s file one by one, or from what’s stored in Lumen', async () => {
    const photo = await picturesFor('retreat', slideWith('ppt/media/photo2.jpg'));
    const own = await picturesFor('retreat', slideWith('media:sunrise'));
    const none = await picturesFor('retreat', slideWith('ppt/media/gone.jpg'));
    expect(open()).toEqual(['image/jpeg photo 2', 'image/png sunrise']);
    expect(photo.images.get('ppt/media/photo2.jpg')).toBe(opened[0]);
    expect(own.images.get('media:sunrise')).toBe(opened[1]);
    expect(none.images.get('ppt/media/gone.jpg')).toBeNull();
    for (const p of [photo, own, none]) p.done();
  });

  it('are let go of, but for the last few, when going through slides', async () => {
    let shown = await picturesFor('retreat', slideWith('ppt/media/photo0.jpg'));
    for (let i = 1; i < 9; i++) {
      const next = await picturesFor('retreat', slideWith(`ppt/media/photo${i}.jpg`));
      shown.done();
      shown = next;
    }
    // Four take 192 MB.
    await vi.advanceTimersByTimeAsync(0);
    expect(open()).toEqual([5, 6, 7, 8].map((i) => `image/jpeg photo ${i}`));
    // The last one's still in the editor, however long.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(open()).toHaveLength(4);
    shown.done();
    shown.done();
    await vi.advanceTimersByTimeAsync(14_000);
    expect(open()).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(open()).toEqual([]);
    // As is the file: it's read again the next time.
    drawn.files.set('retreat', new Blob([zipSync({ 'ppt/presentation.xml': strToU8('<p:presentation/>') }) as BlobPart]));
    const { images, done } = await picturesFor('retreat', slideWith('ppt/media/photo8.jpg'));
    expect(images.get('ppt/media/photo8.jpg')).toBeNull();
    done();
  });

  it('are let go of too once an edited slide is kept', async () => {
    const p = s().createPresentation({ title: 'Retreat' }, '[Slide]\na');
    const slide = s().presentations[p].groups[0].slides[0].id;
    s().updateSlide(p, slide, { text: '', source: { picture: 'pic1', text: 'WELCOME', number: 1, file: 'retreat' } });
    const saved = saveEditable(p, slide, { ...on('red'), slide: slideWith('ppt/media/photo3.jpg') });
    await vi.advanceTimersByTimeAsync(100);
    await saved;
    expect(open()).toEqual(['image/jpeg photo 3']);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(open()).toEqual([]);
  });
});
