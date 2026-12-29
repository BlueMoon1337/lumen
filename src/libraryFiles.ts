/**
 * Libraries in Finder (the desktop app): each presentation is kept as a .lumen file in
 * Documents ▸ Lumen ▸ Libraries ▸ (its library), named after it, as ProPresenter keeps .pro files
 * in its Libraries folder. The files follow the library: a presentation changed (or its theme),
 * renamed, moved to another library or deleted rewrites, moves or removes its file a moment later.
 * They're copies to find, back up or share (File ▸ Import opens them); Lumen's own library is still
 * the original.
 */
import { notify } from './notices';
import { besidesIn, encodeJson, presentationFile, safeFileName } from './fileFormats';
import type { LumenFolder } from './outputs';
import { unreadLibraries, useStore, type AppState } from './store';
import type { Presentation } from './types';
import { composed } from './util';

/**
 * Each presentation's file, as written last: its folder, name, and the presentation's updatedAt then.
 * `look` stands for its theme and media then, which change without the presentation.
 */
type Written = Record<string, { folder: LumenFolder; name: string; at: number; look?: string }>;

/** A few letters that differ when what's in a presentation's file besides it does; none when there's nothing. */
function lookOf(s: AppState, p: Presentation): string | undefined {
  const besides = besidesIn(s, p);
  if (!besides.length) return undefined;
  const text = JSON.stringify(besides);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}

const KEY = 'lumen.libraryFiles';
const WAIT_MS = 1500;

const load = (): Written => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Written;
  } catch {
    return {};
  }
};

const libraryFolder = (name: string): LumenFolder => `Libraries/${safeFileName(name, 'Library')}`;

const pathOf = (f: { folder: string; name: string }) => `${f.folder}/${f.name}`;
/** The same for names that differ only in letter case, or how their accents are written: one and the same file on a Mac's disk. */
export const placeOf = (f: { folder: string; name: string }) => composed(pathOf(f)).toLowerCase();

/** Where a presentation's file goes: its library's folder, and its title (numbered when two match). */
export function plannedFiles(
  presentations: Presentation[],
  libraryName: (category: string) => string,
  written: Written,
): Record<string, { folder: LumenFolder; name: string }> {
  const out: Record<string, { folder: LumenFolder; name: string }> = {};
  const taken = new Set<string>();
  // Ones whose file already has the right name keep it, so a new namesake doesn't take it over.
  const sorted = [...presentations].sort((a, b) => Number(!written[a.id]) - Number(!written[b.id]) || a.title.localeCompare(b.title));
  for (const p of sorted) {
    const folder = libraryFolder(libraryName(p.category));
    const base = safeFileName(p.title);
    let name = `${base}.lumen`;
    for (let n = 2; taken.has(placeOf({ folder, name })); n++) name = `${base} ${n}.lumen`;
    const was = written[p.id];
    // Its own name is the title, or the title numbered ("Oceans 2"), not one the title only starts ("Amazing Grace" renamed "Amazing").
    const own =
      was?.folder === folder &&
      (was.name === `${base}.lumen` || (was.name.startsWith(base) && /^ \d+\.lumen$/.test(was.name.slice(base.length))));
    if (was && own && !taken.has(placeOf(was))) name = was.name;
    taken.add(placeOf({ folder, name }));
    out[p.id] = { folder, name };
  }
  return out;
}

let running: Promise<void> | null = null;
let again: Promise<void> | null = null;

/**
 * Brings the Libraries folder up to date. While a sync runs, another is queued after it (one at a
 * time), and the promise settles when the files reflect the library as it is now, so Show in Finder
 * can wait for a file it's about to show.
 */
export function syncLibraryFiles(): Promise<void> {
  if (!running) {
    running = runSync().finally(() => {
      running = null;
    });
    return running;
  }
  again ??= running.then(() => {
    again = null;
    return syncLibraryFiles();
  });
  return again;
}

/** Whether files that have gone missing were looked for, once a session. */
let looked = false;

/** Marks files that aren't in the folder any more (deleted in Finder, or by mistake) as not written, so they're made again. */
async function findMissing(written: Written) {
  const stamps = window.lumenDesktop?.lumenFileStamps;
  if (looked || !stamps) return;
  const byFolder = new Map<LumenFolder, string[]>();
  for (const [id, { folder }] of Object.entries(written)) {
    if (!byFolder.has(folder)) byFolder.set(folder, []);
    byFolder.get(folder)!.push(id);
  }
  for (const [folder, ids] of byFolder) {
    const there = await stamps(
      folder,
      ids.map((id) => written[id].name),
    );
    ids.forEach((id, i) => {
      if (there[i] === null) written[id].at = 0;
    });
  }
  looked = true;
}

