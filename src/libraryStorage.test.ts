import { afterEach, describe, expect, it, vi } from 'vitest';
import { libraryStorage, type LibraryData } from './store';

/** The web view's local storage, in memory. */
function stubStorage() {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  });
  return kept;
}

const library = (title: string) => ({ state: { presentations: { p: { title } } } as unknown as LibraryData, version: 11 });

afterEach(() => vi.unstubAllGlobals());

describe('saving the library', () => {
  it('keeps the latest, and reads it back', () => {
    stubStorage();
    const storage = libraryStorage()!;
    storage.setItem('library', library('Amazing Grace'));
    storage.setItem('library', library('How Great'));
    expect(storage.getItem('library')).toEqual(library('How Great'));
  });

  it('saves nothing more once it’s erased, so a change while Lumen reloads can’t bring it back', () => {
    const kept = stubStorage();
    const storage = libraryStorage()!;
    storage.setItem('library', library('Amazing Grace'));
    storage.removeItem('library');
    storage.setItem('library', library('Amazing Grace, timer moved on'));
    expect(kept.size).toBe(0);
  });
});
