import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { idbRequest } from './idb';
import type { DesktopBridge, LumenFolder } from './outputs';
import { diskFileName, uid } from './util';

const request = <T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) => idbRequest('blobs', mode, run);

/**
 * A media or audio item kept as a file in Documents ▸ Lumen ▸ Media ▸ Assets (or Audio), as
 * ProPresenter keeps its media: in the desktop app this is stored in place of the item's bytes,
 * and the file is played from where it is.
 */
export interface MediaFile {
  folder: LumenFolder;
  name: string;
  type: string;
}

const isMediaFile = (v: unknown): v is MediaFile =>
  !!v &&
  typeof v === 'object' &&
  !(v instanceof Blob) &&
  typeof (v as MediaFile).name === 'string' &&
  typeof (v as MediaFile).folder === 'string';

let base: Promise<string> | null = null;
/** Documents ▸ Lumen, made if it isn't there. */
const lumenBase = () => (base ??= window.lumenDesktop!.lumenFolder());

let servers: Promise<string[]> | null = null;
/**
 * The address the next item plays from. Each window starts from one of its own, so the video on
 * every screen doesn't come through the same one.
 */
let nextServer = Math.floor(Math.random() * 1000);

/**
 * What a file is played from: Lumen's media server on this computer, which streams it as macOS's
 * player expects (src-tauri/src/media_server.rs); or, failing that, the asset protocol, which
 * hands over 1 MB a request and so can stutter on a 4K video's busiest seconds.
 *
 * The server has several addresses, and items take them in turn: a web view opens six connections
 * at most to one address, for all of Lumen's windows, and with one address the seventh video or
 * track to play waited for another to stop.
 */
const fileUrl = async (f: MediaFile) => {
  // A server that couldn't start is asked again next time, rather than stuttering until a restart.
  servers ??= (window.lumenDesktop?.mediaServers?.() ?? Promise.resolve([])).catch(() => {
    servers = null;
    return [];
  });
  const addresses = await servers;
  const path = `${f.folder}/${f.name}`;
  if (!addresses.length) return convertFileSrc(`${await lumenBase()}/${path}`);
  return `${addresses[nextServer++ % addresses.length]}/${path.split('/').map(encodeURIComponent).join('/')}`;
};

/** Items whose file isn't there: moved or deleted in Finder, or missing from what was imported. */
export const useMissingMedia = create<{ ids: string[] }>(() => ({ ids: [] }));

function setMissing(id: string, missing: boolean) {
  const { ids } = useMissingMedia.getState();
  if (missing !== ids.includes(id)) useMissingMedia.setState({ ids: missing ? [...ids, id] : ids.filter((x) => x !== id) });
}

/** Bumped when an item's file changes (reconnected), so whatever shows it loads it again. */
const useMediaVersions = create<Record<string, number>>(() => ({}));

/**
 * What happened to an item's file: it's another one now (reconnected), so its thumbnail is made
 * again and the screens load it again; it's back in its folder (Undo), so the screens do, which may
 * have asked for it too early; or it's gone for good.
 */
export type MediaChange = 'new' | 'back' | 'gone';
export const mediaChangeListeners = new Set<(id: string, change: MediaChange) => void>();
export const mediaChanged = (id: string, change: MediaChange) => mediaChangeListeners.forEach((f) => f(id, change));

/** How many times each item's file has changed, so a load begun before a change is ignored. */
const generation = new Map<string, number>();

/** Drops what's loaded for an item, so it loads again from its new file (and, when its contents
 * changed, makes its thumbnail again). */
function forget(id: string, contentsChanged = true) {
  if (contentsChanged) mediaChanged(id, 'new');
  files.delete(id);
  generation.set(id, (generation.get(id) ?? 0) + 1);
  pending.delete(id);
  const cached = loaded.get(id);
  if (cached?.url.startsWith('blob:')) URL.revokeObjectURL(cached.url);
  loaded.delete(id);
  setMissing(id, false);
  useMediaVersions.setState((v) => ({ [id]: (v[id] ?? 0) + 1 }));
}

export const putMediaBlob = (id: string, blob: Blob) => request('readwrite', (s) => s.put(blob, id));

/**
 * Items whose files stay in Documents ▸ Lumen when Undo or a restored backup takes the item away, as
 * nobody deleted them: files that were there before the item, and those of what a backup replaced.
 */
export const leftAlone = new Set<string>();

