import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeckText, EditableSlide } from './deck';

// The web view's storage, which node doesn't have, before the store looks for it.
const saved = vi.hoisted(() => {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  });
  return map;
});
// A PowerPoint slide's model is a stored file, which needs a browser: this one is.
const deck = vi.hoisted(() => ({ editable: null as unknown, saved: [] as unknown[] }));
vi.mock('./deckSlides', async (original) => ({
  ...(await original<typeof import('./deckSlides')>()),
  loadEditable: () => Promise.resolve(deck.editable),
  saveEditable: (...args: unknown[]) => Promise.resolve(void deck.saved.push(args)),
}));

const { newShapeText } = await import('./deckEdit');
const { presentationToText } = await import('./lyrics');
const { useStore } = await import('./store');
const { endTyping, keepTyping, resumeTyping, saveTyping, savesTyping } = await import('./typing');

const song = () => {
  const id = useStore.getState().createPresentation({ title: 'Song' });
  useStore.getState().setPresentationText(id, '[Verse]\nOne\n\nTwo\n\n[Chorus]\nThree');
  return useStore.getState().presentations[id];
};
const words = (id: string) => presentationToText(useStore.getState().presentations[id]);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  saved.delete('lumen-typing');
});

describe('words being typed when Lumen closes', () => {
  it('are on their slide when it opens again', async () => {
    const p = song();
    const slide = p.groups[0].slides[1].id;
    keepTyping({ field: 'slide', presentation: p.id, slide, before: 'Two', text: 'Two f' });
    keepTyping({ field: 'slide', presentation: p.id, slide, before: 'Two', text: 'Two for joy' });
    expect(words(p.id)).toContain('Two\n');
    await resumeTyping();
    expect(words(p.id)).toBe('[Verse]\nOne\n\nTwo for joy\n\n[Chorus]\nThree');
    // Once.
    useStore.getState().updateSlide(p.id, slide, { text: 'Two' });
    await resumeTyping();
    expect(words(p.id)).not.toContain('joy');
  });

  it('are in the song, typed in Reflow', async () => {
    const p = song();
    keepTyping({ field: 'reflow', presentation: p.id, before: words(p.id), text: '[Verse]\nOne\n\nTwo\n\nAnd more\n\n[Chorus]\nThree' });
    await resumeTyping();
    expect(useStore.getState().presentations[p.id].groups[0].slides.map((s) => s.text)).toEqual(['One', 'Two', 'And more']);
  });

  it.each([undefined, true])('are in their PowerPoint text box, or the shape that had none (seen through: %s)', async (transparent) => {
    deck.saved = [];
    const p = song();
    const slide = p.groups[0].slides[0].id;
    const box = { kind: 'shape', x: 0, y: 0, w: 100, h: 50, rotation: 0, preset: 'rect' };
    const elements = [{ ...box, text: undefined }];
    const slideOf = { background: null, elements, text: '', notes: '', hidden: false };
    const editable = { width: 1920, height: 1080, transparent, slide: slideOf };
    deck.editable = editable as unknown as EditableSlide;
    const empty = newShapeText(editable as never, elements[0] as never);
    const typed = { ...empty, paragraphs: [{ ...empty.paragraphs[0], runs: [{ text: 'Hello' }] }] } as unknown as DeckText;
    keepTyping({ field: 'shape', presentation: p.id, slide, shape: 0, before: JSON.stringify(empty), text: typed });
    await resumeTyping();
    expect(deck.saved).toHaveLength(1);
    expect(deck.saved[0]).toMatchObject([
      p.id,
      slide,
      { slide: { elements: [{ preset: 'rect', text: JSON.parse(JSON.stringify(typed)) }] } },
    ]);
    // The box has other words now.
    keepTyping({ field: 'shape', presentation: p.id, slide, shape: 0, before: JSON.stringify(typed), text: empty });
    await resumeTyping();
    expect(deck.saved).toHaveLength(1);
  });

  it('are left out once they’re in the library, or Escape took them back', async () => {
    const p = song();
    const slide = p.groups[0].slides[0].id;
    const typing = { field: 'slide', presentation: p.id, slide, before: 'One', text: 'One more' } as const;
    // Typed and saved; Lumen quits while the library may not be written yet.
    keepTyping(typing);
    useStore.getState().updateSlide(p.id, slide, { text: 'One more' });
    endTyping();
    expect(saved.has('lumen-typing')).toBe(true);
    // It was: the slide's words aren't those before the typing any more.
    useStore.getState().updateSlide(p.id, slide, { text: 'Changed since' });
    await resumeTyping();
    expect(words(p.id)).toContain('Changed since');
    // Undone, it stays undone.
    keepTyping(typing);
    endTyping();
    vi.advanceTimersByTime(2000);
    expect(saved.has('lumen-typing')).toBe(false);
    // Typing again right away keeps the newer words.
    keepTyping(typing);
    endTyping();
    keepTyping({ ...typing, text: 'One more time' });
    vi.advanceTimersByTime(2000);
    expect(saved.get('lumen-typing')).toContain('One more time');
    endTyping(true);
    expect(saved.has('lumen-typing')).toBe(false);
  });

  it('are left out if their song is gone, or everything was erased', async () => {
    const p = song();
    const slide = p.groups[0].slides[0].id;
    keepTyping({ field: 'slide', presentation: p.id, slide, before: 'One', text: 'One more' });
    useStore.getState().deletePresentation(p.id);
    await resumeTyping();
    expect(useStore.getState().presentations[p.id]).toBeUndefined();
    keepTyping({ field: 'slide', presentation: p.id, slide, before: 'One', text: 'One more' });
    useStore.persist.clearStorage();
    expect(saved.has('lumen-typing')).toBe(false);
  });
});

describe('words being typed when something is exported', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A field with the focus. */
  const focused = (kind: string) => {
    const field = { blur: vi.fn(), matches: (kinds: string) => kinds.split(', ').includes(kind) };
    vi.stubGlobal('document', { activeElement: field });
    return field;
  };

  it('are saved by the open editor, which keeps the focus', async () => {
    const field = focused('textarea');
    const save = vi.fn();
    const close = savesTyping(field as unknown as Element, save);
    await saveTyping();
    expect(save).toHaveBeenCalledTimes(1);
    expect(field.blur).not.toHaveBeenCalled();
    // One opened in its place (another slide's) stays when the first closes.
    const other = vi.fn();
    const closeOther = savesTyping(field as unknown as Element, other);
    close();
    await saveTyping();
    closeOther();
    await saveTyping();
    expect([save, other].map((f) => f.mock.calls.length)).toEqual([1, 1]);
  });

  it('are saved by leaving any other field, as a click on a menu does', async () => {
    const name = focused('input');
    await saveTyping();
    expect(name.blur).toHaveBeenCalledTimes(1);
    const button = focused('button');
    await saveTyping();
    expect(button.blur).not.toHaveBeenCalled();
  });
});
