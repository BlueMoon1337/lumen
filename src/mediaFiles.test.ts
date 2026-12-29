import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaItem } from './types';

/** What Lumen stores by itself: a stand-in for the browser's database. */
const db = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./idb', () => ({
  idbRequest: async (_store: string, _mode: string, run: (s: unknown) => { result: unknown }) =>
    run({
      get: (id: string) => ({ result: db.get(id) }),
      put: (value: unknown, id: string) => ({ result: db.set(id, value) }),
      delete: (id: string) => ({ result: db.delete(id) }),
      getAllKeys: () => ({ result: [...db.keys()] }),
    }).result,
}));

/** Documents ▸ Lumen: the files, by their place, and those set aside, by their folder and item. */
const files = new Map<string, string>();
const aside = new Map<string, { folder: string; item: string; name: string; text: string }>();
const trash: string[] = [];
/** Files another program has open, which Windows won't move. */
const open = new Set<string>();
/** The files taken out of their folders, and what the next one waits for. */
const moves: string[] = [];
let held: Promise<void> | null = null;
const storage = new Map<string, string>();
/** Lumen's media server's addresses (none when it couldn't start). */
let servers: string[] = [];
/** The new files being saved, a piece at a time, by folder and part; and the pieces' sizes. */
const parts = new Map<string, string>();
const pieces: number[] = [];
/** How many more pieces the disk has room for. */
let room = Infinity;
/** Files chosen in an Open panel, which are copied on the disk: the bytes of each are here, not in it. */
const chosen = new Map<Blob, string>();

const free = (folder: string, name: string) => {
  for (let n = 1; ; n++) {
    const numbered = n === 1 ? name : name.replace(/(\.[^.]+)?$/, ` ${n}$1`);
    if (!files.has(`${folder}/${numbered}`)) return numbered;
  }
};
const bringBackMedia = async (folder: string, item: string) => {
  const file = aside.get(`${folder}/${item}`);
  if (!file) return null;
  const name = free(folder, file.name);
  aside.delete(`${folder}/${item}`);
  files.set(`${folder}/${name}`, file.text);
  return name;
};
const desktop = {
  lumenFolder: async () => '/Users/me/Documents/Lumen',
  finderFile: async (folder: string, name: string, _size: number, head: Uint8Array) => {
    const same = files.get(`${folder}/${name}`) === new TextDecoder().decode(head);
    return { name: same ? name : free(folder, name), saved: same };
  },
  copyMediaFile: (file: Blob, folder: string, name: string, progress?: (percent: number) => void) => {
    const text = chosen.get(file);
    if (text === undefined) return null;
    progress?.(50);
    const there = [...files].find(([place, t]) => place.startsWith(`${folder}/`) && t === text);
    const to = there ? there[0].slice(folder.length + 1) : free(folder, name);
    files.set(`${folder}/${to}`, text);
    return Promise.resolve({ name: to, saved: !!there });
  },
  saveMediaPiece: async (folder: string, name: string, part: string, at: number, data: Uint8Array, last: boolean) => {
    await null;
    if (room-- <= 0) throw new Error('disk full');
    const place = `${folder}/${part}`;
    const before = parts.get(place) ?? '';
    expect(before.length).toBe(at);
    pieces.push(data.length);
    parts.set(place, before + new TextDecoder().decode(data));
    if (!last) return null;
    const to = free(folder, name);
    files.set(`${folder}/${to}`, parts.get(place)!);
    parts.delete(place);
    return to;
  },
  dropMediaPart: async (folder: string, part: string) => void parts.delete(`${folder}/${part}`),
  mediaFolderFiles: async (folder: string) =>
    [...files.keys()].filter((f) => f.startsWith(`${folder}/`)).map((f) => f.slice(folder.length + 1)),
  lumenFileExists: async (folder: string, name: string) => files.has(`${folder}/${name}`),
  lumenFileStamps: async (folder: string, names: string[]) => names.map((name) => files.get(`${folder}/${name}`) ?? null),
  readLumenFile: async (folder: string, name: string) => new TextEncoder().encode(files.get(`${folder}/${name}`)).buffer,
  mediaServers: async () => servers,
  renameMediaFile: async (folder: string, name: string, to: string) => {
    if (open.has(name)) throw new Error('in use');
    const text = files.get(`${folder}/${name}`);
    if (text === undefined) return null;
    files.delete(`${folder}/${name}`);
    const now = free(folder, to);
    files.set(`${folder}/${now}`, text);
    return now;
  },
  setAsideMedia: async (folder: string, name: string, item: string) => {
    moves.push(name);
    await held;
    if (open.has(name)) throw new Error('in use');
    const text = files.get(`${folder}/${name}`);
    if (text === undefined) return false;
    files.delete(`${folder}/${name}`);
    aside.set(`${folder}/${item}`, { folder, item, name, text });
    return true;
  },
  bringBackMedia,
  clearDeletedMedia: async (library: string[]) => {
    const back = [];
    for (const { folder, item } of [...aside.values()]) {
      const name = (await bringBackMedia(folder, item))!;
      if (library.includes(item)) back.push({ item, folder, name });
      else {
        trash.push(name);
        files.delete(`${folder}/${name}`);
      }
    }
    return back;
  },
};

