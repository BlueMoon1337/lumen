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
import { leftAlone, mediaChanged, mediaFileOf, reloadMedia, returning, setMediaFile, storedFiles, type MediaFile } from './media';
import { mimeFromName } from './mime';
import { notify } from './notices';
import { ownFiles } from './slideshows';
import { useStore, type AppState } from './store';
import { mediaTransitionOf } from './transitions';
import { diskFileName } from './util';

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

/** Deleted items whose files are still to be moved: what Lumen knows of them is kept until then. */
export const stillWaiting = (): string[] => [...waiting];
