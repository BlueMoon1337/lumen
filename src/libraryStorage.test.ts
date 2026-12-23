import type { StorageValue } from 'zustand/middleware';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportLibrary, libraryFrom, libraryStorage, libraryText, oneByteJson, unreadLibraries, useStore, type LibraryData } from './store';
import { useNotices } from './notices';

// The store saves only where there's somewhere to save to when it's loaded.
vi.hoisted(() => {
  const kept = new Map<string, string>();
  globalThis.localStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  } as Storage;
});

/**
 * The web view's local storage, in memory. `room` is how many bytes it holds, counted as a Mac's web
 * view does: one a letter, or two for every letter of a text with one past ÿ in it.
 */
function stubStorage(room = Infinity) {
  const kept = new Map<string, string>();
  const bytes = (v: string) => v.length * (/[\u0100-\uffff]/.test(v) ? 2 : 1);
  let writes = 0;
  vi.stubGlobal(
    'localStorage',
    new Proxy(
      {
        getItem: (k: string) => kept.get(k) ?? null,
        setItem: (k: string, v: string) => {
          const others = [...kept].reduce((sum, [name, text]) => (name === k ? sum : sum + bytes(text)), 0);
          if (others + bytes(v) > room) throw new DOMException('Full', 'QuotaExceededError');
          writes++;
          kept.set(k, v);
        },
        removeItem: (k: string) => void kept.delete(k),
      },
      // Object.keys gives what's kept, as for the real one.
      {
        ownKeys: () => [...kept.keys()],
        getOwnPropertyDescriptor: (_t, k) =>
          kept.has(k as string) ? { configurable: true, enumerable: true, value: kept.get(k as string) } : undefined,
      },
    ),
  );
  return { kept, writes: () => writes };
}

const library = (title: string) => ({ state: { presentations: { p: { title } } } as unknown as LibraryData, version: 11 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useNotices.setState({ notices: [] });
});

describe('saving the library', () => {
  it('keeps the latest, and reads it back', () => {
    stubStorage();
    const storage = libraryStorage()!;
    storage.setItem('library', library('Amazing Grace'));
    storage.setItem('library', library('How Great'));
    expect(storage.getItem('library')).toEqual(library('How Great'));
  });

  it('saves nothing more once it’s erased, so a change while Lumen reloads can’t bring it back', () => {
    const { kept } = stubStorage();
    const storage = libraryStorage()!;
    storage.setItem('library', library('Amazing Grace'));
    storage.removeItem('library');
    storage.setItem('library', library('Amazing Grace, timer moved on'));
    expect(storage.getItem('library')).toBeNull();
    expect(kept.size).toBe(0);
  });

  it('saves a change at once, and those that keep coming together', async () => {
    vi.useFakeTimers();
    const { kept, writes } = stubStorage();
    const storage = libraryStorage()!;
    const title = () => (JSON.parse(kept.get('library') ?? 'null') as ReturnType<typeof library> | null)?.state.presentations.p.title;
    // Deleting a library's songs is one save, not one for each.
    for (let i = 0; i < 50; i++) storage.setItem('library', library(`Song ${i}`));
    await Promise.resolve();
    expect([title(), writes()]).toEqual(['Song 49', 1]);
    // Typing: two and a half times a second.
    for (let i = 0; i < 100; i++) {
      storage.setItem('library', library(`Typed ${i}`));
      vi.advanceTimersByTime(10);
    }
    expect(writes()).toBe(3);
    vi.advanceTimersByTime(400);
    expect([title(), writes()]).toEqual(['Typed 99', 4]);
    // After a pause, at once again.
    vi.advanceTimersByTime(5000);
    storage.setItem('library', library('Later'));
    await Promise.resolve();
    expect([title(), writes()]).toEqual(['Later', 5]);
  });

  it('saves what’s waiting when Lumen may be about to close', async () => {
    vi.useFakeTimers();
    const window = new EventTarget();
    vi.stubGlobal('window', window);
    const { kept } = stubStorage();
    const storage = libraryStorage()!;
    const saved = () => (JSON.parse(kept.get('library')!) as ReturnType<typeof library>).state.presentations.p.title;
    storage.setItem('library', library('First'));
    await Promise.resolve();
    for (const event of ['blur', 'pagehide', 'beforeunload', 'visibilitychange']) {
      storage.setItem('library', library(event));
      expect(saved()).not.toBe(event);
      window.dispatchEvent(new Event(event));
      expect(saved()).toBe(event);
    }
    // ⌘Q goes to the app, not the page; the ⌘ before it is seen. A letter being typed isn't a reason to.
    storage.setItem('library', library('Quitting'));
    window.dispatchEvent(new Event('keydown'));
    expect(saved()).not.toBe('Quitting');
    window.dispatchEvent(Object.assign(new Event('keydown'), { metaKey: true }));
    expect(saved()).toBe('Quitting');
  });

  it('keeps a library with a curly quote in it that wouldn’t fit at two bytes a letter', () => {
    const words = {
      state: { presentations: { p: { title: `${'Señor, '.repeat(100)}you’re “here” 🎵` } } } as unknown as LibraryData,
      version: 11,
    };
    const size = JSON.stringify(words).length;
    const { kept } = stubStorage(size * 1.2);
    const storage = libraryStorage()!;
    storage.setItem('library', words);
    expect(storage.getItem('library')).toEqual(words);
    expect(kept.get('library')).not.toMatch(/[\u0100-\uffff]/);
    expect(useNotices.getState().notices).toEqual([]);
  });

  it('says so once when it’s too big either way, tries again, and stops saying it when it fits', async () => {
    vi.useFakeTimers();
    const { kept } = stubStorage(1000);
    const storage = libraryStorage()!;
    const notices = () => useNotices.getState().notices.map((n) => n.text);
    storage.setItem('library', library('Fits'));
    await Promise.resolve();
    for (const length of [2000, 2001, 2002]) {
      storage.setItem('library', library('x'.repeat(length)));
      vi.advanceTimersByTime(3000);
    }
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toContain('too big to keep');
    // The last that fitted is still there.
    expect(JSON.parse(kept.get('library')!)).toEqual(library('Fits'));
    storage.setItem('library', library('Fits again'));
    vi.advanceTimersByTime(3000);
    expect(notices()).toEqual([]);
    expect(JSON.parse(kept.get('library')!)).toEqual(library('Fits again'));
  });
});