/** Opens Lumen (again): its modules anew, with what was saved. */
async function launch() {
  vi.resetModules();
  // One after the other: at once, the later ones could come before the stand-in for ./idb is in place.
  const { useStore, exportLibrary } = await import('./store');
  const history = await import('./history');
  const media = await import('./media');
  const followed = await import('./mediaFiles');
  const notices = await import('./notices');
  history.installHistory();
  const stop = followed.startMediaFiles();
  const clearAway = async () => {
    await followed.clearDeletedMedia();
    await media.deleteUnusedBlobs(new Set([...useStore.getState().media.map((m) => m.id), ...followed.stillWaiting()]));
  };
  await clearAway();
  history.clearHistory();
  const s = useStore.getState;
  return {
    s,
    ...history,
    ...media,
    fileNameFor: followed.fileNameFor,
    matchFiles: followed.matchFiles,
    findMediaFiles: followed.findMediaFiles,
    mediaFileNames: followed.mediaFileNames,
    exportLibrary,
    notices,
    add: async (name: string, text = name) => (await s().addMediaFiles([new File([text], name)]))[0],
    close: () => {
      vi.advanceTimersByTime(500);
      stop();
    },
  };
}
/** The real one, while the tests have a clock of their own. */
const soon = setImmediate;
/** Long enough for what was deleted to have faded out. */
const later = () => vi.advanceTimersByTimeAsync(5000);
const assets = () => [...files.keys()].map((f) => f.replace('Media/Assets/', '')).sort();