/** Items whose files are on their way back into their folder (mediaFiles.ts: Undo): they load once they're there. */
export const returning = new Map<string, Promise<unknown>>();

/** What a stored item is kept as: its bytes, or its file. Undefined when it isn't stored, or its file is missing. */
export async function mediaSource(id: string): Promise<Blob | MediaFile | undefined> {
  await returning.get(id);
  const value = await request<unknown>('readonly', (s) => s.get(id));
  if (value instanceof Blob) return value;
  if (!isMediaFile(value) || !window.lumenDesktop?.lumenFileExists) return undefined;
  return (await window.lumenDesktop.lumenFileExists(value.folder, value.name)) ? value : undefined;
}

/** A stored item's bytes: kept by Lumen, or read from its file. Undefined when there are none (or the file is missing). */
export async function getMediaBlob(id: string): Promise<Blob | undefined> {
  const from = await mediaSource(id);
  if (!from || from instanceof Blob) return from;
  return new Blob([await window.lumenDesktop!.readLumenFile(from.folder, from.name)], { type: from.type });
}

/** The file an item is kept as, or null (kept by Lumen, as in a browser, or not stored). */
export async function mediaFileOf(id: string): Promise<MediaFile | null> {
  const value = await request<unknown>('readonly', (s) => s.get(id));
  return isMediaFile(value) ? value : null;
}

/** How an item is stored: as a file, by Lumen itself (as in a browser), or not at all. */
export async function storedAs(id: string): Promise<'file' | 'bytes' | null> {
  const value = await request<unknown>('readonly', (s) => s.get(id));
  return value instanceof Blob ? 'bytes' : isMediaFile(value) ? 'file' : null;
}

/** The files stored items play from, by item, but for the items `skip` names. */
export async function storedFiles(skip: (id: string) => boolean): Promise<Map<string, MediaFile>> {
  const ids = await request<IDBValidKey[]>('readonly', (s) => s.getAllKeys());
  const found = new Map<string, MediaFile>();
  const look = async (id: string) => {
    const file = await mediaFileOf(id);
    if (file) found.set(id, file);
  };
  await Promise.all(ids.flatMap((id) => (typeof id === 'string' && !skip(id) ? [look(id)] : [])));
  return found;
}

/** Has an item load again, wherever it shows: its file has left its folder, or a screen is told that it's another. */
export const reloadMedia = (id: string) => forget(id, false);

/**
 * An item plays from this file from now on. With `renamed`, it's the one it played from: what plays
 * it plays on, as Lumen's media server still finds it under its old name.
 */
export async function setMediaFile(id: string, file: MediaFile, renamed = false) {
  await request('readwrite', (s) => s.put(file, id));
  const was = files.get(id);
  // Loaded without the server (it couldn't start), its old address is no good any more.
  if (!renamed || (loaded.has(id) && !loaded.get(id)!.url.startsWith('http'))) forget(id);
  else if (was) files.set(id, { ...was, file });
}

/** Media is kept as files where the desktop app can keep them; in a browser, by the browser. */
export const keepsFiles = () => !!window.lumenDesktop?.lumenFolder;

/**
 * How much of a file goes to the disk at a time. The page can't hold a long video: nothing over 2 GB
 * on Windows, and elsewhere sending it whole took four times its size in memory.
 */
const PIECE = 16 * 1024 * 1024;

/** Saves a file the page has (dropped on Lumen, say) in a media folder, unless it's there already. */
async function saveInPieces(
  desktop: DesktopBridge,
  blob: Blob,
  folder: LumenFolder,
  name: string,
  progress?: (percent: number) => void,
): Promise<{ name: string; saved: boolean }> {
  const bytes = async (from: number, to: number) => new Uint8Array(await blob.slice(from, to).arrayBuffer());
  // Its first and last 64 KB, so a different file of the same name and size isn't taken for it.
  const SAMPLE = 64 * 1024;
  const [head, tail] = [await bytes(0, SAMPLE), await bytes(Math.max(0, blob.size - SAMPLE), blob.size)];
  const place = await desktop.finderFile(folder, name, blob.size, head, tail);
  if (place.saved) return place;
  const part = uid();
  try {
    for (let at = 0; ; at += PIECE) {
      const last = at + PIECE >= blob.size;
      const got = await desktop.saveMediaPiece(folder, place.name, part, at, await bytes(at, at + PIECE), last);
      if (last) return { name: got ?? place.name, saved: false };
      progress?.(Math.floor(((at + PIECE) / blob.size) * 100));
    }
  } catch (e) {
    // The disk is full, or the file can't be read any more: what's there of it goes.
    await desktop.dropMediaPart(folder, part).catch(() => {});
    throw e;
  }
}

