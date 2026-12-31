import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetLibraryFiles, plannedFiles, startLibraryFiles, syncLibraryFiles } from './libraryFiles';
import { useStore } from './store';
import type { MediaItem, Presentation, Theme } from './types';

const pres = (id: string, title: string, category = 'song'): Presentation =>
  ({ id, title, category, groups: [], arrangement: [], updatedAt: 1 }) as unknown as Presentation;

describe('presentation files in Libraries', () => {
  it('go in their library’s folder, named after them, numbered when two match', () => {
    const plan = plannedFiles(
      [pres('a', 'Oceans'), pres('b', 'Oceans'), pres('c', 'Titles: Sunday', 'titles')],
      (c) => (c === 'song' ? 'Songs' : 'Titles'),
      {},
    );
    expect(
      Object.values(plan)
        .map((f) => `${f.folder}/${f.name}`)
        .sort(),
    ).toEqual(['Libraries/Songs/Oceans 2.lumen', 'Libraries/Songs/Oceans.lumen', 'Libraries/Titles/Titles Sunday.lumen']);
  });

  it('are numbered for titles that are one name on a Mac’s disk: in other letter case, or with loose accents', () => {
    const plan = plannedFiles([pres('a', 'Canción'), pres('b', 'CANCIÓN'), pres('c', 'Cancio\u0301n')], () => 'Songs', {});
    const names = Object.values(plan).map((f) => f.name.normalize('NFC').toLowerCase());
    expect(names.sort()).toEqual(['canción 2.lumen', 'canción 3.lumen', 'canción.lumen']);
  });

  it('keep the name they were written with when a namesake comes along', () => {
    const plan = plannedFiles([pres('new', 'Oceans'), pres('old', 'Oceans')], () => 'Songs', {
      old: { folder: 'Libraries/Songs', name: 'Oceans.lumen', at: 1 },
    });
    expect(plan.old.name).toBe('Oceans.lumen');
    expect(plan.new.name).toBe('Oceans 2.lumen');
  });

  it('follow a new title that starts like the old one', () => {
    const written = { a: { folder: 'Libraries/Songs' as const, name: 'Amazing Grace.lumen', at: 1 } };
    expect(plannedFiles([pres('a', 'Amazing')], () => 'Songs', written).a.name).toBe('Amazing.lumen');
    // A numbered name is still its own: "Oceans 2" stays "Oceans 2" while "Oceans" is taken.
    const numbered = { b: { folder: 'Libraries/Songs' as const, name: 'Oceans 2.lumen', at: 1 } };
    expect(plannedFiles([pres('a', 'Oceans'), pres('b', 'Oceans')], () => 'Songs', numbered).b.name).toBe('Oceans 2.lumen');
  });
});

