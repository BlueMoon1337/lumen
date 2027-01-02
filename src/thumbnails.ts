/**
 * Small pictures of the media bin's images and videos, and of what's on slides. A tile drawing the file
 * itself has a 4K image or video to decode, so scrolling through the bin quickly stuttered and left
 * tiles blank; a thumbnail is a small JPEG, made once (a few at a time, in the background), kept in
 * this browser's storage, and drawn at once after that.
 */
import { useEffect, useState } from 'react';
import { fileStampOf, loadMedia, mediaChangeListeners, putMediaBlob } from './media';
import { canvasBlob, canvasFile, releaseCanvas, seeThrough } from './pictures';

export interface Thumbnail {
  url: string;
  /** A video's length in seconds. */
  duration?: number;
}

interface Saved {
  blob: Blob;
  duration?: number;
  /** The file it was made from, as it was then (see fileStampOf). */
  stamp?: string;
}

/** How wide a slide each fills: one in a tile of the media bin, or in a slide's thumbnail (those go up to 420, twice that on a sharp screen). */
export const THUMBNAIL_WIDTHS = { tile: 384, slide: 960 };
export type ThumbnailSize = keyof typeof THUMBNAIL_WIDTHS;
const SIZES = Object.keys(THUMBNAIL_WIDTHS) as ThumbnailSize[];
const keyOf = (id: string, size: ThumbnailSize) => (size === 'tile' ? id : `${id}@${size}`);

const DB = 'lumen-thumbnails';
const STORE = 'thumbs';

let db: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}
async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const req = run(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}

/** By keyOf. */
const ready = new Map<string, Thumbnail>();
const making = new Map<string, Promise<Thumbnail | null>>();
/** How many times each item's file has changed: a thumbnail begun before a change is thrown away. */
const generation = new Map<string, number>();

// A reconnected file gets a new thumbnail. (One that's back in its folder is the same.)
mediaChangeListeners.add((id, change) => {
  if (change === 'back') return;
  generation.set(id, (generation.get(id) ?? 0) + 1);
  for (const key of SIZES.map((size) => keyOf(id, size))) {
    const t = ready.get(key);
    if (t) URL.revokeObjectURL(t.url);
    ready.delete(key);
    making.delete(key);
    void idb('readwrite', (s) => s.delete(key)).catch(() => {});
  }
});

/**
 * How much smaller a picture's thumbnail is: just large enough to fill a slide of this width, whatever its
 * shape. (A banner is as high as the slide then, and so wide that there's an end to it.)
 */
export function thumbnailScale(w: number, h: number, width: number): number {
  return Math.min(1, Math.max(width / w, (width * 9) / 16 / h), 3840 / Math.max(w, h));
}

/** Draws a picture into a small JPEG, keeping its shape. */
async function shrink(source: CanvasImageSource, w: number, h: number, size: ThumbnailSize): Promise<Blob> {
  // An SVG that doesn't say its size has none.
  if (!w || !h) throw new Error('No size');
  const scale = thumbnailScale(w, h, THUMBNAIL_WIDTHS[size]);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  // On a slide, what's behind it shows where it's clear, and its words are to be read.
  const slide = size === 'slide';
  const blob = await canvasFile(canvas, slide && seeThrough(canvas) ? 'image/png' : 'image/jpeg', slide ? 0.9 : 0.8);
  if (!blob) throw new Error('No thumbnail');
  return blob;
}

/** A slide's picture, as Lumen draws it: for the screens, and the small copy that goes with it. */
export interface SlidePicture {
  picture: Blob;
  small?: Blob;
}

/** The two files of a slide drawn on a canvas, whose memory is freed after. */
export async function slidePicture(canvas: HTMLCanvasElement, type: string, quality: number): Promise<SlidePicture | null> {
  try {
    const picture = await canvasBlob(canvas, type, quality);
    return picture && { picture, small: await shrink(canvas, canvas.width, canvas.height, 'slide').catch(() => undefined) };
  } finally {
    releaseCanvas(canvas);
  }
}

/** Stores a slide's picture under `id`, with its small copy. */
export async function putSlidePicture(id: string, { picture, small }: SlidePicture): Promise<void> {
  // (Without one, it's made when the slide is first looked at.)
  if (small) await idb('readwrite', (s) => s.put({ blob: small } satisfies Saved, keyOf(id, 'slide'))).catch(() => {});
  await putMediaBlob(id, picture);
}

async function fromImage(url: string, size: ThumbnailSize): Promise<Saved> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  // Off to the side: drawn without it, a large photo would hold up the page as it's decoded.
  await img.decode();
  const blob = await shrink(img, img.naturalWidth, img.naturalHeight, size);
  // A large photo's 48 MB can go now, not when the browser gets round to it.
  img.removeAttribute('src');
  return { blob };
}