/**
 * Stores an imported (or reconnected) media or audio item. In the desktop app it's saved as a file
 * in Documents ▸ Lumen ▸ Media ▸ Assets (audio: Media ▸ Audio), named `fileName` (or numbered,
 * if a different file has that name), and played from there; in a browser, the browser keeps it.
 */
export async function storeMediaFile(
  id: string,
  blob: Blob,
  fileName: string,
  kind: 'image' | 'video' | 'audio',
  type = blob.type,
  {
    sameContents = false,
    progress,
  }: {
    /** The same contents, only kept differently (moved into Documents ▸ Lumen): its thumbnail stays. */
    sameContents?: boolean;
    /** Hears how much of a big file is saved, in percent. */
    progress?: (percent: number) => void;
  } = {},
) {
  const desktop = window.lumenDesktop;
  if (!desktop?.finderFile || !keepsFiles()) {
    await putMediaBlob(id, blob.type || !type ? blob : new Blob([blob], { type }));
    forget(id, !sameContents);
    return;
  }
  await lumenBase();
  const folder: LumenFolder = kind === 'audio' ? 'Media/Audio' : 'Media/Assets';
  const name = diskFileName(fileName);
  const file = await (desktop.copyMediaFile(blob, folder, name, progress) ?? saveInPieces(desktop, blob, folder, name, progress));
  if (file.saved) leftAlone.add(id);
  const kept: MediaFile = { folder, name: file.name, type: type || blob.type };
  await request('readwrite', (s) => s.put(kept, id));
  forget(id, !sameContents);
}

export const deleteMediaBlob = (id: string) => {
  // Its thumbnail goes with it (thumbnails.ts listens).
  mediaChanged(id, 'gone');
  const cached = loaded.get(id);
  if (cached?.url.startsWith('blob:')) URL.revokeObjectURL(cached.url);
  loaded.delete(id);
  return request('readwrite', (s) => s.delete(id));
};

/**
 * Deletes what's stored for items nothing uses any more. Deleting media keeps it until then (the
 * next launch), so Undo can bring it back. (The file of one kept in Documents ▸ Lumen: mediaFiles.ts.)
 */
export async function deleteUnusedBlobs(used: Set<string>): Promise<number> {
  const ids = await request<IDBValidKey[]>('readonly', (s) => s.getAllKeys());
  const unused = ids.filter((id): id is string => typeof id === 'string' && !used.has(id));
  await Promise.all(unused.map(deleteMediaBlob));
  return unused.length;
}

export interface LoadedMedia {
  url: string;
  isVideo: boolean;
  /** A GIF: the screens show it whole, where other pictures and videos are cropped to fill them. */
  whole: boolean;
  /** A GIF that plays once, or a few times, and stops at its last picture. */
  stops?: boolean;
}

const kindOf = (type: string) => ({ isVideo: type.startsWith('video/'), whole: type.toLowerCase() === 'image/gif' });

/** How much of a GIF says whether it goes on forever. */
const GIF_START = 4096;

/** Whether a GIF stops by itself, from its first bytes. */
export function gifStops(start: ArrayBuffer): boolean {
  const bytes = new Uint8Array(start);
  const at = new TextDecoder('latin1').decode(bytes).search(/NETSCAPE2\.0|ANIMEXTS1\.0/);
  // How often it's played again: 0 is forever, and without a number it plays once.
  return at < 0 || bytes[at + 13] + bytes[at + 14] > 0;
}

/**
 * An address of its own for each time (`n`) an item is shown. A GIF that has stopped would stay at
 * its last picture, as the web view kept it; under another address, it starts from the beginning.
 */
export const anew = (url: string, n: number) => (url.startsWith('http') ? `${url}${url.includes('?') ? '&' : '?'}n=${n}` : `${url}#${n}`);

const loaded = new Map<string, LoadedMedia>();
const pending = new Map<string, Promise<LoadedMedia | null>>();
/** The files items were loaded from, as they were then ("size-modified"; '' when that can't be told). */
const files = new Map<string, { file: MediaFile; stamp: string }>();