beforeEach(() => {
  for (const x of [db, files, aside, open, storage, parts, chosen]) x.clear();
  trash.length = moves.length = pieces.length = 0;
  room = Infinity;
  held = null;
  servers = ['http://127.0.0.1:4000/key'];
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  vi.stubGlobal('window', {
    lumenDesktop: desktop,
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('new media files', () => {
  const MB = 1024 * 1024;
  const said = (lumen: Awaited<ReturnType<typeof launch>>) => lumen.notices.useNotices.getState().notices.map((n) => n.text);

  it('go to the disk a piece at a time, big ones too', async () => {
    const lumen = await launch();
    const text = 'abcdefghij'.repeat((40 * MB) / 10);
    const sermon = await lumen.add('Sermon.mp4', text);
    expect(pieces).toEqual([16 * MB, 16 * MB, text.length - 32 * MB]);
    expect(files.get('Media/Assets/Sermon.mp4') === text).toBe(true);
    expect((await lumen.mediaFileOf(sermon.id))?.name).toBe('Sermon.mp4');
    // One that fills its pieces exactly, a small one, and an empty one.
    for (const [name, size] of [['Even.mp4', 32 * MB] as const, ['Small.mp4', 3] as const, ['Empty.mp4', 0] as const]) {
      pieces.length = 0;
      await lumen.add(name, 'x'.repeat(size));
      expect(pieces).toEqual(size > 16 * MB ? [16 * MB, 16 * MB] : [size]);
      expect(files.get(`Media/Assets/${name}`)?.length).toBe(size);
    }
    expect(parts.size).toBe(0);
    lumen.close();
  });

  it('of one name added at the same time are each their own', async () => {
    const lumen = await launch();
    const [one, two] = await Promise.all([lumen.add('Loop.mp4', 'the first'), lumen.add('Loop.mp4', 'the second')]);
    const text = async (id: string) => files.get(`Media/Assets/${(await lumen.mediaFileOf(id))!.name}`);
    expect([await text(one.id), await text(two.id)]).toEqual(['the first', 'the second']);
    expect(assets()).toEqual(['Loop 2.mp4', 'Loop.mp4']);
    lumen.close();
  });

  it('that the disk has no room for leave nothing behind', async () => {
    const lumen = await launch();
    room = 1;
    const added = await lumen.s().addMediaFiles([new File(['x'.repeat(20 * MB)], 'Sermon.mp4'), new File(['y'], 'Small.mp4')]);
    expect(added).toEqual([]);
    expect(said(lumen)).toEqual(['Couldn’t add 2 files:\nSermon.mp4: disk full\nSmall.mp4: disk full']);
    expect([parts.size, files.size, db.size]).toEqual([0, 0, 0]);
    lumen.close();
  });

  it('are copied on the disk when they were chosen in an Open panel', async () => {
    const lumen = await launch();
    const pick = (name: string, text: string) => {
      const file = new File([], name, { type: 'video/mp4' });
      chosen.set(file, text);
      return file;
    };
    const [one, two, again] = await lumen.s().addMediaFiles([pick('Loop.mp4', 'one'), pick('Loop.mp4', 'two'), pick('Loop.mp4', 'one')]);
    const names = await Promise.all([one, two, again].map(async (m) => (await lumen.mediaFileOf(m.id))?.name));
    expect(names).toEqual(['Loop.mp4', 'Loop 2.mp4', 'Loop.mp4']);
    expect(files.get('Media/Assets/Loop 2.mp4')).toBe('two');
    expect(pieces).toEqual([]);
    lumen.close();
  });

  it('say how far they are when it takes a while', async () => {
    const lumen = await launch();
    let go = () => {};
    const slow = vi.spyOn(desktop, 'saveMediaPiece').mockImplementation(async (_folder, name, _part, _at, _data, last) => {
      await new Promise<void>((done) => (go = done));
      return last ? name : null;
    });
    const adding = lumen.s().addMediaFiles([new File(['x'.repeat(40 * MB)], 'Sermon.mp4'), new File(['y'], 'Loop.mp4')]);
    /** Until a piece is on its way. (Not by the clock, which is this test's.) */
    const piece = async (n: number) => {
      while (slow.mock.calls.length < n) await new Promise((done) => soon(done));
    };
    await piece(1);
    vi.advanceTimersByTime(900);
    expect(said(lumen)).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(said(lumen)).toEqual(['Adding “Sermon” (1 of 2)…']);
    go();
    await piece(2);
    expect(said(lumen)).toEqual(['Adding “Sermon” (1 of 2)… 40%']);
    go();
    await piece(3);
    expect(said(lumen)).toEqual(['Adding “Sermon” (1 of 2)… 80%']);
    go();
    await piece(4);
    expect(said(lumen)).toEqual(['Adding “Loop” (2 of 2)…']);
    go();
    await adding;
    expect(said(lumen)).toEqual([]);
    lumen.close();
  });
});

describe('the files of a restored library', () => {
  const item = (id: string, name: string, mime = 'video/mp4'): MediaItem => ({
    id,
    name,
    kind: mime.split('/')[0] as MediaItem['kind'],
    mime,
  });

  it('are found again after a Reset, or on another computer', async () => {
    let lumen = await launch();
    const loop = await lumen.add('Loop.mp4', 'the first');
    const other = await lumen.add('Loop.mp4', 'the second');
    const same = await lumen.add('Loop.mp4', 'the first');
    const song = await lumen.add('Oceans.mp3');
    // Reordered since, so the order doesn't say which is which.
    lumen.s().moveMedia([other.id], loop.id);
    const backup = structuredClone({ library: lumen.exportLibrary(), names: await lumen.mediaFileNames() });
    expect(backup.names).toEqual({
      [loop.id]: 'Loop.mp4',
      [other.id]: 'Loop 2.mp4',
      [same.id]: 'Loop.mp4',
      [song.id]: 'Oceans.mp3',
    });
    lumen.close();
    // Reset: Lumen knows of nothing. The files are where they were.
    db.clear();
    storage.clear();
    lumen = await launch();
    lumen.s().importLibrary(backup.library);
    expect(await lumen.loadMedia(loop.id)).toBeNull();
    expect(lumen.useMissingMedia.getState().ids).toEqual([loop.id]);
    await lumen.findMediaFiles(backup.names);
    const text = async (id: string) => {
      const file = await lumen.mediaFileOf(id);
      return file && files.get(`${file.folder}/${file.name}`);
    };
    expect(await Promise.all([loop, other, same, song].map((m) => text(m.id)))).toEqual([
      'the first',
      'the second',
      'the first',
      'Oceans.mp3',
    ]);
    expect(lumen.useMissingMedia.getState().ids).toEqual([]);
    expect((await lumen.loadMedia(loop.id))?.url).toContain('/Media/Assets/Loop.mp4');
    lumen.close();
  });

  it('are left alone when Lumen has them', async () => {
    const lumen = await launch();
    const loop = await lumen.add('Loop.mp4');
    const listed = vi.spyOn(desktop, 'mediaFolderFiles');
    await lumen.findMediaFiles({ [loop.id]: 'Other.mp4' });
    expect(listed).not.toHaveBeenCalled();
    lumen.s().addMedia([item('gone', 'Gone')]);
    const loaded = await lumen.loadMedia(loop.id);
    await lumen.findMediaFiles();
    expect(listed).toHaveBeenCalledTimes(1);
    expect(await lumen.loadMedia(loop.id)).toBe(loaded);
    expect(await lumen.mediaFileOf('gone')).toBeNull();
    lumen.close();
  });

  it('are told by their items’ names, kinds and numbers', async () => {
    const { matchFiles } = await launch();
    const match = (items: MediaItem[], files: string[], taken?: string[], names?: Record<string, string>) =>
      Object.fromEntries(matchFiles(items, files, taken, names));
    const [a, b, c] = ['a', 'b', 'c'].map((id) => item(id, 'Loop'));
    expect(match([a], ['Other.mp4', 'loop.MP4', 'Loop.txt', '.Loop.mp4'])).toEqual({ a: 'loop.MP4' });
    // Several of a name, in order; and one that was added twice.
    expect(match([a, b, c], ['Loop 10.mp4', 'Loop 2.mp4', 'Loop.mp4'])).toEqual({ a: 'Loop.mp4', b: 'Loop 2.mp4', c: 'Loop 10.mp4' });
    expect(match([a, b, c], ['Loop.mp4', 'Loop 2.mp4'])).toEqual({ a: 'Loop.mp4', b: 'Loop 2.mp4', c: 'Loop.mp4' });
    // An item whose own name ends in a number has the file of that name.
    expect(match([a, item('two', 'Loop 2')], ['Loop 2.mp4'])).toEqual({ two: 'Loop 2.mp4' });
    expect(match([item('psalm', 'Psalm 23')], ['Psalm 23.mp4', 'Psalm.mp4'])).toEqual({ psalm: 'Psalm 23.mp4' });
    // Not another item's, while there's one of its own.
    expect(match([a], ['Loop.mp4', 'Loop 2.mp4'], ['LOOP.mp4'])).toEqual({ a: 'Loop 2.mp4' });
    expect(match([a], ['Loop.mp4'], ['Loop.mp4'])).toEqual({ a: 'Loop.mp4' });
    // Of its kind, and of its type if there is one.
    expect(match([a], ['Loop.png', 'Loop.mov'])).toEqual({ a: 'Loop.mov' });
    expect(match([a], ['Loop.mov', 'Loop.mp4'])).toEqual({ a: 'Loop.mp4' });
    expect(match([item('i', 'Loop', 'image/png')], ['Loop.gif', 'Loop.png', 'Loop.mp4'])).toEqual({ i: 'Loop.png' });
    // Names a disk doesn't take as they are, with a dot in them, or with an extension; and accents written another way.
    expect(match([item('q', '¿Quién? 1/2')], ['¿Quién- 1-2.mp4'.normalize('NFD')])).toEqual({ q: '¿Quién- 1-2.mp4'.normalize('NFD') });
    expect(match([item('s', 'Sermon 3.5')], ['Sermon 3.mp4', 'Sermon 3.5.mp4'])).toEqual({ s: 'Sermon 3.5.mp4' });
    expect(match([item('e', 'Loop.mp4')], ['Loop.mp4'])).toEqual({ e: 'Loop.mp4' });
    // A backup's names come first, for files that are still there.
    expect(match([a, b], ['Loop.mp4', 'Clouds.mp4'], [], { a: 'clouds.mp4', b: 'Gone.mp4' })).toEqual({ a: 'Clouds.mp4', b: 'Loop.mp4' });
    expect(match([a], [], [], { a: '../Loop.mp4' })).toEqual({});
  });
});

describe('the files of deleted media', () => {
  it('leave their folder, come back with Undo, go again with Redo, and end up in the Trash', async () => {
    let lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    const song = await lumen.add('Oceans.mp3');
    expect([...files.keys()]).toEqual(['Media/Assets/Clouds.mp4', 'Media/Audio/Oceans.mp3']);
    lumen.s().deleteMedia(clouds.id);
    lumen.s().deleteMedia(song.id);
    // Not while they may still be fading out on the screens.
    await vi.advanceTimersByTimeAsync(500);
    expect(files.size).toBe(2);
    await later();
    expect(files.size).toBe(0);
    lumen.undo();
    lumen.undo();
    await later();
    expect([...files.keys()].sort()).toEqual(['Media/Assets/Clouds.mp4', 'Media/Audio/Oceans.mp3']);
    lumen.redo();
    await later();
    expect([...files.keys()]).toEqual(['Media/Audio/Oceans.mp3']);
    expect(trash).toEqual([]);
    lumen.close();
    lumen = await launch();
    expect(trash).toEqual(['Clouds.mp4']);
    expect([...files.keys()]).toEqual(['Media/Audio/Oceans.mp3']);
    expect([...db.keys()]).toEqual([song.id]);
    lumen.close();
  });

  it('stay where they are when the deletion is undone at once', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    lumen.s().deleteMedia(clouds.id);
    lumen.undo();
    await later();
    expect(moves).toEqual([]);
    expect(assets()).toEqual(['Clouds.mp4']);
    lumen.close();
  });

  it('are there again before the item asks for them', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    expect((await lumen.loadMedia(clouds.id))?.url).toContain('/Media/Assets/Clouds.mp4');
    lumen.s().deleteMedia(clouds.id);
    await later();
    const told = vi.fn();
    lumen.mediaChangeListeners.add(told);
    lumen.undo();
    const shown = await lumen.loadMedia(clouds.id);
    expect(shown?.url).toContain('/Media/Assets/Clouds.mp4');
    expect(lumen.useMissingMedia.getState().ids).toEqual([]);
    // The screens have it too: one that asked for it before it was there asks again.
    expect(told.mock.calls).toEqual([[clouds.id, 'back']]);
    // Undone while the file is on its way out, too. (The next one's then stays.)
    const next = await lumen.add('Next.mp4');
    lumen.undoBatch('Delete 2 Items', () => [clouds, next].forEach((m) => lumen.s().deleteMedia(m.id)));
    let go = () => {};
    held = new Promise((done) => (go = done));
    moves.length = 0;
    await later();
    lumen.undo();
    const asked = lumen.loadMedia(clouds.id);
    go();
    expect((await asked)?.url).toContain('/Media/Assets/Clouds.mp4');
    await later();
    expect(moves).toEqual(['Clouds.mp4']);
    expect(assets()).toEqual(['Clouds.mp4', 'Next.mp4']);
    lumen.close();
  });

  it('are said to be missing when they can’t come back', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    await lumen.loadMedia(clouds.id);
    lumen.s().deleteMedia(clouds.id);
    await later();
    // Emptied by hand, or by a clean-up program.
    aside.clear();
    lumen.undo();
    expect(await lumen.loadMedia(clouds.id)).toBeNull();
    expect(lumen.useMissingMedia.getState().ids).toEqual([clouds.id]);
    lumen.close();
  });

  it('stay while another item plays from the same file', async () => {
    const lumen = await launch();
    const one = await lumen.add('Clouds.mp4');
    const two = await lumen.add('Clouds.mp4');
    expect(assets()).toEqual(['Clouds.mp4']);
    lumen.s().deleteMedia(one.id);
    await later();
    expect(assets()).toEqual(['Clouds.mp4']);
    lumen.s().deleteMedia(two.id);
    await later();
    expect(assets()).toEqual([]);
    // Whichever comes back first has it.
    const both: MediaItem[] = [one];
    lumen.s().addMedia(both);
    expect((await lumen.loadMedia(one.id))?.url).toContain('Clouds.mp4');
    expect(assets()).toEqual(['Clouds.mp4']);
    lumen.close();
  });

  it('stay when a library Lumen couldn’t open has an item that plays from them', async () => {
    db.set('unread', { folder: 'Media/Assets', name: 'CLOUDS.mp4', type: 'video/mp4' });
    files.set('Media/Assets/CLOUDS.mp4', 'Clouds.mp4');
    const lumen = await launch();
    db.set('unread', { folder: 'Media/Assets', name: 'CLOUDS.mp4', type: 'video/mp4' });
    db.set('mine', { folder: 'Media/Assets', name: 'Clouds.mp4', type: 'video/mp4' });
    lumen.s().addMedia([{ id: 'mine', name: 'Clouds', kind: 'video', mime: 'video/mp4' }]);
    lumen.s().deleteMedia('mine');
    await later();
    expect(assets()).toEqual(['CLOUDS.mp4']);
    lumen.close();
  });

  it('go with an import that’s undone, unless they were there before it', async () => {
    const lumen = await launch();
    files.set('Media/Assets/Mine.png', 'Mine.png');
    await lumen.add('Mine.png');
    await lumen.add('Clouds.mp4');
    lumen.undo();
    lumen.undo();
    await later();
    expect(lumen.s().media).toEqual([]);
    expect(assets()).toEqual(['Mine.png']);
    // Deleted, it goes like any other.
    lumen.redo();
    lumen.s().deleteMedia(lumen.s().media[0].id);
    await later();
    expect(assets()).toEqual([]);
    lumen.close();
  });

  it('stay when a backup is restored, which doesn’t delete them', async () => {
    let lumen = await launch();
    const old = await lumen.add('Old.mp4');
    const backup = lumen.exportLibrary();
    const fresh = await lumen.add('New.mp4');
    lumen.s().deleteMedia(old.id);
    await later();
    expect(assets()).toEqual(['New.mp4']);
    // The backup has the deleted one, which comes back; the one added since stays in the folder.
    lumen.s().importLibrary(backup);
    await later();
    expect(lumen.s().media.map((m) => m.id)).toEqual([old.id]);
    expect(assets()).toEqual(['New.mp4', 'Old.mp4']);
    lumen.undo();
    await later();
    expect(lumen.s().media.map((m) => m.id)).toEqual([fresh.id]);
    expect(assets()).toEqual(['New.mp4', 'Old.mp4']);
    lumen.close();
    lumen = await launch();
    expect(assets()).toEqual(['New.mp4', 'Old.mp4']);
    expect(trash).toEqual([]);
    lumen.close();
  });

  it('come back beside a new file of their name, under a number', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    lumen.s().deleteMedia(clouds.id);
    await later();
    files.set('Media/Assets/Clouds.mp4', 'another');
    lumen.undo();
    expect((await lumen.loadMedia(clouds.id))?.url).toContain('Clouds%202.mp4');
    expect(files.get('Media/Assets/Clouds.mp4')).toBe('another');
    lumen.close();
  });

  it('go the next time Lumen opens when it’s closed first, or when another program has them open', async () => {
    let lumen = await launch();
    const quick = await lumen.add('Quick.mp4');
    const playing = await lumen.add('Playing.mp4');
    open.add('Playing.mp4');
    lumen.s().deleteMedia(playing.id);
    await later();
    lumen.s().deleteMedia(quick.id);
    lumen.close();
    expect(assets()).toEqual(['Playing.mp4', 'Quick.mp4']);
    lumen = await launch();
    expect(trash).toEqual(['Quick.mp4']);
    expect(assets()).toEqual(['Playing.mp4']);
    lumen.close();
    open.clear();
    lumen = await launch();
    expect(trash).toEqual(['Quick.mp4', 'Playing.mp4']);
    expect(db.size).toBe(0);
    lumen.close();
  });

  it('come back at launch when Lumen closed before saving that they were deleted', async () => {
    let lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    vi.advanceTimersByTime(500);
    const saved = new Map(storage);
    lumen.s().deleteMedia(clouds.id);
    await later();
    lumen.close();
    storage.clear();
    for (const [k, v] of saved) storage.set(k, v);
    files.set('Media/Assets/Clouds.mp4', 'another');
    lumen = await launch();
    expect(lumen.s().media.map((m) => m.id)).toEqual([clouds.id]);
    expect(trash).toEqual([]);
    expect((await lumen.loadMedia(clouds.id))?.url).toContain('Clouds%202.mp4');
    lumen.close();
  });
});

