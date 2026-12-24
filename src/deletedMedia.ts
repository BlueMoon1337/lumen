/**
 * The files of deleted media (the desktop app). An item deleted in Lumen takes its file out of
 * Documents ▸ Lumen ▸ Media ▸ Assets (or Audio) with it. The file is set aside, out of sight, for
 * Undo to put back, and goes to the Trash the next time Lumen opens (src-tauri/src/deleted.rs). The
 * files follow the library, so Undo and Redo move them too. One that another item plays from stays.
 */
import { placeOf } from './libraryFiles';
import { leftAlone, mediaFileOf, mediaFiles, reloadMedia, renameMediaFile, returning, type MediaFile } from './media';
import { ownFiles } from './slideshows';
import { useStore, type AppState } from './store';
import { mediaTransitionOf } from './transitions';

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
  const { presentations, fonts } = useStore.getState();
  const pictures = new Set([...Object.values(presentations).flatMap((p) => ownFiles(p).map((f) => f.id)), ...fonts.map((f) => f.id)]);
  // The files of every other item Lumen knows, those of a library it couldn't open among them.
  const inUse = new Set((await mediaFiles((id) => deleted.has(id) || pictures.has(id))).map(placeOf));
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
  if (name !== null && name !== file.name) await renameMediaFile(id, { ...file, name });
}

/** How long a deleted item's file stays: until it has faded out on the screens, where it plays from it. */
const fadeOf = (s: AppState) => 500 + Math.max(mediaTransitionOf(s.settings).ms, s.settings.transition.ms);

/** Whether deleting an item deletes a file. */
export const filesGoToo = () => !!window.lumenDesktop?.setAsideMedia;

/** Has the files follow the library, from launch. */
export function startDeletedMedia(): () => void {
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
    const now = new Set(s.media.map((m) => m.id));
    const had = new Set(before.media.map((m) => m.id));
    const gone = [...had].filter((id) => !now.has(id) && !leftAlone.has(id));
    const back = [...now].filter((id) => deleted.has(id));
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
      await renameMediaFile(item, { folder, name, type });
    }
  });
}

/** Deleted items whose files are still to be moved: what Lumen knows of them is kept until then. */
export const stillWaiting = (): string[] => [...waiting];