describe('the library’s text', () => {
  const value = (): StorageValue<LibraryData> => ({ state: exportLibrary(), version: 11 });

  it('is what JSON.stringify writes, edit after edit', () => {
    const kept = new WeakMap<object, string>();
    const check = () => expect(libraryText(value(), kept)).toBe(JSON.stringify(value()));
    const s = useStore.getState();
    check();
    const id = s.createPresentation({ title: 'Lanterns “low”', artist: undefined }, '[Verse 1]\nLanterns low\n\nHarbor lights');
    check();
    const slide = useStore.getState().presentations[id].groups[0].slides[0].id;
    s.updateSlide(id, slide, { style: { fontSize: 90, color: undefined } });
    check();
    s.updateSettings({ crossfadeSongs: true });
    s.addToPlaylist(id);
    check();
    s.deletePresentation(id);
    check();
    // Parts with nothing in them, and one that isn't there at all.
    const odd = { state: { presentations: {}, themes: undefined, media: null } as unknown as LibraryData, version: undefined };
    expect(JSON.parse(libraryText({ ...odd, version: 0 }, kept))).toEqual({ state: { presentations: {}, media: null }, version: 0 });
  });

  it('writes out again only what changed', () => {
    const kept = new WeakMap<object, string>();
    const s = useStore.getState();
    const id = s.createPresentation({ title: 'Harbor' }, 'Harbor lights');
    libraryText(value(), kept);
    const written: string[] = [];
    s.updatePresentation(id, { title: 'Harbor Lights' });
    const text = libraryText(value(), kept, (json) => (written.push(json), json));
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('Harbor Lights');
    expect(text).toBe(JSON.stringify(value()));
    s.deletePresentation(id);
  });

  it('can be written with letters of one byte, meaning the same', () => {
    const odd = {
      a: 'plain',
      b: 'Señor ÿ',
      c: '“You’re” — here…',
      d: '🎵 ♭ 主',
      e: 'a\\’b\n\u2028"’"',
      f: '\ud83c alone',
      '’key': [1, null, true],
    };
    const json = JSON.stringify(odd);
    const coded = oneByteJson(json);
    expect(coded).not.toMatch(/[\u0100-\uffff]/);
    expect(JSON.parse(coded)).toEqual(odd);
    const plain = JSON.stringify({ a: 'Señor' });
    expect(oneByteJson(plain)).toBe(plain);
  });
});