describe('keeping the Libraries folder in step', () => {
  const files = new Map<string, string>();
  const storage = new Map<string, string>();
  beforeEach(() => {
    files.clear();
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    });
    vi.stubGlobal('window', {
      lumenDesktop: {
        lumenFolder: async () => '/Users/me/Documents/Lumen',
        writeFinderFile: async (folder: string, name: string, data: Uint8Array) =>
          void files.set(`${folder}/${name}`, new TextDecoder().decode(data)),
        removeLumenFile: async (folder: string, name: string) => void files.delete(`${folder}/${name}`),
      },
    });
    useStore.setState({
      libraries: [
        { id: 'song', name: 'Songs' },
        { id: 'other', name: 'Other' },
      ],
      presentations: { a: pres('a', 'Oceans') },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('writes, renames, moves and removes the files as the library changes', async () => {
    await syncLibraryFiles();
    expect([...files.keys()]).toEqual(['Libraries/Songs/Oceans.lumen']);
    expect(JSON.parse(files.get('Libraries/Songs/Oceans.lumen')!).presentations[0].title).toBe('Oceans');

    useStore.setState((s) => ({ presentations: { a: { ...s.presentations.a, title: 'Oceans (Live)', category: 'other', updatedAt: 2 } } }));
    await syncLibraryFiles();
    expect([...files.keys()]).toEqual(['Libraries/Other/Oceans (Live).lumen']);

    useStore.setState({ presentations: {} });
    await syncLibraryFiles();
    expect(files.size).toBe(0);
  });

  const titleIn = (path: string) => JSON.parse(files.get(path) ?? '{"presentations":[{}]}').presentations[0].title as string | undefined;

  it('keeps the file of a presentation that takes the place of another', async () => {
    await syncLibraryFiles();
    // A backup brought back: the same song, under another id.
    useStore.setState({ presentations: { z: pres('z', 'Oceans') } });
    await syncLibraryFiles();
    expect([...files.keys()]).toEqual(['Libraries/Songs/Oceans.lumen']);
    // Deleted, and another renamed to its title, before the files were brought up to date.
    useStore.setState({ presentations: { z: pres('z', 'Oceans'), y: pres('y', 'New Song') } });
    await syncLibraryFiles();
    useStore.setState({ presentations: { y: { ...pres('y', 'Oceans'), updatedAt: 2 } } });
    await syncLibraryFiles();
    expect([...files.keys()]).toEqual(['Libraries/Songs/Oceans.lumen']);
    expect(titleIn('Libraries/Songs/Oceans.lumen')).toBe('Oceans');
  });

  it('keeps both files when two presentations swap titles', async () => {
    useStore.setState({ presentations: { a: pres('a', 'Morning'), b: pres('b', 'Evening') } });
    await syncLibraryFiles();
    useStore.setState({ presentations: { a: { ...pres('a', 'Evening'), updatedAt: 2 }, b: { ...pres('b', 'Morning'), updatedAt: 2 } } });
    await syncLibraryFiles();
    expect([...files.keys()].sort()).toEqual(['Libraries/Songs/Evening.lumen', 'Libraries/Songs/Morning.lumen']);
    expect(titleIn('Libraries/Songs/Evening.lumen')).toBe('Evening');
    expect(titleIn('Libraries/Songs/Morning.lumen')).toBe('Morning');
  });

  describe('with a theme and media of their own', () => {
    const theme = (id: string, background: Partial<Theme['background']> = {}): Theme => {
      const base = useStore.getState().themes[0];
      return { ...base, id, name: id, background: { ...base.background, ...background } };
    };
    const media = (id: string, name: string): MediaItem => ({ id, name, kind: 'video', mime: 'video/mp4' });
    const OCEANS = 'Libraries/Songs/Oceans.lumen';
    const file = (path: string) => JSON.parse(files.get(path)!) as { themes: Theme[]; media: MediaItem[] };
    /** The files written by `change`. */
    const written = async (change: () => void) => {
      change();
      const before = new Map(files);
      for (const f of files.keys()) files.set(f, '');
      await syncLibraryFiles();
      const now = [...files].flatMap(([f, text]) => (text ? [f] : []));
      for (const [f, text] of before) if (files.get(f) === '') files.set(f, text);
      return now;
    };
    const s = useStore.getState;
    const { themes, media: noMedia } = s();
    beforeEach(async () => {
      useStore.setState({
        themes: [...themes, theme('blue', { type: 'media', mediaId: 'waves' }), theme('plain')],
        media: [media('waves', 'Waves'), media('rain', 'Rain')],
        presentations: {
          a: { ...pres('a', 'Oceans'), themeId: 'blue' },
          b: { ...pres('b', 'Rain'), themeId: 'plain' },
          c: pres('c', 'Plain'),
        },
      });
      await syncLibraryFiles();
    });
    afterEach(() => useStore.setState({ themes, media: noMedia, editingThemeId: null }));

    it('follow their theme, and what its media is called', async () => {
      expect(await written(() => {})).toEqual([]);
      expect(await written(() => s().updateTheme('blue', { color: '#0000ff' }))).toEqual([OCEANS]);
      expect(file(OCEANS).themes.map((t) => t.color)).toEqual(['#0000ff']);
      expect(await written(() => s().updateMedia('waves', { name: 'Big Waves' }))).toEqual([OCEANS]);
      expect(file(OCEANS).media.map((m) => m.name)).toEqual(['Big Waves']);
      // Those of a theme or a media item they don't use stay as they are.
      expect(await written(() => s().updateMedia('rain', { name: 'Big Rain' }))).toEqual([]);
      expect(await written(() => s().updateTheme(themes[0].id, { color: '#ff0000' }))).toEqual([]);
      // Deleted, it's no longer their theme.
      expect(await written(() => s().deleteTheme('blue'))).toEqual([OCEANS]);
      expect(file(OCEANS)).toMatchObject({ themes: [], media: [] });
    });

    it('are written once the theme has been edited, not at every step', async () => {
      vi.useFakeTimers();
      Object.assign(window, { setTimeout, clearTimeout });
      const color = () => file(OCEANS).themes[0].color;
      const stop = startLibraryFiles();
      await vi.advanceTimersByTimeAsync(2000);
      const was = color();
      useStore.setState({ editingThemeId: 'blue' });
      for (const c of ['#111111', '#222222', '#333333']) {
        s().updateTheme('blue', { color: c });
        await vi.advanceTimersByTimeAsync(2000);
        expect(color()).toBe(was);
      }
      useStore.setState({ editingThemeId: null });
      await vi.advanceTimersByTimeAsync(2000);
      expect(color()).toBe('#333333');
      stop();
      vi.useRealTimers();
    });
  });

  it('leaves the files of a library Lumen couldn’t open: they’re how its songs come back', async () => {
    await syncLibraryFiles();
    // Lumen opened with the sample library, the one it couldn't read put aside.
    Object.assign(localStorage, { 'lumen-unread': '{"state":' });
    useStore.setState({ presentations: { s: pres('s', 'Amazing Grace') } });
    await syncLibraryFiles();
    expect([...files.keys()]).toEqual(['Libraries/Songs/Oceans.lumen']);
    // Deleted in Settings ▸ Library: Lumen's files are the new library's, and the old ones are left.
    Reflect.deleteProperty(localStorage, 'lumen-unread');
    forgetLibraryFiles();
    await syncLibraryFiles();
    expect([...files.keys()].sort()).toEqual(['Libraries/Songs/Amazing Grace.lumen', 'Libraries/Songs/Oceans.lumen']);
  });

  it('writes again, once a session, the files that have gone missing', async () => {
    await syncLibraryFiles();
    files.clear();
    // Nothing changed, so nothing is written, until the files are looked for.
    await syncLibraryFiles();
    expect(files.size).toBe(0);
    Object.assign(window.lumenDesktop!, {
      lumenFileStamps: async (folder: string, names: string[]) => names.map((n) => (files.has(`${folder}/${n}`) ? '1-1' : null)),
    });
    await syncLibraryFiles();
    expect([...files.keys()]).toEqual(['Libraries/Songs/Oceans.lumen']);
  });

  it('keep the file when only the letter case of the name changes, on a disk that ignores case', async () => {
    // As on a Mac or Windows: names differing only in case are the same file.
    const key = (folder: string, name: string) => `${folder}/${name}`.toLowerCase();
    vi.stubGlobal('window', {
      lumenDesktop: {
        lumenFolder: async () => '/Users/me/Documents/Lumen',
        writeFinderFile: async (folder: string, name: string) => void files.set(key(folder, name), name),
        removeLumenFile: async (folder: string, name: string) => void files.delete(key(folder, name)),
      },
    });
    useStore.setState({ presentations: { a: pres('a', 'oceans') } });
    await syncLibraryFiles();
    useStore.setState((s) => ({ presentations: { a: { ...s.presentations.a, title: 'Oceans', updatedAt: 2 } } }));
    await syncLibraryFiles();
    expect([...files.values()]).toEqual(['Oceans.lumen']);
  });
});
