/**
 * Media in Finder (the desktop app): the files of the media bin and the Audio tab, in Documents ▸
 * Lumen ▸ Media ▸ Assets and Audio, follow the library, Undo and Redo included.
 *
 * - An item deleted in Lumen takes its file out of its folder with it. The file is set aside, out of
 *   sight, for Undo to put back, and goes to the Trash the next time Lumen opens
 *   (src-tauri/src/deleted.rs). One that another item plays from stays.
 * - An item renamed has its file renamed after it.
 */
import { placeOf } from './libraryFiles';
import { leftAlone, mediaChanged, mediaFileOf, reloadMedia, returning, setMediaFile, storedAs, storedFiles, type MediaFile } from './media';
import { mimeFromName } from './mime';
import { notify } from './notices';
import { ownFiles } from './slideshows';
import { useStore, type AppState } from './store';
import { mediaTransitionOf } from './transitions';
import type { MediaItem } from './types';
import { composed, diskFileName } from './util';

const KEY = 'lumen.deletedMedia';

/** Items deleted, and not back since. */
const deleted = new Set<string>();
/**
 * Those whose files are still in their folder. They're kept between launches, for the next one to
 * see to: Lumen may be closed first, and Windows holds on to a file that another program has open.
 */
const waiting = new Set<string>();
/** Those whose files are set aside, and where each was. */
const aside = new Map<string, MediaFile>();

const remember = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify([...waiting]));
  } catch {
    // Then they're moved in this session, or not at all.
  }
};

const inLibrary = (id: string) => useStore.getState().media.some((m) => m.id === id);

/** The files of the items Lumen knows (those of a library it couldn't open among them), but for those `skip` names. */
async function filesOfOthers(skip: (id: string) => boolean): Promise<Map<string, MediaFile>> {
  const { presentations, fonts } = useStore.getState();
  // The pictures of imported slideshows and the fonts are stored beside them, but aren't in the folders.
  const own = new Set([...Object.values(presentations).flatMap((p) => ownFiles(p).map((f) => f.id)), ...fonts.map((f) => f.id)]);
  return storedFiles((id) => own.has(id) || skip(id));
}

/** Files are moved one lot at a time, in the order things were done. */
let last = Promise.resolve();
let moving = 0;
function inTurn(move: () => Promise<void>): Promise<void> {
  moving++;
  last = last
    .then(move)
    .catch(() => {})
    .finally(() => moving--);
  return last;
}

/** Takes the files of deleted items out of their folders. */
async function setAside() {
  const ids = [...waiting].filter((id) => !inLibrary(id));
  if (!ids.length) return;
  const inUse = new Set([...(await filesOfOthers((id) => deleted.has(id))).values()].map(placeOf));
  for (const id of ids) {
    const file = await mediaFileOf(id);
    // Back already (Undo).
    if (!waiting.has(id)) continue;
    try {
      if (file && !inUse.has(placeOf(file)) && (await window.lumenDesktop!.setAsideMedia!(file.folder, file.name, id))) aside.set(id, file);
      waiting.delete(id);
      reloadMedia(id);
    } catch {
      // It's tried again the next time Lumen opens.
    }
  }
  remember();
}

/** Puts an item's file back in its folder. */
async function bringBack(id: string) {
  const file = await mediaFileOf(id);
  if (!file || !inLibrary(id)) return;
  // Its own; or the one it had in common with another item, deleted after it.
  const holder = aside.has(id) ? id : [...aside].find(([, f]) => placeOf(f) === placeOf(file))?.[0];
  if (!holder) return;
  const name = await window.lumenDesktop!.bringBackMedia!(file.folder, holder);
  aside.delete(holder);
  if (name === null) return;
  // A screen showing the item asked for its file as Undo brought the item back, before it was there.
  if (name === file.name) mediaChanged(id, 'back');
  else await setMediaFile(id, { ...file, name });
}

