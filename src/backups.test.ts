import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Presentation } from './types';

const song = (id: string, title = id, updatedAt = 1): Presentation =>
  ({ id, title, category: 'song', groups: [], arrangement: [], updatedAt }) as unknown as Presentation;
const songs = (...of: Presentation[]) => Object.fromEntries(of.map((p) => [p.id, p]));

/** Documents ▸ Lumen ▸ Backups, and the web view's local storage: they outlive a launch. */
const files = new Map<string, { text: string; at: number }>();
const storage = new Map<string, string>();
let full = false;
let written: string[] = [];

/** Lumen opened: its modules anew, on the same storage and files. */
async function launch({ desktop = true } = {}) {
  vi.resetModules();
  const store = await import('./store');
  const { useNotices } = await import('./notices');
  if (desktop)
    vi.stubGlobal('window', {
      lumenDesktop: {
        mediaFolderFiles: async () => [...files.keys()],
        lumenFileStamps: async (_: string, names: string[]) =>
          names.map((n) => (files.has(n) ? `${files.get(n)!.text.length}-${files.get(n)!.at}000000` : null)),
        readLumenFile: async (_: string, name: string) => new TextEncoder().encode(files.get(name)!.text).buffer,
        removeLumenFile: async (_: string, name: string) => void files.delete(name),
        writeFinderFile: async (folder: string, name: string, data: Uint8Array) => {
          if (full) throw 'Couldn’t save it: the disk is full.';
          written.push(name);
          files.set(name, { text: `${folder === 'Backups' ? '' : 'WRONG FOLDER '}${new TextDecoder().decode(data)}`, at: Date.now() });
        },
      },
    });
  const backups = await import('./backups');
  const { useStore } = store;
  const set = (presentations: Record<string, Presentation>) => useStore.setState({ presentations });
  return { ...store, ...backups, set, settings: useStore.getState().updateSettings, notices: () => useNotices.getState().notices };
}
const titlesIn = (name: string) => Object.values(JSON.parse(files.get(name)!.text).presentations as Presentation[]).map((p) => p.title);
const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000);
/** An evening; the next days follow from here. */
const at = (day: number, time = '19:00') => vi.setSystemTime(new Date(`2026-12-${String(day).padStart(2, '0')}T${time}:00`));
const file = (day: number, n = 1) => `Automatic Backup 2026-12-${String(day).padStart(2, '0')}${n > 1 ? ` (${n})` : ''}.json`;

