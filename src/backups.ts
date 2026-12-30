/**
 * Automatic backups (the desktop app): the whole library, as Back Up Library saves it, in
 * Documents ▸ Lumen ▸ Backups. Each day something changed has one, kept up to date while Lumen is
 * open, so there's a library to go back to when songs were deleted by mistake, or Lumen can't read
 * its own. Settings ▸ Library turns them off, and brings one back.
 */
import { create } from 'zustand';
import { mediaFileNames } from './mediaFiles';
import { notify } from './notices';
import { BACKED_UP, exportLibrary, libraryFrom, unreadLibraries, useStore, type Backup, type LibraryData } from './store';
import { formatClock, localDay, shortHash } from './util';

const FOLDER = 'Backups';
/** The days whose backups are kept: the latest ones that have any. */
const DAYS = 14;
/** The first look at the library, once Lumen has opened, and how often it's looked at from then on. */
const FIRST_MS = 15_000;
const EVERY_MS = 5 * 60_000;
/** Presentations gone at once that look like a mistake (a library deleted), not tidying up. */
const MANY = 5;

/** The last backup made: its file, when, and what's in it: a few letters that differ when that does, its presentations, and when one last changed. */
interface Made {
  file: string;
  at: number;
  hash: string;
  songs: number;
  changed: number;
}

const load = (): Made | null => {
  try {
    return JSON.parse(localStorage.getItem(BACKED_UP) ?? 'null') as Made | null;
  } catch {
    return null;
  }
};

/** The last backup, for Settings. */
export const useBackups = create<{ last: Made | null }>(() => ({ last: load() }));

/** The library as it was when last looked at: nothing to do while all of its parts are the same ones. */
let seen: LibraryData | null = null;
const same = (a: LibraryData | null, b: LibraryData) => !!a && (Object.keys(b) as (keyof LibraryData)[]).every((k) => a[k] === b[k]);

/** Whether the last backup has everything in the library. */
export const isBackedUp = () => !!useBackups.getState().last && same(seen, exportLibrary());

/** Goes up as the library is replaced by another, so a backup being made then isn't taken for that one's. */
let era = 0;

/** The next backup has a file of its own: the library is about to be another one, and the last is of this one. */
export function forgetBackup() {
  era++;
  seen = null;
  localStorage.removeItem(BACKED_UP);
  useBackups.setState({ last: null });
}

const nameOf = (day: string, n: number) => `Automatic Backup ${day}${n > 1 ? ` (${n})` : ''}.json`;
/** The day (and number) a file is the backup of; null for any other file, which Lumen leaves alone. */
const madeOn = (name: string) => {
  const m = /^Automatic Backup (\d{4}-\d\d-\d\d)(?: \((\d+)\))?\.json$/.exec(name);
  return m && { day: m[1], n: Number(m[2] ?? 1) };
};

async function make() {
  const desktop = window.lumenDesktop!;
  const library = exportLibrary();
  const last = useBackups.getState().last;
  if (last && same(seen, library)) return;
  const opening = !seen;
  const now = era;
  const text = JSON.stringify({ ...library, mediaFiles: await mediaFileNames() } satisfies Backup);
  const hash = shortHash(text);
  const names = await desktop.mediaFolderFiles(FOLDER);
  if (last?.hash !== hash || !names.includes(last.file)) {
    const songs = Object.values(library.presentations).filter((p) => !p.hidden);
    const changed = songs.reduce((latest, p) => Math.max(latest, p.updatedAt), 0);
    // Through the day, the same file is written again. Not over one with songs this library has lost,
    // though, nor, as Lumen opens, over a later one: there was no room to keep the last changes.
    const behind = !!last && (last.songs - songs.length >= MANY || (opening && changed < last.changed));
    const day = localDay();
    let file = last?.file ?? '';
    if (behind || madeOn(file)?.day !== day) {
      let n = 1;
      while (names.includes(nameOf(day, n))) n++;
      file = nameOf(day, n);
    }
    await desktop.writeFinderFile(FOLDER, file, new TextEncoder().encode(text));
    if (now !== era) return;
    const made = { file, at: Date.now(), hash, songs: songs.length, changed };
    useBackups.setState({ last: made });
    try {
      localStorage.setItem(BACKED_UP, JSON.stringify(made));
    } catch {
      // The next time Lumen opens, today's has a file of its own.
    }
    await clearOld(names, file);
  }
  if (now === era) seen = library;
}