/** A frame half a second in (past a fade from black), and the video's length. */
function fromVideo(url: string, size: ThumbnailSize): Promise<Saved> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.crossOrigin = 'anonymous';
    v.muted = true;
    v.preload = 'auto';
    const done = () => {
      v.removeAttribute('src');
      v.load();
    };
    const timer = window.setTimeout(() => (done(), reject(new Error('Video took too long'))), 20000);
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(0.5, Number.isFinite(v.duration) ? v.duration / 2 : 0.5);
    };
    v.onseeked = () => {
      window.clearTimeout(timer);
      const duration = Number.isFinite(v.duration) ? v.duration : undefined;
      shrink(v, v.videoWidth, v.videoHeight, size)
        .then((blob) => resolve({ blob, duration }), reject)
        .finally(done);
    };
    v.onerror = () => (window.clearTimeout(timer), done(), reject(new Error('Video didn’t load')));
    v.src = url;
  });
}

// Two at a time, so making them doesn't hold up the rest of Lumen.
let running = 0;
const queue: (() => void)[] = [];
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  // A slot is handed straight to the next in line, so a newcomer can't slip in between.
  if (running >= 2) await new Promise<void>((go) => queue.push(go));
  else running++;
  try {
    return await run();
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

/** The one kept from before, or null. */
async function kept(id: string, size: ThumbnailSize): Promise<Thumbnail | null> {
  const key = keyOf(id, size);
  const current = sameFile(id);
  const saved = await idb<Saved | undefined>('readonly', (s) => s.get(key)).catch(() => undefined);
  if (!saved) return ready.get(key) ?? null;
  // Made from the file as it was: another file put in its place since (in Finder, while
  // Lumen was closed) gets a new one. One made before files were told apart takes this file's.
  await loadMedia(id);
  const stamp = fileStampOf(id);
  if (stamp && saved.stamp && saved.stamp !== stamp) return null;
  if (stamp && !saved.stamp) void idb('readwrite', (s) => s.put({ ...saved, stamp }, key)).catch(() => {});
  return current() ? use(key, saved) : null;
}

/** Whether an item has a small picture already: this computer can show its file. */
export const hasThumbnail = async (id: string) => !!(ready.get(id) ?? (await kept(id, 'tile')));

/** Whether an item's file is still the one it was when this was called. */
function sameFile(id: string): () => boolean {
  const gen = generation.get(id) ?? 0;
  return () => (generation.get(id) ?? 0) === gen;
}

function use(key: string, { blob, duration }: Saved): Thumbnail {
  const have = ready.get(key);
  if (have) return have;
  const t = { url: URL.createObjectURL(blob), duration };
  ready.set(key, t);
  return t;
}

/** The one kept from before, or a new one; null if it can't be made. */
function thumbnail(id: string, size: ThumbnailSize): Promise<Thumbnail | null> {
  const key = keyOf(id, size);
  const have = ready.get(key);
  if (have) return Promise.resolve(have);
  let p = making.get(key);
  if (p) return p;
  const current = sameFile(id);
  p = (async () => {
    const before = await kept(id, size);
    if (before || !current()) return before;
    const media = await loadMedia(id);
    if (!media) return null;
    const make = media.isVideo ? fromVideo : fromImage;
    const saved: Saved = { ...(await inTurn(() => make(media.url, size))), stamp: fileStampOf(id) };
    if (!current()) return null;
    void idb('readwrite', (s) => s.put(saved, key)).catch(() => {});
    return use(key, saved);
  })().catch(() => null);
  making.set(key, p);
  // Only a made thumbnail is kept: one that couldn't be made (a video too slow to open, say) is
  // tried again the next time it's asked for.
  void p.then((t) => {
    if (!t && making.get(key) === p) making.delete(key);
  });
  return p;
}

/**
 * An item's thumbnail: undefined while it's being found or made, null if it can't be made
 * (then show the file itself).
 */
export function useThumbnail(id: string, version: unknown, size: ThumbnailSize = 'tile'): Thumbnail | null | undefined {
  const [t, setT] = useState<Thumbnail | null | undefined>(() => ready.get(keyOf(id, size)));
  useEffect(() => {
    let alive = true;
    setT(ready.get(keyOf(id, size)));
    void thumbnail(id, size).then((x) => alive && setT(x));
    return () => {
      alive = false;
    };
  }, [id, version, size]);
  return t;
}

/** How long a picture's file is shown before its small copy is made: the slides around it are drawn first. */
const FILE_FIRST_MS = 1000;

/**
 * The small copy of a picture on a slide (or none, for no picture): undefined while it's looked for,
 * null if there's none (then show the file itself). It's made then, for the next time (also when the
 * slide has gone by then: its file has only just been read), and shown once it's there.
 */
export function useSmallCopy(id: string | null, version: unknown): Thumbnail | null | undefined {
  const [t, setT] = useState<Thumbnail | null | undefined>(() => (id ? ready.get(keyOf(id, 'slide')) : undefined));
  useEffect(() => {
    if (!id) return setT(undefined);
    const have = ready.get(keyOf(id, 'slide'));
    setT(have);
    if (have) return;
    let alive = true;
    const show = (x: Thumbnail | null) => alive && setT(x);
    void kept(id, 'slide').then((x) => {
      show(x);
      if (alive && !x) setTimeout(() => void thumbnail(id, 'slide').then(show), FILE_FIRST_MS);
    });
    return () => {
      alive = false;
    };
  }, [id, version]);
  return t;
}