describe('the files of renamed media', () => {
  it('are renamed too, there and back with Undo and Redo', async () => {
    let lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    const song = await lumen.add('Oceans.MP3');
    lumen.s().updateMedia(clouds.id, { name: 'Sunday Loop' });
    lumen.s().updateMedia(song.id, { name: 'Walk-In' });
    await later();
    expect([...files.keys()].sort()).toEqual(['Media/Assets/Sunday Loop.mp4', 'Media/Audio/Walk-In.MP3']);
    lumen.undo();
    lumen.undo();
    await later();
    expect([...files.keys()].sort()).toEqual(['Media/Assets/Clouds.mp4', 'Media/Audio/Oceans.MP3']);
    lumen.redo();
    // Deleted next, it goes under its new name.
    lumen.s().deleteMedia(clouds.id);
    await later();
    expect([...aside.values()].map((f) => f.name)).toEqual(['Sunday Loop.mp4']);
    lumen.undo();
    await later();
    lumen.close();
    lumen = await launch();
    expect((await lumen.loadMedia(clouds.id))?.url).toContain('/Media/Assets/Sunday%20Loop.mp4');
    lumen.close();
  });

  it('are renamed one step after another, however quickly the names change', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    lumen.s().updateMedia(clouds.id, { name: 'Sunday' });
    lumen.s().updateMedia(clouds.id, { name: 'Monday' });
    lumen.undo();
    lumen.redo();
    await later();
    expect(lumen.s().media[0].name).toBe('Monday');
    expect(assets()).toEqual(['Monday.mp4']);
    lumen.close();
  });

  it('play on from the address they had', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    const playing = await lumen.loadMedia(clouds.id);
    const changed = vi.fn();
    lumen.mediaChangeListeners.add(changed);
    lumen.s().updateMedia(clouds.id, { name: 'Sunday' });
    await later();
    expect(await lumen.loadMedia(clouds.id)).toBe(playing);
    expect(changed).not.toHaveBeenCalled();
    // Lumen knows it by its new name, though: it isn't taken for one that's gone from Finder…
    expect(await lumen.checkMediaFiles(() => false)).toEqual([]);
    // …and another file that has its old name by now isn't taken for it.
    files.set('Media/Assets/Clouds.mp4', 'another');
    expect(await lumen.checkMediaFiles(() => false)).toEqual([]);
    expect(await (await lumen.getMediaBlob(clouds.id))?.text()).toBe('Clouds.mp4');
    lumen.close();
  });

  it('are loaded again when they don’t play from Lumen’s media server', async () => {
    servers = [];
    vi.stubGlobal(
      'window',
      Object.assign(window, { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => `asset://localhost/${path}` } }),
    );
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    expect((await lumen.loadMedia(clouds.id))?.url).toBe('asset://localhost//Users/me/Documents/Lumen/Media/Assets/Clouds.mp4');
    lumen.s().updateMedia(clouds.id, { name: 'Sunday' });
    await later();
    expect((await lumen.loadMedia(clouds.id))?.url).toBe('asset://localhost//Users/me/Documents/Lumen/Media/Assets/Sunday.mp4');
    lumen.close();
  });

  it('get a number when another file has the name', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    files.set('Media/Assets/Sunday.mp4', 'another');
    lumen.s().updateMedia(clouds.id, { name: 'Sunday' });
    await later();
    expect(assets()).toEqual(['Sunday 2.mp4', 'Sunday.mp4']);
    expect(files.get('Media/Assets/Sunday.mp4')).toBe('another');
    expect((await lumen.mediaFileOf(clouds.id))?.name).toBe('Sunday 2.mp4');
    lumen.close();
  });

  it('take along the other items that play from them, but none set aside under that name', async () => {
    const lumen = await launch();
    const gone = await lumen.add('Clouds.mp4', 'an older one');
    lumen.s().deleteMedia(gone.id);
    await later();
    const one = await lumen.add('Clouds.mp4');
    const two = await lumen.add('Clouds.mp4');
    lumen.s().updateMedia(one.id, { name: 'Sunday' });
    await later();
    expect(assets()).toEqual(['Sunday.mp4']);
    expect(await Promise.all([one, two, gone].map(async (m) => (await lumen.mediaFileOf(m.id))?.name))).toEqual([
      'Sunday.mp4',
      'Sunday.mp4',
      'Clouds.mp4',
    ]);
    lumen.close();
  });

  it('keep their names when they can’t be renamed, which Lumen says, or are missing', async () => {
    const lumen = await launch();
    const clouds = await lumen.add('Clouds.mp4');
    const said = () => lumen.notices.useNotices.getState().notices.map((n) => n.text);
    open.add('Clouds.mp4');
    lumen.s().updateMedia(clouds.id, { name: 'Sunday' });
    await vi.advanceTimersByTimeAsync(100);
    expect(assets()).toEqual(['Clouds.mp4']);
    expect(said()).toEqual(['“Sunday” has its new name in Lumen, but its file doesn’t. in use']);
    // The next name it's given is its file's too.
    open.clear();
    lumen.s().updateMedia(clouds.id, { name: 'Monday' });
    await later();
    expect(assets()).toEqual(['Monday.mp4']);
    files.clear();
    lumen.s().updateMedia(clouds.id, { name: 'Tuesday' });
    await vi.advanceTimersByTimeAsync(100);
    expect((await lumen.mediaFileOf(clouds.id))?.name).toBe('Monday.mp4');
    expect(said()).toHaveLength(1);
    lumen.close();
  });

  it('have their items’ names, as far as a disk takes them, and their own extensions', async () => {
    const { fileNameFor } = await launch();
    expect(fileNameFor('Sunday', 'Clouds.mp4')).toBe('Sunday.mp4');
    expect(fileNameFor('Sermon 3.5', 'IMG_01.JPEG')).toBe('Sermon 3.5.JPEG');
    expect(fileNameFor('Sunday.MP4', 'Clouds.mp4')).toBe('Sunday.MP4');
    expect(fileNameFor('Sunday.jpg', 'Clouds.jpeg')).toBe('Sunday.jpg');
    expect(fileNameFor('Sunday.mov', 'Clouds.mp4')).toBe('Sunday.mov.mp4');
    expect(fileNameFor('¿Quién? Día 1/2', 'Clouds.mp4')).toBe('¿Quién- Día 1-2.mp4');
    expect(fileNameFor('Sunday', 'Clouds')).toBe('Sunday');
    expect(fileNameFor('Sunday', 'Clouds.mpg')).toBe('Sunday.mpg');
    expect(fileNameFor('Sunday.mpg', 'Clouds.mpg')).toBe('Sunday.mpg');
  });
});