/** What an item's file is called when the item is: its name, with the extension the file has (or one of the same kind in the name). */
export function fileNameFor(name: string, file: string): string {
  const own = diskFileName(name);
  const extension = /\.[a-z0-9]{1,8}$/i.exec(file)?.[0] ?? '';
  const kind = mimeFromName(own);
  return own.endsWith(extension) || (kind && kind === mimeFromName(file)) ? own : own + extension;
}

/** Names an item's file as the item is named. */
async function renameFile(id: string, item: string) {
  const file = await mediaFileOf(id);
  if (!file) return;
  try {
    const name = await window.lumenDesktop!.renameMediaFile!(file.folder, file.name, fileNameFor(item, file.name));
    // It's missing.
    if (name === null) return;
    // Other items may play from it too. (Not one set aside that had this name once.)
    for (const [other, f] of await filesOfOthers((x) => aside.has(x)))
      if (placeOf(f) === placeOf(file)) await setMediaFile(other, { ...f, name }, true);
  } catch (e) {
    notify(`“${item}” has its new name in Lumen, but its file doesn’t. ${e instanceof Error ? e.message : String(e)}`, 'error', 9000);
  }
}

/** How long a deleted item's file stays: until it has faded out on the screens, where it plays from it. */
const fadeOf = (s: AppState) => 500 + Math.max(mediaTransitionOf(s.settings).ms, s.settings.transition.ms);

/** Whether deleting an item deletes a file. */
export const filesGoToo = () => !!window.lumenDesktop?.setAsideMedia;

/** Has the files follow the library, from launch. */
export function startMediaFiles(): () => void {
  if (!filesGoToo()) return () => {};
  try {
    for (const id of JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]) {
      if (inLibrary(id)) continue;
      deleted.add(id);
      waiting.add(id);
    }
  } catch {
    // None to see to.
  }
  let timer = 0;
  const unsubscribe = useStore.subscribe((s, before) => {
    if (s.media === before.media) return;
    const now = new Map(s.media.map((m) => [m.id, m.name]));
    const had = new Map(before.media.map((m) => [m.id, m.name]));
    const gone = [...had.keys()].filter((id) => !now.has(id) && !leftAlone.has(id));
    const back = [...now.keys()].filter((id) => deleted.has(id));
    for (const id of gone) {
      deleted.add(id);
      waiting.add(id);
    }
    for (const id of back) {
      deleted.delete(id);
      waiting.delete(id);
      if (!moving && !aside.size) continue;
      // It shows once its file is there.
      const there = inTurn(() => bringBack(id));
      returning.set(id, there);
      void there.finally(() => returning.get(id) === there && returning.delete(id));
    }
    for (const [id, name] of now) if (had.has(id) && had.get(id) !== name) void inTurn(() => renameFile(id, name));
    if (gone.length || back.length) remember();
    if (!gone.length) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void inTurn(setAside), fadeOf(before));
  });
  return () => {
    window.clearTimeout(timer);
    unsubscribe();
  };
}

/**
 * At launch, sends the files of what was deleted before to the Trash. (Those of items the library
 * has after all, as Lumen closed before saving that they were deleted, go back to their folders.)
 */
export async function clearDeletedMedia(): Promise<void> {
  if (!window.lumenDesktop?.clearDeletedMedia) return;
  await inTurn(setAside);
  await inTurn(async () => {
    const library = useStore.getState().media;
    const back = await window.lumenDesktop!.clearDeletedMedia!(library.map((m) => m.id));
    aside.clear();
    for (const { item, folder, name } of back) {
      const type = (await mediaFileOf(item))?.type ?? library.find((m) => m.id === item)?.mime ?? '';
      await setMediaFile(item, { folder, name, type });
    }
  });
}

/** A file's name as a Mac's or Windows' disk tells it from others: not by the case of its letters, or how its accents are written. */
const keyOf = (name: string) => composed(name).toLowerCase();
const byNumber = new Intl.Collator(undefined, { numeric: true });