/** Removes the backups of days before the latest DAYS that have one. */
async function clearOld(names: string[], kept: string) {
  // Not while there's a library Lumen couldn't open: an old one may be the last with its songs.
  if (unreadLibraries().length) return;
  const days = new Set([...names, kept].flatMap((name) => madeOn(name)?.day ?? []));
  const oldest = [...days].sort().at(-DAYS);
  for (const name of names) {
    const made = madeOn(name);
    // Gone already, or in use: there's another chance tomorrow.
    if (made && oldest && made.day < oldest && name !== kept) await window.lumenDesktop!.removeLumenFile(FOLDER, name).catch(() => {});
  }
}

/** One at a time. */
let turn: Promise<unknown> = Promise.resolve();
/** It's said once that they can't be made, not every few minutes. */
let told = false;

/** Backs up the library as it is now, unless the last backup has all of it. False when it couldn't. */
export function backUp(): Promise<boolean> {
  const done = turn.then(make).then(
    () => true,
    (e) => {
      if (!told) notify(`Lumen couldn’t make its automatic backup. ${e instanceof Error ? e.message : String(e)}`, 'error', 15000);
      told = true;
      return false;
    },
  );
  turn = done;
  return done;
}

/** Whether Lumen makes backups by itself: in the desktop app, unless that's turned off in Settings ▸ Library. */
export const backsUp = () => !!window.lumenDesktop && useStore.getState().settings.autoBackup !== false;

/** Makes backups from launch on (the desktop app only), and at once when they're turned on. */
export function startBackups(): () => void {
  if (!window.lumenDesktop) return () => {};
  const look = () => {
    if (backsUp()) void backUp();
  };
  const first = setTimeout(look, FIRST_MS);
  const timer = setInterval(look, EVERY_MS);
  const unsubscribe = useStore.subscribe((s, before) => {
    if (s.settings.autoBackup !== before.settings.autoBackup) look();
  });
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    unsubscribe();
  };
}

export interface AutomaticBackup {
  file: string;
  day: string;
  /** When it was last written; null when that isn't known. */
  at: number | null;
}

/** The backups there are, the latest first. */
export async function automaticBackups(): Promise<AutomaticBackup[]> {
  const desktop = window.lumenDesktop!;
  const files = (await desktop.mediaFolderFiles(FOLDER)).filter(madeOn);
  const order = (name: string) => `${madeOn(name)!.day} ${String(madeOn(name)!.n).padStart(6, '0')}`;
  files.sort((a, b) => (order(a) < order(b) ? 1 : -1));
  const stamps = (await desktop.lumenFileStamps?.(FOLDER, files)) ?? [];
  return files.map((file, i) => {
    // "size-nanoseconds"
    const at = Number(stamps[i]?.split('-')[1]) / 1e6;
    return { file, day: madeOn(file)!.day, at: at ? at : null };
  });
}

/** "Today, 3:12 PM", "Yesterday, 9:30 AM", "Sunday, December 27, 11:04 AM". */
export function backupTime({ day, at }: { day: string; at: number | null }, now = new Date()): string {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const year = day.slice(0, 4) === localDay(now).slice(0, 4) ? undefined : 'numeric';
  const name =
    day === localDay(now)
      ? 'Today'
      : day === localDay(yesterday)
        ? 'Yesterday'
        : new Date(`${day}T12:00`).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year });
  // One copied here from elsewhere may say it was written another day.
  return at !== null && localDay(new Date(at)) === day ? `${name}, ${formatClock(new Date(at))}` : name;
}

/** The library in one of them; null when it can't be read. */
export async function readBackup({ file }: AutomaticBackup): Promise<Backup | null> {
  return libraryFrom(new TextDecoder().decode(await window.lumenDesktop!.readLumenFile(FOLDER, file)));
}
