import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditableSlide } from './deck';
import { saveEditable } from './deckSlides';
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