/**
 * Which of the files in a media folder are those of `items`, which have none, by item: the one
 * `names` gives an item (a backup says what each was called), or the one named as it is. One of
 * several files of a name is numbered ("Loop 2.mp4"), as its item isn't. `taken` are other items'.
 */
export function matchFiles(
  items: Pick<MediaItem, 'id' | 'name' | 'kind' | 'mime'>[],
  files: string[],
  taken: string[] = [],
  names: Record<string, string> = {},
): Map<string, string> {
  type Item = (typeof items)[number];
  /** The files by what their items can be called: their names, with the extension or without; and those without their number. */
  const [named, numbered] = [new Map<string, string[]>(), new Map<string, string[]>()];
  for (const file of [...files].sort(byNumber.compare)) {
    const [, title, number, extension] = /^(.*?)( \d+)?(\.[^.]*)?$/s.exec(file)!;
    const add = (to: Map<string, string[]>, stem: string) => {
      for (const name of new Set([keyOf(stem), keyOf(stem + (extension ?? ''))])) to.set(name, [...(to.get(name) ?? []), file]);
    };
    add(named, title + (number ?? ''));
    if (number) add(numbered, title);
  }
  const found = new Map<string, string>();
  const used = new Set(taken.map(keyOf));
  const look = (find: (m: Item) => string | undefined) => {
    for (const m of items) {
      const file = found.has(m.id) ? undefined : find(m);
      if (!file) continue;
      found.set(m.id, file);
      used.add(keyOf(file));
    }
  };
  /** The files of an item's kind that are called what it is, those of its very type first. */
  const own = (m: Item, among: Map<string, string[]>) => {
    const like = (among.get(keyOf(diskFileName(m.name))) ?? []).filter((f) => mimeFromName(f).startsWith(`${m.kind}/`));
    return [...like.filter((f) => mimeFromName(f) === m.mime), ...like.filter((f) => mimeFromName(f) !== m.mime)];
  };
  const free = (file: string) => !used.has(keyOf(file));
  look((m) => (names[m.id] ? named.get(keyOf(names[m.id]))?.find((f) => keyOf(f) === keyOf(names[m.id])) : undefined));
  look((m) => own(m, named).find(free));
  look((m) => own(m, numbered).find(free));
  // A file added twice is there once.
  look((m) => own(m, named)[0]);
  return found;
}

/**
 * Finds the files of the items Lumen has none for. Those of a backup have none after a Reset, or on
 * another computer Documents ▸ Lumen was copied to: the backup's `names` say what each was called.
 */
export const findMediaFiles = (names?: Record<string, string>): Promise<void> =>
  inTurn(async () => {
    const desktop = window.lumenDesktop;
    if (!desktop?.mediaFolderFiles) return;
    const lost: MediaItem[] = [];
    for (const m of useStore.getState().media) if (!(await storedAs(m.id))) lost.push(m);
    if (!lost.length) return;
    const others = [...(await filesOfOthers(() => false)).values()];
    for (const folder of ['Media/Assets', 'Media/Audio'] as const) {
      const items = lost.filter((m) => (m.kind === 'audio') === (folder === 'Media/Audio'));
      if (!items.length) continue;
      const taken = others.filter((f) => f.folder === folder).map((f) => f.name);
      const found = matchFiles(items, await desktop.mediaFolderFiles(folder), taken, names);
      for (const m of items) {
        const name = found.get(m.id);
        if (name && !(await storedAs(m.id))) await setMediaFile(m.id, { folder, name, type: m.mime });
      }
    }
  });

/** What each item's file is called, for a backup. */
export async function mediaFileNames(): Promise<Record<string, string>> {
  const files = await storedFiles(() => false).catch(() => new Map<string, MediaFile>());
  return Object.fromEntries(useStore.getState().media.flatMap((m) => (files.has(m.id) ? [[m.id, files.get(m.id)!.name]] : [])));
}

/** Deleted items whose files are still to be moved: what Lumen knows of them is kept until then. */
export const stillWaiting = (): string[] => [...waiting];