beforeEach(() => {
  files.clear();
  storage.clear();
  full = false;
  written = [];
  vi.useFakeTimers();
  at(1);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('automatic backups', () => {
  it('are made soon after Lumen opens, and again when something has changed', async () => {
    const lumen = await launch();
    lumen.set(songs(song('a', 'Oceans')));
    const stop = lumen.startBackups();
    expect(written).toEqual([]);
    await minutes(0.5);
    expect(written).toEqual([file(1)]);
    expect(titlesIn(file(1))).toEqual(['Oceans']);
    expect(lumen.isBackedUp()).toBe(true);
    // Showing slides changes nothing in it.
    lumen.useStore.getState().goLive('a', 0);
    await minutes(20);
    expect(written).toHaveLength(1);
    lumen.set(songs(song('a', 'Oceans'), song('b', 'Doxology', 2)));
    expect(lumen.isBackedUp()).toBe(false);
    await minutes(5);
    expect(written).toEqual([file(1), file(1)]);
    expect(titlesIn(file(1))).toEqual(['Oceans', 'Doxology']);
    stop();
    lumen.set(songs(song('c', 'Later', 3)));
    await minutes(20);
    expect(written).toHaveLength(2);
  });

  it('hold what Restore Backup brings back', async () => {
    const lumen = await launch();
    lumen.set(songs(song('a', 'Canción “uno”')));
    expect(await lumen.backUp()).toBe(true);
    const [made] = await lumen.automaticBackups();
    const back = await lumen.readBackup(made);
    expect(back!.mediaFiles).toEqual({});
    lumen.set({});
    lumen.useStore.getState().importLibrary(back!);
    expect(lumen.useStore.getState().presentations.a.title).toBe('Canción “uno”');
    files.set(made.file, { text: '{"half":', at: 0 });
    expect(await lumen.readBackup(made)).toBeNull();
  });

  it('are one a day, of the days something changed, for the latest 14', async () => {
    files.set('Lumen Backup 2026-11-01.json', { text: '{}', at: 0 });
    files.set('Automatic Backup 2026-11-01 copy.json', { text: '{}', at: 0 });
    let lumen = await launch();
    for (let day = 1; day <= 20; day++) {
      at(day);
      if (day % 5 === 0) lumen = await launch();
      // Nothing changed on the 7th.
      if (day !== 7) lumen.set(songs(song('a', `Day ${day}`, day)));
      await lumen.backUp();
      await lumen.backUp();
    }
    const days = [...Array(20)].map((_, i) => i + 1).filter((d) => d !== 7);
    expect(written).toEqual(days.map((d) => file(d)));
    expect([...files.keys()].sort()).toEqual([
      'Automatic Backup 2026-11-01 copy.json',
      ...days.slice(-14).map((d) => file(d)),
      'Lumen Backup 2026-11-01.json',
    ]);
    expect(titlesIn(file(9))).toEqual(['Day 9']);
  });

  it('go on in the day’s file when Lumen is opened again, and aren’t made again for nothing', async () => {
    let lumen = await launch();
    lumen.set(songs(song('a', 'Oceans')));
    await lumen.backUp();
    lumen = await launch();
    expect(lumen.useBackups.getState().last?.file).toBe(file(1));
    lumen.set(songs(song('a', 'Oceans')));
    await lumen.backUp();
    expect(written).toHaveLength(1);
    lumen.set(songs(song('a', 'Oceans'), song('b', 'Doxology', 2)));
    await lumen.backUp();
    expect(written).toEqual([file(1), file(1)]);
    // Thrown away in Finder, it's made again.
    files.clear();
    lumen = await launch();
    lumen.set(songs(song('a', 'Oceans'), song('b', 'Doxology', 2)));
    await lumen.backUp();
    expect([...files.keys()]).toEqual([file(1)]);
  });

  it('don’t go over one that has songs this library has lost', async () => {
    const all = songs(...[...Array(12)].map((_, i) => song(`s${i}`, `Song ${i}`, i)));
    const lumen = await launch();
    lumen.set(all);
    await lumen.backUp();
    // A few deleted in tidying up; then a whole library, by mistake.
    lumen.set(songs(...Object.values(all).slice(0, 9)));
    await lumen.backUp();
    lumen.set(songs(...Object.values(all).slice(0, 2)));
    await lumen.backUp();
    expect(written).toEqual([file(1), file(1), file(1, 2)]);
    expect([titlesIn(file(1)).length, titlesIn(file(1, 2)).length]).toEqual([9, 2]);
    // From here it goes on in that one.
    lumen.set(songs(song('s1', 'Song 1', 99)));
    await lumen.backUp();
    expect(written.at(-1)).toBe(file(1, 2));
  });

  it('don’t go over a later one, when Lumen had no room to keep the last changes', async () => {
    let lumen = await launch();
    lumen.set(songs(song('a', 'Kept', 5), song('b', 'Not kept', 9)));
    await lumen.backUp();
    lumen = await launch();
    lumen.set(songs(song('a', 'Kept', 5)));
    await lumen.backUp();
    expect(titlesIn(file(1))).toEqual(['Kept', 'Not kept']);
    expect(titlesIn(file(1, 2))).toEqual(['Kept']);
  });

  it('keep those of a library that was replaced: Reset, Restore Backup, or one Lumen can’t read', async () => {
    let lumen = await launch();
    lumen.set(songs(song('a', 'Mine')));
    await lumen.backUp();
    lumen.forgetBackup();
    lumen.set(songs(song('b', 'Another', 2)));
    await lumen.backUp();
    expect([titlesIn(file(1)), titlesIn(file(1, 2))]).toEqual([['Mine'], ['Another']]);
    // Its text is damaged: Lumen opens with the sample library, and says there's a backup.
    storage.set('lumen-library', '{"state":{"presentat');
    vi.stubGlobal('window', { lumenDesktop: {} });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    lumen = await launch();
    expect(lumen.notices()[0].text).toContain('restore the last backup there');
    expect(lumen.useBackups.getState().last).toBeNull();
    await lumen.backUp();
    expect(written.at(-1)).toBe(file(1, 3));
    expect(titlesIn(file(1, 2))).toEqual(['Another']);
  });

  it('aren’t taken for the new library’s when one is replaced as they’re made', async () => {
    const lumen = await launch();
    lumen.set(songs(song('a', 'Mine')));
    const making = lumen.backUp();
    await Promise.resolve();
    lumen.forgetBackup();
    lumen.set(songs(song('b', 'Another', 2)));
    await making;
    await lumen.backUp();
    expect([titlesIn(file(1)), titlesIn(file(1, 2))]).toEqual([['Mine'], ['Another']]);
  });

  it('are all kept while there’s a library Lumen couldn’t open', async () => {
    for (let day = 1; day <= 15; day++) files.set(file(day), { text: '{}', at: 0 });
    vi.stubGlobal('localStorage', { ...localStorage, 'lumen-unread': '{', getItem: () => null, setItem: () => {}, removeItem: () => {} });
    at(20);
    let lumen = await launch();
    await lumen.backUp();
    expect(files.size).toBe(16);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    at(21);
    lumen = await launch();
    await lumen.backUp();
    expect([...files.keys()].sort()[0]).toBe(file(4));
  });

  it('can be turned off, and made at once when turned on again', async () => {
    const lumen = await launch();
    lumen.settings({ autoBackup: false });
    const stop = lumen.startBackups();
    await minutes(30);
    expect(written).toEqual([]);
    expect(lumen.backsUp()).toBe(false);
    // A backup brought back doesn't turn them on.
    lumen.useStore
      .getState()
      .importLibrary({ ...lumen.exportLibrary(), settings: { ...lumen.exportLibrary().settings, autoBackup: undefined } });
    await minutes(10);
    expect(written).toEqual([]);
    lumen.settings({ autoBackup: undefined });
    await vi.advanceTimersByTimeAsync(10);
    expect(written).toEqual([file(1)]);
    stop();
  });

  it('say so once when they can’t be made, and go on trying', async () => {
    const lumen = await launch();
    const stop = lumen.startBackups();
    full = true;
    await minutes(0.3);
    expect(lumen.notices().map((n) => n.text)).toEqual(['Lumen couldn’t make its automatic backup. Couldn’t save it: the disk is full.']);
    await minutes(4.8);
    expect(lumen.notices()).toEqual([]);
    expect(await lumen.backUp()).toBe(false);
    full = false;
    await minutes(5);
    expect(written).toEqual([file(1)]);
    stop();
  });

  it('are only the desktop app’s', async () => {
    vi.stubGlobal('window', {});
    const lumen = await launch({ desktop: false });
    expect(lumen.backsUp()).toBe(false);
    lumen.startBackups()();
    await minutes(30);
    expect(written).toEqual([]);
  });

  it('are listed with the latest first, by the day and time they were made', async () => {
    const lumen = await launch();
    const put = (name: string, when: string) => files.set(name, { text: '{}', at: new Date(when).getTime() });
    put(file(3), '2026-12-03T10:05:00');
    put('Automatic Backup 2025-12-31.json', '2025-12-31T09:00:00');
    put(file(29), '2026-12-29T09:30:00');
    put(file(30), '2026-12-30T08:15:00');
    put(file(30, 2), '2026-12-30T15:12:00');
    // Copied from another computer: the day it's named for is what counts.
    put(file(27), '2026-12-30T12:00:00');
    put('Notes.txt', '2026-12-30T12:00:00');
    const listed = await lumen.automaticBackups();
    expect(listed.map((b) => b.file)).toEqual([file(30, 2), file(30), file(29), file(27), file(3), 'Automatic Backup 2025-12-31.json']);
    const now = new Date('2026-12-30T19:00:00');
    const time = (when: string) => new Date(when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const labels = listed.map((b) => lumen.backupTime(b, now));
    expect(labels.slice(0, 3)).toEqual([
      `Today, ${time('2026-12-30T15:12:00')}`,
      `Today, ${time('2026-12-30T08:15:00')}`,
      `Yesterday, ${time('2026-12-29T09:30:00')}`,
    ]);
    expect(labels[3]).toMatch(/27/);
    expect(labels[3]).not.toContain(time('2026-12-30T12:00:00'));
    expect(labels[4]).not.toContain('2026');
    expect(labels[5]).toContain('2025');
  });
});