/** Writes, moves and removes presentation files to match the library. */
async function runSync() {
  const desktop = window.lumenDesktop;
  if (!desktop?.writeFinderFile || !desktop.removeLumenFile) return;
  // The files are still those of a library Lumen couldn't read: they're how its songs come back.
  if (unreadLibraries().length) return;
  try {
    await desktop.lumenFolder();
    const s = useStore.getState();
    const written = load();
    // Not being able to look mustn't keep the rest from being written.
    await findMissing(written).catch(() => {});
    const shown = Object.values(s.presentations).filter((p) => !p.hidden);
    const libraryName = (id: string) => s.libraries.find((l) => l.id === id)?.name ?? 'Other';
    const plan = plannedFiles(shown, libraryName, written);
    const before = new Map(Object.values(written).map(({ folder, name }) => [placeOf({ folder, name }), { folder, name }]));
    const taken = new Set(Object.values(plan).map(placeOf));
    const remove = (f: { folder: LumenFolder; name: string }) => desktop.removeLumenFile!(f.folder, f.name).catch(() => {});
    // A file left behind goes, unless its place is another presentation's now: two songs swapped
    // titles, or a library brought back from a backup has the same songs under other ids.
    const leave = async (f: { folder: LumenFolder; name: string }) => {
      if (!taken.has(placeOf(f))) await remove(f);
    };
    for (const p of shown) {
      const to = plan[p.id];
      const was = written[p.id];
      const moved = was && pathOf(was) !== pathOf(to);
      const look = lookOf(s, p);
      if (was && !moved && was.at === p.updatedAt && was.look === look) continue;
      try {
        // Under the same name in another letter case, it would keep the old one: that goes first.
        const there = before.get(placeOf(to));
        if (there && pathOf(there) !== pathOf(to)) await remove(there);
        await desktop.writeFinderFile(to.folder, to.name, encodeJson(presentationFile(s, p.id)));
        if (moved) await leave(was);
        written[p.id] = { ...to, at: p.updatedAt, look };
      } catch {
        // Tried again at the next change.
      }
    }
    for (const id of Object.keys(written)) {
      if (plan[id]) continue;
      await leave(written[id]);
      delete written[id];
    }
    try {
      localStorage.setItem(KEY, JSON.stringify(written));
    } catch {
      // Without it, files are written again next time.
    }
  } catch {
    // Tried again at the next change.
  }
}

/** Keeps the Libraries folder in step with the library, from launch (the desktop app only). */
export function startLibraryFiles(): () => void {
  if (!window.lumenDesktop?.removeLumenFile) return () => {};
  let timer = window.setTimeout(() => void syncLibraryFiles(), WAIT_MS);
  let due = false;
  const unsubscribe = useStore.subscribe((s, before) => {
    due ||= (['presentations', 'libraries', 'themes', 'media'] as const).some((part) => s[part] !== before[part]);
    // Not while a theme is being edited: at every step, all of its presentations' files would be written.
    if (!due || s.editingThemeId) return;
    due = false;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void syncLibraryFiles(), WAIT_MS);
  });
  return () => {
    window.clearTimeout(timer);
    unsubscribe();
  };
}

/** Forgets which files are Lumen's, so those of a library that's gone are left as they are. */
export const forgetLibraryFiles = () => localStorage.removeItem(KEY);

/** Show in Finder for a presentation: its file, written first if it isn't yet. */
export async function revealPresentation(id: string): Promise<void> {
  const desktop = window.lumenDesktop;
  if (!desktop?.revealFinderFile) return;
  await syncLibraryFiles();
  const file = load()[id];
  if (file) await desktop.revealFinderFile(file.folder, file.name);
  else notify('Couldn’t write this presentation’s file in Documents ▸ Lumen ▸ Libraries, so there’s nothing to show yet.', 'error');
}

/** Show in Finder for a library: its folder (or Libraries, before it has any presentations). */
export async function revealLibrary(name: string): Promise<void> {
  const desktop = window.lumenDesktop;
  if (!desktop?.revealLumenFolder) return;
  await syncLibraryFiles();
  const folder = libraryFolder(name);
  const has = Object.values(load()).some((f) => f.folder === folder);
  await desktop.revealLumenFolder(has ? folder : 'Libraries');
}