describe('a library Lumen can’t read', () => {
  /** Lumen starting, with this as its saved library. */
  const open = async (saved: string, others: Record<string, string> = {}) => {
    const { kept } = stubStorage();
    kept.set('lumen-library', saved);
    for (const [k, v] of Object.entries(others)) kept.set(k, v);
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = await import('./store');
    const { useNotices: notices } = await import('./notices');
    return { kept, store, notices: notices.getState().notices };
  };
  const damaged = '{"state":{"presentations":{"p":{"title":"Lanterns"';

  it('is put aside, with a notice, and what’s saved next goes beside it', async () => {
    const { kept, store, notices } = await open(damaged);
    expect(kept.get('lumen-unread')).toBe(damaged);
    expect(kept.has('lumen-library')).toBe(false);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: 'error' });
    expect(notices[0].text).toContain('couldn’t read its library');
    expect(Object.values(store.useStore.getState().presentations).map((p) => p.title)).toContain('Amazing Grace');
    store.useStore.getState().createPresentation({ title: 'Meanwhile' });
    store.useStore.persist.getOptions().storage!.getItem('lumen-library');
    expect(kept.get('lumen-library')).toContain('Meanwhile');
    expect(kept.get('lumen-unread')).toBe(damaged);
    expect(store.unreadLibraries()).toEqual(['lumen-unread']);
  });

  it('is kept beside one put aside before', async () => {
    const { kept } = await open(damaged, { 'lumen-unread': 'the first', 'lumen.libraryFiles': '{}' });
    expect(kept.get('lumen-unread')).toBe('the first');
    expect(kept.get('lumen-unread2')).toBe(damaged);
    expect(unreadLibraries()).toEqual(['lumen-unread', 'lumen-unread2']);
  });

  it('isn’t one that can be: it opens as it was', async () => {
    const id = useStore.getState().createPresentation({ title: 'Lanterns' });
    const { kept, store, notices } = await open(JSON.stringify({ state: exportLibrary(), version: 11 }));
    useStore.getState().deletePresentation(id);
    expect(store.useStore.getState().presentations[id].title).toBe('Lanterns');
    expect(notices).toEqual([]);
    expect(store.unreadLibraries()).toEqual([]);
    expect([...kept.keys()]).toEqual(['lumen-library']);
  });

  it('with one damaged song opens all the same, and songs from before soft returns were lines have them', async () => {
    const id = useStore.getState().createPresentation({ title: 'Lanterns' }, 'Lanterns low');
    const state = JSON.parse(JSON.stringify(exportLibrary())) as LibraryData;
    useStore.getState().deletePresentation(id);
    state.presentations[id].groups[0].slides[0].text = 'Lanterns\u2028low';
    const damagedId = Object.keys(state.presentations).find((k) => k !== id)!;
    state.presentations[damagedId].groups = 'odd' as never;
    const { store, notices } = await open(JSON.stringify({ state, version: 11 }));
    const now = store.useStore.getState().presentations;
    expect(now[id].groups[0].slides[0].text).toBe('Lanterns\nlow');
    expect(now[damagedId].groups).toBe('odd');
    expect(notices).toEqual([]);
  });

  it('can be restored from its file by a version that reads it, brought up to date', () => {
    const data = exportLibrary();
    expect(libraryFrom(JSON.stringify(data))).toEqual(JSON.parse(JSON.stringify(data)));
    expect(libraryFrom(JSON.stringify({ state: data, version: 11 }))).toEqual(JSON.parse(JSON.stringify(data)));
    // From before Lumen had the Copperplate theme and the PowerPoint & Keynote library.
    const old = {
      ...data,
      themes: data.themes.filter((t) => t.id !== 'theme-copperplate'),
      libraries: data.libraries.filter((l) => l.id !== 'slideshow'),
    };
    const read = libraryFrom(JSON.stringify({ state: old, version: 1 }))!;
    expect(read.themes.map((t) => t.id)).toContain('theme-copperplate');
    expect(read.libraries.length).toBeGreaterThanOrEqual(data.libraries.length);
    for (const no of [
      damaged,
      'null',
      '5',
      '"text"',
      '[]',
      '{}',
      '{"state":null,"version":11}',
      '{"state":{},"version":11}',
      JSON.stringify({ ...data, presentations: null }),
    ])
      expect(libraryFrom(no)).toBeNull();
  });
});