/** A file's stamp, '' when the app can't tell one (an older build), or null when it isn't there. */
async function stampOf(f: MediaFile): Promise<string | null> {
  const desktop = window.lumenDesktop!;
  if (desktop.lumenFileStamps) return (await desktop.lumenFileStamps(f.folder, [f.name]))[0] ?? null;
  return (await desktop.lumenFileExists(f.folder, f.name)) ? '' : null;
}

/** An item's file as it was when it was loaded: its thumbnail is made again when this changes. */
export const fileStampOf = (id: string): string | undefined => files.get(id)?.stamp || undefined;

/**
 * Looks again at the files of the items loaded, for ones replaced in Finder (another file of the
 * same name put in its place) or gone: those load again, with new thumbnails. Not `onScreen` ones,
 * so what's showing doesn't start over; they're looked at again the next time.
 */
export async function checkMediaFiles(onScreen: (id: string) => boolean): Promise<string[]> {
  const desktop = window.lumenDesktop;
  if (!desktop?.lumenFileStamps) return [];
  const byFolder = new Map<LumenFolder, [string, { file: MediaFile; stamp: string }][]>();
  for (const [id, f] of files) if (f.stamp && !onScreen(id)) byFolder.set(f.file.folder, [...(byFolder.get(f.file.folder) ?? []), [id, f]]);
  const changed: string[] = [];
  for (const [folder, items] of byFolder) {
    const now = await desktop.lumenFileStamps(
      folder,
      items.map(([, f]) => f.file.name),
    );
    items.forEach(([id, f], i) => {
      // Still the file it was loaded from (and not loaded again meanwhile).
      if (now[i] === f.stamp || files.get(id) !== f) return;
      changed.push(id);
      forget(id);
    });
  }
  return changed;
}

export function loadMedia(id: string): Promise<LoadedMedia | null> {
  const back = returning.get(id);
  if (back) return back.then(() => loadMedia(id));
  const cached = loaded.get(id);
  if (cached) return Promise.resolve(cached);
  let p = pending.get(id);
  if (!p) {
    // A load begun before the file changed (reconnected) doesn't keep its out-of-date result.
    const gen = generation.get(id) ?? 0;
    const current = () => (generation.get(id) ?? 0) === gen;
    p = request<unknown>('readonly', (s) => s.get(id))
      .then(async (value) => {
        if (value instanceof Blob) {
          const kind = kindOf(value.type);
          const stops = kind.whole && gifStops(await value.slice(0, GIF_START).arrayBuffer());
          const media = { url: URL.createObjectURL(value), ...kind, stops };
          if (current()) loaded.set(id, media);
          return media;
        }
        if (!isMediaFile(value) || !window.lumenDesktop?.lumenFileExists) {
          if (current()) setMissing(id, value === undefined);
          return null;
        }
        const stamp = await stampOf(value);
        if (!current()) return null;
        setMissing(id, stamp === null);
        if (stamp === null) return null;
        const address = await fileUrl(value);
        // A file replaced in Finder is asked for anew, not shown from what the web view kept of the old one.
        const url = stamp && address.startsWith('http') ? `${address}?v=${encodeURIComponent(stamp)}` : address;
        const kind = kindOf(value.type);
        const start = kind.whole && fetch(url, { headers: { Range: `bytes=0-${GIF_START - 1}` } });
        const stops = start && (await start.then(async (r) => gifStops(await r.arrayBuffer())).catch(() => false));
        const media = { url, ...kind, stops };
        if (current()) {
          loaded.set(id, media);
          files.set(id, { file: value, stamp });
        }
        return media;
      })
      .catch(() => null)
      .finally(() => {
        if (pending.get(id) === p) pending.delete(id);
      });
    pending.set(id, p);
  }
  return p;
}

/** Whether an item that's been loaded is shown whole (a GIF). */
export const isWhole = (id: string) => !!loaded.get(id)?.whole;

export function useMedia(id: string | null | undefined): LoadedMedia | null {
  const [media, setMedia] = useState<LoadedMedia | null>(() => (id ? (loaded.get(id) ?? null) : null));
  const version = useMediaVersions((v) => (id ? (v[id] ?? 0) : 0));
  useEffect(() => {
    if (!id) return setMedia(null);
    let alive = true;
    setMedia(loaded.get(id) ?? null);
    loadMedia(id).then((m) => alive && setMedia(m));
    return () => {
      alive = false;
    };
  }, [id, version]);
  return media;
}
